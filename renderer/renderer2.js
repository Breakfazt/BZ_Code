// Drag the bar above the panel to resize it.
$('#panel-resizer').addEventListener('mousedown', (e) => {
  e.preventDefault();
  const startY = e.clientY;
  const startH = $('#panel').offsetHeight;
  let toEnd = false;
  const move = (ev) => {
    const raw = startH + (startY - ev.clientY);
    toEnd = raw < 50; // pulled all the way down: it closes when let go
    const h = Math.max(100, Math.min(window.innerHeight - 200, raw));
    $('#panel').style.height = h + 'px';
    $('#panel').style.opacity = toEnd ? '.4' : '';
  };
  const up = () => {
    window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
    $('#panel').style.opacity = '';
    if (toEnd) { $('#panel').style.height = startH + 'px'; setPanelHidden(true); }
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// ---------- Run errors: red marks on the failing line ----------
// After a program fails, the error is read from the Output and the line is marked in the editor,
// in the margin and on the scrollbar (the red mark on the right edge).
let runOutput = '';
let runFile = null;
const errState = new Map(); // file path -> decoration ids

function clearRunErrors(path) {
  for (const [p, st] of [...errState]) {
    if (path && p !== path) continue;
    const f = openFiles.get(p);
    if (f && !f.model.isDisposed()) {
      f.model.deltaDecorations(st.ids, []);
      monaco.editor.setModelMarkers(f.model, 'run-errors', []);
      st.sub.dispose();
    }
    errState.delete(p);
  }
}

// Turns a path printed by a program into one of our open files (or a file in the project).
function resolveErrFile(token, runPath) {
  const norm = (x) => x.replace(/\\/g, '/').toLowerCase();
  const t = norm(token).replace(/^\.\//, '');
  if (/node_modules|site-packages|\.venv|\/lib\/python|<[^>]+>/.test(t)) return null;
  for (const p of openFiles.keys()) if (norm(p) === t) return p;
  const runDir = runPath ? norm(parentOf(runPath)) : '';
  const rootN = rootDir ? norm(rootDir) : '';
  const bare = t.split('/').pop();
  for (const p of openFiles.keys()) if (norm(p).endsWith('/' + t)) return p;
  for (const p of openFiles.keys()) if (norm(p).split('/').pop() === bare && (!/^([a-z]:)?\//.test(t))) return p;
  if (/^([a-z]:)?\//.test(t) && (t.startsWith(runDir) || (rootN && t.startsWith(rootN)))) return token;
  if (runPath && !/^([a-z]:)?\//.test(t)) return parentOf(runPath) + '\\' + token.replace(/\//g, '\\');
  return null;
}

async function markErrors(text, file, code) {
  clearRunErrors();
  if (!monaco || !text) return;
  let groups = ErrorTools.parseErrors(text).groups;
  if (code === 0) groups = groups.filter((g) => g.severity === 'warning');
  if (!groups.length) return;

  const perFile = new Map(); // path -> [{line, col, message, severity}]
  let first = null;
  for (const g of groups) {
    const prim = g.items[g.innerIsLast ? g.items.length - 1 : 0];
    const rest = g.items.filter((it) => it !== prim);
    for (const it of g.items) {
      const target = resolveErrFile(it.file, file);
      if (!target) continue;
      const isPrim = it === prim;
      const msg = isPrim ? g.message : 'In the call trace: ' + g.message;
      if (!isPrim && rest.length > 8) continue;
      let list = perFile.get(target);
      if (!list) { list = []; perFile.set(target, list); }
      list.push({ line: it.line, col: it.col, message: msg, severity: isPrim ? g.severity : 'warning', primary: isPrim });
      if (isPrim && !first && g.severity === 'error') first = { path: target, line: it.line, message: g.message };
    }
  }
  if (!first) {
    for (const [p, list] of perFile) { const e = list.find((x) => x.primary); if (e) { first = { path: p, line: e.line, message: e.message }; break; } }
  }
  for (const target of perFile.keys()) {
    if (!openFiles.has(target)) { try { await openFile(target); } catch { /* file may not exist */ } }
  }
  for (const [path, list] of perFile) {
    const f = openFiles.get(path);
    if (!f) continue;
    const model = f.model;
    const total = model.getLineCount();
    const items = list.filter((x) => x.line >= 1 && x.line <= total);
    const marks = items.map((x) => {
      const maxCol = model.getLineMaxColumn(x.line);
      const start = x.col > 0 ? Math.min(x.col, maxCol) : model.getLineFirstNonWhitespaceColumn(x.line) || 1;
      return {
        severity: x.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        message: x.message, startLineNumber: x.line, endLineNumber: x.line, startColumn: start, endColumn: maxCol,
      };
    });
    monaco.editor.setModelMarkers(model, 'run-errors', marks);
    const decos = items.map((x) => {
      const err = x.severity === 'error';
      return {
        range: new monaco.Range(x.line, 1, x.line, 1),
        options: {
          isWholeLine: true,
          className: err ? 'err-line' : 'warn-line',
          linesDecorationsClassName: err ? 'err-gutter' : 'warn-gutter',
          overviewRuler: { color: err ? '#ff4d6d' : '#f5d98a', position: monaco.editor.OverviewRulerLane.Right },
          hoverMessage: { value: x.message },
        },
      };
    });
    const ids = model.deltaDecorations([], decos);
    // Editing the file means the marks may be stale: take them away.
    const sub = model.onDidChangeContent(() => clearRunErrors(path));
    errState.set(path, { ids, sub });
  }
  if (first) {
    if (openFiles.has(first.path)) {
      if (active !== first.path) activate(first.path);
      editor.revealLineInCenterIfOutsideViewport(first.line);
    }
    setStatus(`Error on line ${first.line} of ${baseName(first.path)}: ${first.message}`);
  }
}

// ---------- Code suggestions (off by default) ----------
// Understands the structure of your code: functions and their parameters, classes and their
// members, and what `self.` / `obj.` can reach. Suggests names from the file you are editing
// and from every code file in the open folder. Everything is computed locally.
const { extractSymbols, extractClasses, displaySig, splitParams } = SymbolTools;
let completionOn = false;
let projectIndex = new Map();   // file path -> { symbols: [[name, kind, sig, count, pn]], classes }
let merged = new Map();         // name -> { kind, sig, pn, count, files }
let classTable = new Map();     // class name -> { members: Map, ctor, bases: Set, files }
let mergeTimer = null;
const KIND_RANK = { word: 0, variable: 1, function: 2, class: 3 };
const extOf = (p) => { const i = p.lastIndexOf('.'); return i < 0 ? '' : p.slice(i).toLowerCase(); };

function rebuildMerged() {
  merged = new Map();
  classTable = new Map();
  for (const [file, idx] of projectIndex) {
    for (const [name, kind, sig, count, pn] of idx.symbols) {
      let e = merged.get(name);
      if (!e) { e = { kind, sig, pn, count: 0, files: [] }; merged.set(name, e); }
      else if (KIND_RANK[kind] > KIND_RANK[e.kind]) { e.kind = kind; if (sig !== null) { e.sig = sig; e.pn = pn; } }
      else if (e.sig === null && sig !== null) { e.sig = sig; e.pn = pn; }
      e.count += count;
      if (e.files.length < 3) e.files.push(file);
    }
    for (const c of idx.classes) {
      let t = classTable.get(c.name);
      if (!t) { t = { members: new Map(), ctor: null, bases: new Set(), files: [] }; classTable.set(c.name, t); }
      for (const [n, info] of c.members) if (!t.members.has(n)) t.members.set(n, info);
      if (!t.ctor && c.ctor) t.ctor = c.ctor;
      c.bases.forEach((b) => b !== c.name && t.bases.add(b));
      if (t.files.length < 3) t.files.push(file);
    }
  }
}

async function reindex() {
  if (!completionOn || !rootDir) return;
  const root = rootDir;
  setStatus('Indexing the project for suggestions…');
  try {
    const r = await api.scanProject(root);
    if (!completionOn || root !== rootDir) return; // switched off or folder changed meanwhile
    projectIndex = new Map(r.files.map((f) => [f.path, { symbols: f.symbols, classes: f.classes }]));
    rebuildMerged();
    setStatus(`Suggestions ready (${r.files.length} files${r.truncated ? ', folder too large, partly indexed' : ''})`);
  } catch {
    setStatus('Could not index the project.');
  }
}

async function updateIndexFor(file) {
  if (!completionOn || !rootDir || !file.startsWith(rootDir)) return;
  const idx = await api.indexFile(file);
  if (!idx || !completionOn) return;
  projectIndex.set(file, idx);
  clearTimeout(mergeTimer);
  mergeTimer = setTimeout(rebuildMerged, 400);
}

function applyCompletionSetting() {
  if (!editor) return;
  editor.updateOptions(
    completionOn
      ? {
          quickSuggestions: { other: true, comments: false, strings: false },
          suggestOnTriggerCharacters: true,
          wordBasedSuggestions: 'off', // our provider covers the current file, live
          parameterHints: { enabled: true },
          tabCompletion: 'on',
          suggestSelection: 'recentlyUsedByPrefix', // remembers what you picked for a given prefix
          snippetSuggestions: 'inline',
        }
      : {
          quickSuggestions: aiRecs, // the AI recommendations (if turned on) are the only thing in the list
          suggestOnTriggerCharacters: aiRecs,
          wordBasedSuggestions: 'off',
          parameterHints: { enabled: false },
          tabCompletion: 'off',
        }
  );
}

function setCompletion(v) {
  completionOn = v;
  applyCompletionSetting();
  if (v) reindex();
  else { projectIndex = new Map(); merged = new Map(); classTable = new Map(); } // free the memory
  updateToggleButton();
  setStatus(v ? 'Code suggestions on' : 'Code suggestions off');
  persist();
}

// What the current file defines, as it is right now (unsaved changes included).
let live = { key: '', syms: new Map(), classes: [] };
function liveInfo(model) {
  const key = model.id + ':' + model.getVersionId();
  if (live.key !== key) {
    const text = model.getValue();
    live = { key, syms: extractSymbols(text), classes: extractClasses(text) };
  }
  return live;
}

// Members of a class, including those inherited from its base classes.
function classMembers(name, liveClasses, depth = 0, seen = new Set()) {
  const out = new Map();
  if (depth > 6 || seen.has(name)) return out;
  seen.add(name);
  const parts = [];
  for (const c of liveClasses) if (c.name === name) parts.push({ members: c.members, bases: c.bases });
  const t = classTable.get(name);
  if (t) parts.push({ members: t.members, bases: [...t.bases] });
  for (const p of parts) {
    for (const [n, info] of p.members) if (!out.has(n)) out.set(n, { ...info, from: name });
    for (const b of p.bases) for (const [n, info] of classMembers(b, liveClasses, depth + 1, seen)) if (!out.has(n)) out.set(n, info);
  }
  return out;
}

function ctorOf(name, liveClasses) {
  for (const c of liveClasses) if (c.name === name && c.ctor) return c.ctor;
  const t = classTable.get(name);
  return t && t.ctor ? t.ctor : null;
}

const isClassName = (n, liveClasses) => classTable.has(n) || liveClasses.some((c) => c.name === n);

// Works out which class the thing before the dot is (best effort).
function inferClass(model, position, expr, liveClasses) {
  if (/^(self|this|cls)$/.test(expr)) {
    const ln = position.lineNumber;
    let best = null;
    for (const c of liveClasses) if (ln >= c.start && ln <= c.end && (!best || c.start > best.start)) best = c;
    return best ? best.name : null;
  }
  if (isClassName(expr, liveClasses)) return expr;
  const text = model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
  const e = expr.replace(/[$]/g, '\\$&');
  const pats = [
    new RegExp('\\b' + e + '\\s*(?::\\s*|=\\s*(?:new\\s+)?)([A-Z][\\w$]*)\\s*[(<{;]?', 'g'),            // x = Foo(  /  x: Foo  /  x = new Foo
    new RegExp('\\b([A-Z][\\w$]*)(?:<[^>\\n]*>)?[ \\t]+\\**&?' + e + '\\b', 'g'),                    // Foo x   (Java, C++)
    new RegExp('\\b(?:let|var|const|auto)\\s+' + e + '\\s*(?::\\s*([A-Z][\\w$]*))', 'g'),
  ];
  let found = null;
  let at = -1;
  for (const re of pats) {
    let m;
    while ((m = re.exec(text))) if (m.index >= at && isClassName(m[1], liveClasses)) { found = m[1]; at = m.index; }
  }
  return found;
}

const PY_BUILTIN_MEMBERS = {
  str: 'join split strip lstrip rstrip replace upper lower title startswith endswith find format count isdigit isalpha encode splitlines',
  list: 'append extend insert remove pop index count sort reverse copy clear',
  dict: 'get keys values items update pop setdefault clear copy',
};

// Builds the text inserted when a function is chosen: name(${1:a}, ${2:b})
function callSnippet(name, pn) {
  const names = pn ? pn.split(',') : [];
  if (!names.length) return name + '($0)';
  return name + '(' + names.map((n, i) => '${' + (i + 1) + ':' + n.replace(/[$}\\]/g, '\\$&') + '}').join(', ') + ')$0';
}

// Cheap fuzzy match: every typed letter must appear in order.
function fuzzy(name, prefix) {
  if (!prefix) return true;
  const n = name.toLowerCase();
  let i = 0;
  for (const ch of prefix) { i = n.indexOf(ch, i); if (i < 0) return false; i++; }
  return true;
}

function registerCompletion() {
  const K = monaco.languages.CompletionItemKind;
  const kindOf = { function: K.Function, class: K.Class, variable: K.Variable, word: K.Text, method: K.Method, field: K.Field };
  const CAP = 400;
  const keyOf = { class: '0', function: '1', method: '1', field: '2', variable: '3', word: '4' };
  const pad = (n) => String(Math.min(99999, Math.max(0, n))).padStart(5, '0');

  monaco.languages.registerCompletionItemProvider('*', {
    triggerCharacters: ['.', ':', '>'],
    provideCompletionItems(model, position, ctx) {
      if (!completionOn) return { suggestions: [] };
      const lang = model.getLanguageId();
      const word = model.getWordUntilPosition(position);
      const prefix = word.word.toLowerCase();
      const range = {
        startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn,
      };
      const lineText = model.getLineContent(position.lineNumber);
      const before = lineText.slice(0, word.startColumn - 1);
      const after = lineText.slice(word.endColumn - 1);
      const callable = !/^\s*\(/.test(after);
      const info = liveInfo(model);
      const out = [];

      // ----- After "." / "->" / "::": members of the object, not every name in the project
      const mm = /([A-Za-z_$][\w$]*)\s*(?:\.|->|::)\s*$/.exec(before);
      if (mm) {
        if (lang === 'javascript' || lang === 'typescript') return { suggestions: [] }; // the built-in service knows these
        const cls = inferClass(model, position, mm[1], info.classes);
        let members = cls ? classMembers(cls, info.classes) : new Map();
        const isSelf = /^(self|this|cls)$/.test(mm[1]);
        if (!members.size && !isSelf) {
          // Unknown object: offer every method/field the project's classes define.
          for (const c of info.classes) for (const [n, m] of c.members) if (!members.has(n)) members.set(n, { ...m, from: c.name });
          for (const [cn, t] of classTable) for (const [n, m] of t.members) if (!members.has(n)) members.set(n, { ...m, from: cn });
        }
        const sorted = [...members].filter(([n]) => n !== word.word && fuzzy(n, prefix));
        sorted.forEach(([n, m], i) => {
          out.push({
            label: { label: n, detail: m.kind === 'method' ? '(' + displaySig(m.sig) + ')' : '', description: m.from },
            kind: kindOf[m.kind], range,
            insertText: m.kind === 'method' && callable ? callSnippet(n, m.pn) : n,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            sortText: (m.kind === 'method' ? '0' : '1') + pad(i), filterText: n,
          });
        });
        if (lang === 'python' && !cls) {
          for (const [type, names] of Object.entries(PY_BUILTIN_MEMBERS)) {
            for (const n of names.split(' ')) {
              if (members.has(n) || !fuzzy(n, prefix)) continue;
              out.push({ label: { label: n, description: type }, kind: K.Method, range, insertText: n + '($0)',
                insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, sortText: '5' + n });
            }
          }
        }
        return { suggestions: out.slice(0, CAP) };
      }
      if (ctx && ctx.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter) return { suggestions: [] };

      const here = extOf(model.uri.path);
      const seen = new Set();
      const ln = position.lineNumber;

      // ----- Snippets (only at the start of a statement)
      if (/^\s*$/.test(before) || /[({=,]\s*$/.test(before)) {
        for (const s of (CODE_SNIPPETS[lang] || [])) {
          if (!fuzzy(s.label, prefix)) continue;
          out.push({
            label: { label: s.label, description: 'snippet' }, kind: K.Snippet, detail: s.detail, range,
            insertText: s.body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            sortText: '0' + (s.label.startsWith(prefix) ? '0' : '1') + s.label,
          });
        }
      }

      const item = (name, e, origin, band, project) => {
        const isFn = e.kind === 'function' && e.sig !== null;
        const isCls = e.kind === 'class';
        const ctor = isCls ? ctorOf(name, info.classes) : null;
        const sig = isFn ? e.sig : ctor ? ctor.sig : null;
        const pn = isFn ? e.pn : ctor ? ctor.pn : '';
        const call = (isFn || (isCls && ctor)) && callable;
        const startsWith = prefix && name.toLowerCase().startsWith(prefix) ? '0' : '1';
        return {
          label: { label: name, detail: sig !== null ? '(' + displaySig(sig) + ')' : '', description: origin },
          kind: kindOf[e.kind], range, filterText: name,
          insertText: call ? callSnippet(name, pn) : name,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          // Order: prefix matches, then closeness to where you are, then kind, then how often it's used.
          sortText: startsWith + band + keyOf[e.kind] + pad(99999 - (e.count || 0)) + name,
          documentation: sig !== null ? { value: '```\n' + name + '(' + displaySig(sig) + ')\n```' } : undefined,
        };
      };

      // ----- The file you're editing
      for (const [name, e] of info.syms) {
        if (out.length >= CAP) break;
        if (name === word.word || !fuzzy(name, prefix)) continue;
        // Names defined or used near the cursor are more likely to be wanted.
        const dist = Math.min(Math.abs(ln - e.first), Math.abs(ln - e.last));
        const band = e.kind !== 'word' && e.kind !== 'variable' ? '0' : dist <= 30 ? '0' : dist <= 150 ? '1' : '2';
        seen.add(name);
        out.push(item(name, e, 'this file', band, false));
      }
      // ----- Everything else in the open folder (same language first)
      let shown = 0;
      for (const [name, e] of merged) {
        if (out.length >= CAP) break;
        if (seen.has(name) || name === word.word || !fuzzy(name, prefix)) continue;
        if (!prefix && shown >= 200) continue;
        const same = e.files.some((f) => extOf(f) === here);
        out.push(item(name, e, baseName(e.files[0]) + (e.files.length > 1 ? ` +${e.files.length - 1}` : ''), same ? '3' : '4', true));
        shown++;
      }
      return { suggestions: out };
    },
  });

  // ----- Argument hints while typing a call:  area(width, ▮height)
  monaco.languages.registerSignatureHelpProvider('*', {
    signatureHelpTriggerCharacters: ['(', ','],
    provideSignatureHelp(model, position) {
      if (!completionOn) return null;
      const text = model.getValueInRange({
        startLineNumber: Math.max(1, position.lineNumber - 15), startColumn: 1,
        endLineNumber: position.lineNumber, endColumn: position.column,
      });
      // Walk back to the "(" that is still open.
      let depth = 0;
      let commas = 0;
      let open = -1;
      for (let i = text.length - 1; i >= 0; i--) {
        const c = text[i];
        if (')]}'.includes(c)) depth++;
        else if ('([{'.includes(c)) { if (depth === 0) { if (c === '(') { open = i; break; } return null; } depth--; }
        else if (c === ',' && depth === 0) commas++;
      }
      if (open < 0) return null;
      const m = /([A-Za-z_$][\w$]*)\s*$/.exec(text.slice(0, open));
      if (!m) return null;
      const name = m[1];
      const info = liveInfo(model);
      const dotted = /(?:\.|->|::)\s*$/.test(text.slice(0, open - name.length));
      let sig = null;
      if (dotted) {
        for (const c of info.classes) { const mem = c.members.get(name); if (mem && mem.sig != null) { sig = mem.sig; break; } }
        if (sig === null) for (const t of classTable.values()) { const mem = t.members.get(name); if (mem && mem.sig != null) { sig = mem.sig; break; } }
      } else {
        const ctor = isClassName(name, info.classes) ? ctorOf(name, info.classes) : null;
        const e = info.syms.get(name);
        if (ctor) sig = ctor.sig;
        else if (e && e.sig != null) sig = e.sig;
        else if (merged.has(name) && merged.get(name).sig != null) sig = merged.get(name).sig;
      }
      if (sig === null) return null;
      const params = splitParams(displaySig(sig));
      const label = name + '(' + params.join(', ') + ')';
      return {
        value: {
          signatures: [{ label, parameters: params.map((p) => ({ label: p })) }],
          activeSignature: 0,
          activeParameter: Math.min(commas, Math.max(0, params.length - 1)),
        },
        dispose() {},
      };
    },
  });
}

// ---------- Tutorial ----------
const TUTORIAL = [
  { title: 'Open a folder', body: `<ul>
    <li>Click <b>Open Folder</b> and pick the folder your project lives in. Its files appear in the panel on the left.</li>
    <li>Click a file to open it in a tab. Click a folder to open or close it. The small colored tag in front of a file name shows its language (hover over it to see the name).</li>
    <li><b>📄+</b> makes a new file and <b>📁+</b> a new folder inside the selected folder. <b>⟳</b> refreshes the list after you change things in Explorer.</li>
    <li><b>Right-click</b> a file or folder to rename it, delete it (it goes to the Recycle Bin) or show it in File Explorer.</li>
    <li><b>Drag</b> a file or folder onto another folder to move it there. Drop it in the empty space to move it to the top level.</li>
    <li>Click <b>Search</b> in the left bar or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> to search every file in the folder. Click a result to jump to it.</li>
    <li>When you close and reopen BZ Code, your folder and open files come back.</li>
    <li>Want it on GitHub? Click your <b>profile picture at the bottom of the left bar</b> to sign in. Once signed in, the same menu saves the open folder to a new or existing repository, opens one of your GitHub projects, finds a public project, and holds the <b>Save GitHub Projects to computer</b> setting.</li></ul>` },
  { title: 'The left bar', body: `<ul>
    <li>The slim bar on the left holds your main buttons: <b>Files</b> shows or hides the file list, <b>Search</b> finds text in every file, your <b>profile picture</b> opens the GitHub menu, and the <b>⚙ gear</b> opens Settings.</li>
    <li>Menus open out to the side of the bar. Everything works the same as before, it is just in a tidier place.</li></ul>` },
  { title: 'Write and save code', body: `<ul>
    <li>Type in the editor. Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save. A dot on a tab means it has unsaved changes.</li>
    <li>Click the <b>×</b> on a tab to close it. Closing the whole window asks first if anything is unsaved.</li>
    <li>Colors and the language are picked from the file ending, like <code>.py</code> or <code>.java</code>.</li>
    <li>Want it to save for you? Turn on <b>⚙ Settings → Auto save</b>. <b>Word wrap</b> is there too, and <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> (or <kbd>Ctrl</kbd> and the mouse wheel) changes the text size.</li></ul>` },
  { title: 'Run your program', body: `<ul>
    <li>Press <b>▶ Run</b> or <kbd>F5</kbd>. The file is saved and run, and the result shows in the <b>Output</b> tab at the bottom.</li>
    <li>Hunting a bug? Click just left of a line number to put a red dot there, then press <b>🐞 Debug</b> or <kbd>F6</kbd>. The program stops at the dot, and the <b>Debug</b> tab shows its variables. Use <b>Step over</b>, <b>Step into</b> and <b>Continue</b> to move along.</li>
    <li>If your program asks for input (like Python's <code>input()</code>), click the Output panel, type your answer and press <kbd>Enter</kbd>.</li>
    <li><b>■ Stop</b> ends a program that is still running.</li></ul>` },
  { title: 'Errors are marked for you', body: `<ul>
    <li>When a program fails, the line with the error turns <b style="color:#ff4d6d">red</b> and a red mark appears on the scrollbar on the right.</li>
    <li>Hover over the line to read the message. It is also shown in the bar at the top.</li>
    <li>The marks go away when you edit the file or run it again.</li></ul>` },
  { title: 'Built-in terminal', body: `<ul>
    <li>Click the <b>Terminal</b> tab at the bottom for a real command line, like in VS Code.</li>
    <li>Use the dropdown to switch between Command Prompt and PowerShell. It opens in your project folder.</li>
    <li>Good for things like <code>npm install</code>, <code>git</code>, or programs that need a lot of typing.</li>
    <li><b>Paste</b> with <kbd>Ctrl</kbd>+<kbd>V</kbd> or a right-click. <b>Copy</b> by selecting text, then <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> (or <kbd>Ctrl</kbd>+<kbd>C</kbd> / right-click while text is selected).</li>
    <li>Want Linux? Open <b>⚙ Settings → Ubuntu terminal…</b> to add a real Ubuntu command line next to it, or use it in place of the normal one. It is only installed if you choose it, and you can remove it again there.</li></ul>` },
  { title: 'Emoji', body: `<ul>
    <li>Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd>, click the 😀 in the bottom bar, or right-click in the editor and choose <b>Insert emoji…</b>. Search by name and click one to put it at your cursor.</li>
    <li>In the editor you can also type a colon and a name, like <b>:rocket:</b>, and pick it from the suggestion list.</li></ul>` },
  { title: 'Profiles', body: `<ul>
    <li><b>⚙ Settings → Profiles…</b> saves your whole setup: folder, open files, layout, theme, terminal, AI chat settings, and which servers and tools are on.</li>
    <li>The profile button on the left bar (above your GitHub account) opens a small menu that only switches profiles.</li>
    <li>Press <b>Switch</b> to load a profile (the window restarts, so save your files first). <b>Update</b> replaces a profile with what you have now.</li></ul>` },
  { title: 'Resource monitor and terminal history', body: `<ul>
    <li>Click <b>CPU</b>, <b>RAM</b> or <b>Disk</b> in the bottom bar for a live monitor, including how much BZ Code itself uses.</li>
    <li>In Command Prompt and Git Bash the <kbd>↑</kbd> and <kbd>↓</kbd> keys recall your last 200 commands, even after you restart BZ Code.</li></ul>` },
  { title: 'Virtual machines', body: `<ul>
    <li>The <b>cube button</b> on the left bar opens <b>Virtual machines</b>: a whole computer (Linux or Windows) running safely in a window on yours.</li>
    <li>BZ Code installs <b>VirtualBox</b> for you the first time (Windows asks for permission once).</li>
    <li><b>Operating system files</b> downloads Ubuntu, Debian or Linux Mint for you. For Windows, Microsoft's download page opens and you pick the ISO you get.</li>
    <li><b>Create a VM</b>, press <b>Start</b> and choose <b>Show window</b> (VirtualBox's own window) or <b>Run hidden</b> (status only, right here).</li>
    <li>Open <b>Snapshots and folders</b> on a VM to save and restore its state or share a folder from your PC.</li></ul>` },
  { title: 'Servers and MCP tools', body: `<ul>
    <li>The <b>Servers</b> button on the left bar opens the Servers page. <b>Web servers</b> serve a folder as a website or run a command like <i>npm run dev</i>, and each has a log.</li>
    <li><b>MCP servers</b> give the AI tools (read your project files, look at GitHub, read web pages, keep notes). They stay <b>locked until a cloud AI account is connected</b>.</li>
    <li>In the AI page, <b>Tools (MCP)</b> chooses which running servers the AI may use. It asks before it changes files, unless you turn that off.</li></ul>` },
  { title: 'Terminals', body: `<ul>
    <li><b>⚙ Settings → Terminals…</b> shows the terminals found on your computer and lets you pick a default.</li>
    <li>Save servers there too, and press <b>Connect</b> to open an SSH terminal. SSH asks for your password or key inside the terminal; BZ Code never stores it.</li></ul>` },
  { title: 'Resizing', body: `<ul><li>Drag the edge of the <b>file list</b>, the <b>chat panel</b> or the <b>Output panel</b> to resize it. Drag it all the way in to close it.</li></ul>` },
  { title: 'The AI page', body: `<ul>
    <li>Click the sparkle button on the <b>left bar</b> to open the <b>AI page</b>. Every AI setting lives there, so there are no AI items in Settings any more.</li>
    <li><b>Overview</b> turns the chat panel on or off (it starts closed) and installs, updates or removes the local AI. <b>Chat</b>, <b>Accounts</b>, <b>Abilities</b> and <b>Help</b> are the other tabs. Click <b>Files</b> on the left bar to come back to your code.</li>
    <li><b>Chat</b> works for everyone. Without the local AI you can connect a cloud account (Claude, ChatGPT, Gemini or another provider) in <b>Accounts</b> by pasting a key. The key is encrypted on this computer and only sent to that provider.</li>
    <li>The local AI (Lite, Standard or Better) runs only on this computer. BZ Code tests your computer first and tells you what it picked. <b>Abilities</b> holds <b>AI code completion</b> (grey text after your cursor, press <kbd>Tab</kbd>) and <b>AI code recommendations</b>. Both start off and need the local AI.</li>
    <li><b>Code suggestions</b> is not an AI feature and stays in <b>⚙ Settings</b>.</li></ul>` },
  { title: 'Updates', body: `<ul>
    <li>Each time BZ Code starts, it quietly checks GitHub for a newer version.</li>
    <li>If there is one, a window shows what is new. Choose <b>Update now</b> and BZ Code saves your files, installs it, and reopens by itself. Or choose Later.</li></ul>` },
  { title: 'Languages', body: `<ul>
    <li>Open <b>⚙ Settings → Languages…</b> to see which languages are ready to run.</li>
    <li>Missing one? Use the <b>one-click installer</b>. You can pick specific languages or choose all of them. Python, JavaScript/TypeScript, Java, C/C++, C#, Rust, Go, Kotlin, PHP and Ruby are included.</li>
    <li>Everything installs inside BZ Code, so nothing else on your computer changes.</li>
    <li>Swift, Shell, Batch and PowerShell are built in too, but need their own tools installed. <b>HTML</b> files open in your web browser when you press Run. CSS, JSON, XML, YAML, Markdown, SQL and text files are for editing only.</li></ul>` },
  { title: 'Code suggestions', body: `<ul>
    <li>Turn it on under <b>⚙ Settings → Code suggestions</b>. It works with or without the AI assistant, and it starts off.</li>
    <li>It learns from the current file and the other code in your open folder, then suggests names as you type. Picking a function fills in its arguments, and <kbd>Tab</kbd> jumps between them.</li>
    <li>Type <code>self.</code> or an object name and a dot to see its methods. Short words like <code>for</code> or <code>def</code> offer ready-made templates.</li>
    <li><kbd>Ctrl</kbd>+<kbd>Space</kbd> opens suggestions manually. Everything stays on your computer.</li></ul>` },
  { title: 'Themes', body: `<ul>
    <li>Open <b>⚙ Settings → Theme…</b> to switch the whole look: <b>Original</b> (purple), <b>Cyberpunk</b> (near-black with glowing neon) or <b>Retro</b> (an old-computer look, in dark green or light grey).</li>
    <li>Retro swaps the left bar for a text menu bar across the top. Retro has its own fixed colors.</li>
    <li>The same choices are on the <b>Setup page</b>, which opens the first time and after an update. Reopen it any time from <b>⚙ Settings → Setup page…</b>.</li></ul>` },
  { title: 'Change the colors', body: `<ul>
    <li>Open <b>⚙ Settings → Colors…</b> to restyle Original or Cyberpunk with your own colors. Original starts out purple and white, Cyberpunk pink and cyan.</li>
    <li>Pick a <b>Main color</b> (backgrounds, buttons, accents) and a <b>Secondary color</b> (highlights, titles, the cursor). Click one, then choose a new color.</li>
    <li>Use the <b>Palette</b> tab for quick presets, the <b>Color wheel</b> tab to drag to any shade (with a brightness slider), or the <b>Hex code</b> tab to type an exact code like <code>#ff8800</code>.</li>
    <li>Changes show instantly in the editor, terminal and menus, and are remembered next time (each theme remembers its own). <b>Reset to original colors</b> brings back that theme's starting colors.</li></ul>` },
  { title: 'Settings and shortcuts', body: `<ul>
    <li><b>⚙ Settings</b> (the gear at the bottom of the left bar) lets you hide the file list or the Output panel for more room.</li>
    <li><kbd>Ctrl</kbd>+<kbd>B</kbd> shows or hides the file list. <kbd>Ctrl</kbd>+<kbd>J</kbd> shows or hides the Output panel.</li>
    <li><kbd>Ctrl</kbd>+<kbd>S</kbd> saves and <kbd>F5</kbd> runs.</li>
    <li>You can reopen this tour any time from <b>⚙ Settings → Tutorial…</b>. Happy coding!</li></ul>` },
];
let tutStep = 0;

function markTutorialSeen() { tutorialSeen = true; persist(); }
function closeTutorial() { $('#tut-modal').hidden = true; markTutorialSeen(); if (editor) editor.focus(); }
function showTutorialAsk() { $('#tut-ask').hidden = false; $('#tut-tour').hidden = true; $('#tut-modal').hidden = false; }
function showTutorialStep(n) {
  tutStep = Math.max(0, Math.min(TUTORIAL.length - 1, n));
  const st = TUTORIAL[tutStep];
  $('#tut-step').textContent = `Step ${tutStep + 1} of ${TUTORIAL.length}`;
  $('#tut-title').textContent = st.title;
  $('#tut-body').innerHTML = st.body; // fixed text written above, not user input
  $('#tut-dots').replaceChildren(...TUTORIAL.map((_, i) => { const d = document.createElement('i'); if (i === tutStep) d.className = 'on'; return d; }));
  $('#tut-back').disabled = tutStep === 0;
  $('#tut-next').textContent = tutStep === TUTORIAL.length - 1 ? 'Done' : 'Next';
}
function startTutorial() {
  $('#tut-ask').hidden = true;
  $('#tut-tour').hidden = false;
  $('#tut-modal').hidden = false;
  showTutorialStep(0);
}
$('#tut-yes').addEventListener('click', startTutorial);
$('#tut-no').addEventListener('click', closeTutorial);
$('#tut-skip').addEventListener('click', closeTutorial);
$('#tut-back').addEventListener('click', () => showTutorialStep(tutStep - 1));
$('#tut-next').addEventListener('click', () => { if (tutStep >= TUTORIAL.length - 1) closeTutorial(); else showTutorialStep(tutStep + 1); });
document.addEventListener('keydown', (e) => {
  if ($('#tut-modal').hidden) return;
  if (e.key === 'Escape') closeTutorial();
  else if (!$('#tut-tour').hidden && e.key === 'ArrowRight') $('#tut-next').click();
  else if (!$('#tut-tour').hidden && e.key === 'ArrowLeft') $('#tut-back').click();
});

// ---------- Keyboard shortcuts page ----------
const SHORTCUTS = [
  ['BZ Code', [
    ['Save the file', 'Ctrl+S'],
    ['Run the file', 'F5'],
    ['Debug the file (run with breakpoints)', 'F6'],
    ['Add / remove a breakpoint on this line', 'F9 (or click left of the line number)'],
    ['While paused: continue / step over / step into / step out', 'F8 / F10 / F11 / Shift+F11'],
    ['Insert an emoji (picker)', 'Ctrl+Alt+E'],
    ['Show / hide the file list', 'Ctrl+B'],
    ['Show / hide the Output panel', 'Ctrl+J'],
    ['Find in all files', 'Ctrl+Shift+F'],
    ['Bigger / smaller / normal text', 'Ctrl++ / Ctrl+- / Ctrl+0'],
    ['Open suggestions (when Code suggestions is on)', 'Ctrl+Space'],
    ['Close a menu or window', 'Esc'],
    ['Create the new file or folder you named', 'Enter'],
  ]],
  ['Output panel (while a program runs)', [
    ['Send your typed answer to the program', 'Enter'],
    ['Stop the program (when no text is selected)', 'Ctrl+C'],
  ]],
  ['Editing', [
    ['Undo / redo', 'Ctrl+Z / Ctrl+Y'],
    ['Cut / copy / paste', 'Ctrl+X / Ctrl+C / Ctrl+V'],
    ['Select everything', 'Ctrl+A'],
    ['Comment or uncomment lines', 'Ctrl+/'],
    ['Indent / unindent', 'Tab / Shift+Tab'],
    ['Move the line up / down', 'Alt+↑ / Alt+↓'],
    ['Copy the line up / down', 'Shift+Alt+↑ / Shift+Alt+↓'],
    ['Delete the line', 'Ctrl+Shift+K'],
    ['Select the next match of the word', 'Ctrl+D'],
    ['Add another cursor', 'Alt+Click'],
  ]],
  ['Find and move around', [
    ['Find', 'Ctrl+F'],
    ['Find and replace', 'Ctrl+H'],
    ['Go to a line number', 'Ctrl+G'],
    ['Jump to the start / end of the file', 'Ctrl+Home / Ctrl+End'],
    ['Command list (every editor action)', 'F1'],
  ]],
  ['Suggestions', [
    ['Accept the highlighted suggestion', 'Enter or Tab'],
    ['Jump to the next / previous blank in a template', 'Tab / Shift+Tab'],
    ['Pick a suggestion', '↑ / ↓'],
  ]],
  ['Terminal (all terminals)', [
    ['Paste', 'Ctrl+V, Ctrl+Shift+V, Shift+Insert, or right-click with nothing selected'],
    ['Copy the selected text', 'Ctrl+Shift+C, or Ctrl+C / right-click while text is selected'],
    ['Stop the running program (when no text is selected)', 'Ctrl+C'],
  ]],
  ['Terminal (Command Prompt and Git Bash)', [
    ['Earlier command / later command (kept after a restart)', '↑ / ↓'],
  ]],
  ['AI chat', [
    ['Send your message', 'Enter'],
    ['New line in your message', 'Shift+Enter'],
    ['Close a window or pop-up', 'Esc'],
  ]],
];

function showShortcuts() {
  const list = $('#keys-list');
  list.replaceChildren();
  for (const [title, rows] of SHORTCUTS) {
    const h = document.createElement('h4');
    h.textContent = title;
    list.appendChild(h);
    for (const [what, keys] of rows) {
      const row = document.createElement('div');
      row.className = 'key-row';
      const label = document.createElement('span');
      label.textContent = what;
      const combo = document.createElement('span');
      combo.className = 'keys';
      keys.split(' or ').forEach((alt, i) => {
        if (i) combo.append(' or ');
        alt.split(' / ').forEach((one, j) => {
          if (j) combo.append(' / ');
          one.split('+').forEach((k, n) => {
            if (n) combo.append('+');
            const kb = document.createElement('kbd');
            kb.textContent = k;
            combo.appendChild(kb);
          });
        });
      });
      row.append(label, combo);
      list.appendChild(row);
    }
  }
  $('#keys-modal').hidden = false;
}
const closeShortcuts = () => { $('#keys-modal').hidden = true; if (editor) editor.focus(); };
$('#keys-close').addEventListener('click', closeShortcuts);
$('#keys-modal').addEventListener('click', (e) => { if (e.target.id === 'keys-modal') closeShortcuts(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#keys-modal').hidden) closeShortcuts(); });
$('#mi-keys').addEventListener('click', () => { closeViewMenu(); showShortcuts(); });

// ---------- Show / hide the file list and the bottom panel ----------
let sidebarHidden = false;
let panelHidden = false;

function setSidebarHidden(v) {
  sidebarHidden = v;
  $('#sidebar').classList.toggle('collapsed', v);
  updateToggleButton();
  persist();
}
function setPanelHidden(v) {
  panelHidden = v;
  $('#panel').classList.toggle('collapsed', v);
  $('#panel-resizer').classList.toggle('collapsed', v);
  updateToggleButton();
  persist();
  if (!v) requestAnimationFrame(fitTerminal); // the terminal needs re-measuring once visible
}

// One button for both: hides everything but the editor, or brings it all back.
function updateToggleButton() {
  $('#btn-view').classList.toggle('off', sidebarHidden && panelHidden);
  $('#mi-sidebar .chk').textContent = sidebarHidden ? '' : '✓';
  $('#mi-panel .chk').textContent = panelHidden ? '' : '✓';
  $('#mi-complete .chk').textContent = completionOn ? '✓' : '';
  $('#mi-ghsave .chk').textContent = ghCopy ? '✓' : '';
  $('#mi-autosave .chk').textContent = autoSave ? '✓' : '';
  if (window.bzAiSync) window.bzAiSync();
  $('#mi-wrap .chk').textContent = wordWrap ? '✓' : '';
}
function toggleFocus() {
  const hide = !(sidebarHidden && panelHidden);
  setSidebarHidden(hide);
  setPanelHidden(hide);
}

// ---------- Text size, word wrap and auto save ----------
function applyView() {
  if (editor) editor.updateOptions({ fontSize, wordWrap: wordWrap ? 'on' : 'off' });
  for (const t of termList()) if (t.term) t.term.options.fontSize = fontSize;
  fitTerminal();
  updateToggleButton();
}
function setFontSize(n) {
  fontSize = Math.max(8, Math.min(40, Math.round(n)));
  applyView();
  setStatus('Text size ' + fontSize);
  persist();
}
function setAutoSave(v) {
  autoSave = v;
  updateToggleButton();
  setStatus(v ? 'Auto save on' : 'Auto save off');
  persist();
  if (v) saveAll().catch(() => {});
}

// ---------- Rename / delete / reveal (right-click on the file list) ----------
const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const under = (x, base) => !!x && (x === base || x.startsWith(base + '\\') || x.startsWith(base + '/'));

const ctx = $('#ctx-menu');
function closeCtx() { ctx.hidden = true; }
function showCtx(x, y, items) {
  ctx.replaceChildren();
  for (const it of items) {
    if (it === '-') { const d = document.createElement('div'); d.className = 'menu-sep'; ctx.appendChild(d); continue; }
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.textContent = it.label;
    b.addEventListener('click', () => { closeCtx(); it.run(); });
    ctx.appendChild(b);
  }
  ctx.hidden = false;
  ctx.style.left = Math.max(4, Math.min(x, window.innerWidth - ctx.offsetWidth - 4)) + 'px';
  ctx.style.top = Math.max(4, Math.min(y, window.innerHeight - ctx.offsetHeight - 4)) + 'px';
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx-menu')) closeCtx(); }, true);
window.addEventListener('blur', closeCtx);

$('#tree').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!rootDir) return;
  const row = e.target.closest('.row');
  if (!row) {
    selectedDir = rootDir;
    return showCtx(e.clientX, e.clientY, [
      { label: 'New file', run: () => startNew('file') },
      { label: 'New folder', run: () => startNew('folder') },
    ]);
  }
  const p = row.dataset.path;
  const isDir = row.dataset.dir === '1';
  const items = isDir
    ? [
        { label: 'New file here', run: () => { selectedDir = p; startNew('file'); } },
        { label: 'New folder here', run: () => { selectedDir = p; startNew('folder'); } },
        '-',
      ]
    : [{ label: 'Open', run: () => openFile(p) }, '-'];
  items.push(
    { label: 'Rename…', run: () => renameItem(p, isDir) },
    { label: 'Delete', run: () => deleteItem(p, isDir) },
    '-',
    { label: 'Show in File Explorer', run: () => api.revealFile(p) }
  );
  showCtx(e.clientX, e.clientY, items);
});

// ---------- Drag and drop: move files and folders inside the open folder ----------
let dragPath = null;
const tree = $('#tree');
const clearDrop = () => tree.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));

// Where a drop would land: the folder under the pointer, otherwise the project root.
function dropTarget(e) {
  const row = e.target.closest && e.target.closest('.row');
  if (row && row.dataset.dir === '1') return { dir: row.dataset.path, el: row };
  if (row) return { dir: parentOf(row.dataset.path), el: null };     // dropped on a file: its own folder
  return { dir: rootDir, el: tree };
}
function canDrop(dir) {
  return !!dragPath && !!dir && !under(dir, dragPath) && parentOf(dragPath) !== dir;
}

tree.addEventListener('dragstart', (e) => {
  const row = e.target.closest && e.target.closest('.row');
  if (!row) return;
  dragPath = row.dataset.path;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragPath);
});
const isFileDrag = (e) => !dragPath && !!e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
tree.addEventListener('dragover', (e) => {
  if (isFileDrag(e)) { // files from outside the app: copy them in
    e.preventDefault();
    e.dataTransfer.dropEffect = rootDir ? 'copy' : 'none';
    clearDrop();
    if (rootDir) { const t = dropTarget(e); (t.el || tree).classList.add('drop-target'); }
    return;
  }
  if (!dragPath) return;
  const t = dropTarget(e);
  clearDrop();
  if (!canDrop(t.dir)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (t.el) t.el.classList.add('drop-target');
});
tree.addEventListener('dragleave', (e) => { if (!tree.contains(e.relatedTarget)) clearDrop(); });
tree.addEventListener('dragend', () => { dragPath = null; clearDrop(); });
tree.addEventListener('drop', async (e) => {
  e.preventDefault();
  clearDrop();
  if (!dragPath && e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
    const t = dropTarget(e);
    return importDropped(t.dir, api.takeDroppedPaths());
  }
  const src = dragPath;
  const t = dropTarget(e);
  const ok = !!src && !!rootDir && under(src, rootDir) && canDrop(t.dir);
  dragPath = null;
  if (!ok) return;
  try {
    const np = await api.moveFile(src, t.dir);
    moveOpenFiles(src, np);
    const remap = (x) => (under(x, src) ? np + x.slice(src.length) : x);
    const exp = [...expanded].map(remap);
    expanded.clear();
    exp.forEach((x) => expanded.add(x));
    if (t.dir !== rootDir) expanded.add(t.dir);      // show where it went
    selectedDir = remap(selectedDir);
    renderTabs();
    await refreshTree();
    setStatus(`Moved ${baseName(np)} into ${t.dir === rootDir ? baseName(rootDir) : baseName(t.dir)}`);
  } catch (err) {
    setStatus('Could not move: ' + cleanErr(err));
  }
});

// ---- Files dropped in from outside the app ----
let cfResolve = null;
function askConflict({ name, isDir, thereIsDir, remaining }) {
  return new Promise((resolve) => {
    cfResolve = resolve;
    const merge = isDir && thereIsDir;
    $('#cf-title').textContent = isDir ? 'This folder already exists' : 'This file already exists';
    $('#cf-text').textContent = merge
      ? `A folder named "${name}" is already here. Merge adds the new files to it and replaces files with the same name inside. Nothing else in it is deleted.`
      : `"${name}" is already here. Replace it with the one you dropped, or keep both?`;
    $('#cf-replace').textContent = merge ? 'Merge' : 'Replace';
    $('#cf-replace').dataset.action = merge ? 'merge' : 'replace';
    $('#cf-all').checked = false;
    $('.cf-all').hidden = remaining < 1;
    $('#cf-all-text').textContent = `Do this for the other ${remaining} that already exist`;
    $('#cf-modal').hidden = false;
    $('#cf-replace').focus();
  });
}
function finishConflict(action) {
  $('#cf-modal').hidden = true;
  const r = cfResolve; cfResolve = null;
  if (r) r({ action, all: $('#cf-all').checked });
}
$('#cf-replace').addEventListener('click', () => finishConflict($('#cf-replace').dataset.action));
$('#cf-keep').addEventListener('click', () => finishConflict('keep'));
$('#cf-skip').addEventListener('click', () => finishConflict('skip'));
$('#cf-cancel').addEventListener('click', () => finishConflict('cancel'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#cf-modal').hidden) finishConflict('cancel'); });

async function importDropped(dest, paths) {
  if (!rootDir) return setStatus('Open a folder first, then drop files into it.');
  if (!paths || !paths.length) return setStatus('Could not read the dropped files.');
  const info = await api.dropInfo(dest, paths);
  if (info.error) return setStatus(info.error);
  const todo = info.items.filter((x) => !x.skip);
  const skipped = info.items.filter((x) => x.skip);
  if (!todo.length) return setStatus(skipped.length ? `Nothing copied: ${skipped[0].name}, ${skipped[0].skip}.` : 'Nothing to copy.');
  const plan = [];
  let all = null;
  let left = todo.filter((x) => x.conflict).length;
  for (const it of todo) {
    if (!it.conflict) { plan.push({ src: it.src, name: it.name, action: 'copy' }); continue; }
    left--;
    let choice = all;
    if (!choice) {
      const r = await askConflict({ name: it.name, isDir: it.isDir, thereIsDir: it.thereIsDir, remaining: left });
      if (r.action === 'cancel') return setStatus('Nothing was copied.');
      choice = r.action;
      if (r.all) all = choice;
    }
    // Replace (a file) and Merge (a folder) only apply when both are the same kind. A file and a folder with one name: keep both, never delete.
    if ((choice === 'replace' || choice === 'merge') && it.isDir !== !!it.thereIsDir) choice = 'keep';
    if (choice === 'merge') choice = 'replace'; // the app treats a folder 'replace' as a merge
    plan.push({ src: it.src, name: it.name, action: choice });
  }
  setStatus('Copying…');
  const res = await api.dropImport(dest, plan);
  if (res.error) return setStatus(res.error);
  if (dest !== rootDir) expanded.add(dest);
  await refreshTree();
  await syncOpenFiles(); // a replaced file that is open should show the new text
  const bits = [`Copied ${res.copied} item${res.copied === 1 ? '' : 's'} into ${dest === rootDir ? baseName(rootDir) : baseName(dest)}`];
  if (res.failed.length) bits.push(`${res.failed.length} failed (${res.failed[0]})`);
  if (res.notSynced) bits.push(`${res.notSynced} file(s) too big or too many to send to GitHub`);
  setStatus(bits.join('. '));
}
