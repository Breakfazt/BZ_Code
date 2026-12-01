const $ = (s) => document.querySelector(s);

let monaco = null;
let editor = null;
let rootDir = null;
let active = null;               // path of the active file
const openFiles = new Map();     // path -> { model, savedVer, dirty }
const sep = navigator.platform.startsWith('Win') ? '\\' : '/';
const baseName = (p) => p.split(/[\\/]/).pop();

// ---------- Colors (see colors.js; the Colors page is further down) ----------
let colors = { main: ColorTools.DEFAULTS.main, secondary: ColorTools.DEFAULTS.secondary };
let palette = ColorTools.derive(colors.main, colors.secondary);

// Editor view settings (remembered between launches)
let fontSize = 14;
let wordWrap = false;
let autoSave = false;

function monacoThemeData() {
  const mp = palette.monaco;
  return {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: mp.comment, fontStyle: 'italic' },
      { token: 'keyword', foreground: mp.keyword },
      { token: 'string', foreground: '9ee6b8' },
      { token: 'number', foreground: 'ffd0a0' },
      { token: 'type', foreground: '8fd3ff' },
    ],
    colors: mp.colors,
  };
}

// Recomputes the palette from the two chosen colors and pushes it to the page, the editor and the terminal.
function applyColors() {
  palette = ColorTools.derive(colors.main, colors.secondary);
  const st = document.documentElement.style;
  for (const [k, v] of Object.entries(palette.css)) st.setProperty(k, v);
  if (monaco) {
    monaco.editor.defineTheme('purple-night', monacoThemeData());
    monaco.editor.setTheme('purple-night');
  }
  if (term) term.options.theme = { ...palette.term };
}

// ---------- Monaco setup ----------
const monacoBase = new URL('../node_modules/monaco-editor/min', location.href).href;
self.MonacoEnvironment = {
  getWorkerUrl: () =>
    'data:text/javascript;charset=utf-8,' +
    encodeURIComponent(
      `self.MonacoEnvironment = { baseUrl: '${monacoBase}/' };` +
      `importScripts('${monacoBase}/vs/base/worker/workerMain.js');`
    ),
};

require.config({ paths: { vs: monacoBase + '/vs' } });
require(['vs/editor/editor.main'], (m) => {
  monaco = m;
  monaco.editor.defineTheme('purple-night', monacoThemeData());
  editor = monaco.editor.create($('#editor'), {
    theme: 'purple-night',
    automaticLayout: true,
    fontSize,
    wordWrap: wordWrap ? 'on' : 'off',
    minimap: { enabled: false },
    model: null,
    // Code suggestions start OFF (see the Settings menu). These are Monaco's own switches.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    parameterHints: { enabled: false },
    tabCompletion: 'off',
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveActive);
  editor.addCommand(monaco.KeyCode.F5, runActive);
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, showSearch);
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Equal, () => setFontSize(fontSize + 1));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.NumpadAdd, () => setFontSize(fontSize + 1));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Minus, () => setFontSize(fontSize - 1));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.NumpadSubtract, () => setFontSize(fontSize - 1));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Digit0, () => setFontSize(14));
  // Ctrl+Space (manual suggestions) only works while Code suggestions is on.
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Space, () => {
    if (completionOn) editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
  });
  registerCompletion();
  restoreSession().then(() => { if (!tutorialSeen) showTutorialAsk(); });
  refreshLanguages();
});

function setStatus(msg) { $('#status').textContent = msg; }

// ---------- Language badges (the little tag in front of each file name) ----------
// Original flat badges: a colored tile with the language's short name. Colors stay the same whatever theme is chosen.
const BADGES = {
  py: ['Py', '#3b7bbf', '#fff', 'Python'], pyw: ['Py', '#3b7bbf', '#fff', 'Python'],
  js: ['JS', '#f2d024', '#222', 'JavaScript'], mjs: ['JS', '#f2d024', '#222', 'JavaScript'], cjs: ['JS', '#f2d024', '#222', 'JavaScript'],
  jsx: ['JSX', '#f2d024', '#222', 'JavaScript (React)'],
  ts: ['TS', '#3178c6', '#fff', 'TypeScript'], tsx: ['TSX', '#3178c6', '#fff', 'TypeScript (React)'],
  java: ['Ja', '#e07b1a', '#fff', 'Java'],
  c: ['C', '#5a67b5', '#fff', 'C'], h: ['H', '#7a5fb8', '#fff', 'C/C++ header'],
  cpp: ['C++', '#1f6fb5', '#fff', 'C++'], cc: ['C++', '#1f6fb5', '#fff', 'C++'], cxx: ['C++', '#1f6fb5', '#fff', 'C++'],
  hpp: ['H++', '#1f6fb5', '#fff', 'C++ header'],
  cs: ['C#', '#68217a', '#fff', 'C#'],
  go: ['Go', '#1fb0d3', '#fff', 'Go'],
  rs: ['Rs', '#b7410e', '#fff', 'Rust'],
  rb: ['Rb', '#cc342d', '#fff', 'Ruby'], php: ['PHP', '#777bb4', '#fff', 'PHP'],
  kt: ['Kt', '#7f52ff', '#fff', 'Kotlin'], swift: ['Sw', '#f0683a', '#fff', 'Swift'],
  html: ['<>', '#e34f26', '#fff', 'HTML'], htm: ['<>', '#e34f26', '#fff', 'HTML'],
  css: ['CSS', '#2f55d4', '#fff', 'CSS'],
  json: ['{}', '#8f8f8f', '#fff', 'JSON'], xml: ['XML', '#e8890c', '#fff', 'XML'],
  yml: ['YML', '#c33', '#fff', 'YAML'], yaml: ['YML', '#c33', '#fff', 'YAML'],
  md: ['MD', '#5f7d8c', '#fff', 'Markdown'], txt: ['TXT', '#7a7a7a', '#fff', 'Text'],
  sql: ['SQL', '#d98a00', '#fff', 'SQL'],
  sh: ['SH', '#3f9e4a', '#fff', 'Shell'], bat: ['BAT', '#3f9e4a', '#fff', 'Batch'], ps1: ['PS', '#2f6fb0', '#fff', 'PowerShell'],
};

function fileBadge(fileName) {
  const dot = fileName.lastIndexOf('.');
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  let b = BADGES[ext];
  if (!b) {
    const lang = typeof langForPath === 'function' ? langForPath(fileName) : null; // languages added as plugins
    if (lang) b = [lang.name.slice(0, 2), '#7a6aa8', '#fff', lang.name];
    else b = [ext ? ext.slice(0, 3).toUpperCase() : '·', '#6b6b78', '#fff', ext ? ext + ' file' : 'File'];
  }
  const el = document.createElement('span');
  el.className = 'ficon' + (b[0].length > 2 ? ' wide' : '');
  el.textContent = b[0];
  el.style.background = b[1];
  el.style.color = b[2];
  el.title = b[3];
  return el;
}

// ---------- File tree ----------
let selectedDir = null;          // where "new file" / "new folder" will create things
const expanded = new Set();      // folders the user has opened, kept across refreshes
const dirViews = new Map();      // folder path -> { container, depth }, so one folder can be refreshed alone
const parentOf = (p) => p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')));

async function renderDir(dir, container, depth) {
  dirViews.set(dir, { container, depth });
  let items;
  try { items = await api.readdir(dir); }
  catch (e) { container.textContent = 'Cannot read folder'; return; }
  container.replaceChildren();
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'row';
    row.style.paddingLeft = 8 + depth * 14 + 'px';
    row.dataset.path = it.path;
    row.dataset.dir = it.isDir ? '1' : '';
    row.draggable = true;
    if (it.isDir) row.textContent = '▸ ' + it.name;
    else row.append(fileBadge(it.name), it.name);
    container.appendChild(row);
    if (it.isDir) {
      const kids = document.createElement('div');
      kids.hidden = true;
      container.appendChild(kids);
      let loaded = false;
      row.addEventListener('click', async () => {
        selectedDir = it.path;
        kids.hidden = !kids.hidden;
        row.textContent = (kids.hidden ? '▸ ' : '▾ ') + it.name;
        if (kids.hidden) expanded.delete(it.path); else expanded.add(it.path);
        if (!loaded) { loaded = true; await renderDir(it.path, kids, depth + 1); }
      });
      if (expanded.has(it.path)) {          // reopen folders that were open before a refresh
        kids.hidden = false;
        row.textContent = '▾ ' + it.name;
        loaded = true;
        await renderDir(it.path, kids, depth + 1);
      }
    } else {
      row.addEventListener('click', () => { selectedDir = parentOf(it.path); openFile(it.path); });
    }
  }
}

async function openFolder() {
  const dir = await api.openFolder();
  if (!dir) return;
  rootDir = dir;
  selectedDir = dir;
  dirViews.clear();
  expanded.clear();
  $('#folder-name').textContent = baseName(dir);
  await renderDir(dir, $('#tree'), 0);
  persist();
  reindex();
}

// ---------- Session (reopen where you left off) ----------
let restoring = false;
let tutorialSeen = false;
let persistTimer = null;

// Everything remembered between launches.
function sessionData() {
  return {
    rootDir, active, files: [...openFiles.keys()], sidebarHidden, panelHidden, completion: completionOn,
    tutorialSeen, colors, fontSize, wordWrap, autoSave,
  };
}
// Saves the folder, open tabs and active file shortly after any change.
function persist() {
  if (restoring) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => { api.saveSession(sessionData()).catch(() => {}); }, 300);
}

async function restoreSession() {
  restoring = true;
  try {
    const s = await api.loadSession();
    if (!s || typeof s !== 'object') return;
    if (typeof s.tutorialSeen === 'boolean') tutorialSeen = s.tutorialSeen;
    if (s.colors && typeof s.colors === 'object') {
      const m = ColorTools.normHex(s.colors.main), c2 = ColorTools.normHex(s.colors.secondary);
      if (m) colors.main = m;
      if (c2) colors.secondary = c2;
      applyColors();
    }
    if (typeof s.sidebarHidden === 'boolean') setSidebarHidden(s.sidebarHidden);
    if (typeof s.panelHidden === 'boolean') setPanelHidden(s.panelHidden);
    if (typeof s.completion === 'boolean') setCompletion(s.completion);
    if (Number.isFinite(s.fontSize)) fontSize = Math.max(8, Math.min(40, Math.round(s.fontSize)));
    if (typeof s.wordWrap === 'boolean') wordWrap = s.wordWrap;
    if (typeof s.autoSave === 'boolean') autoSave = s.autoSave;
    applyView();

    if (typeof s.rootDir === 'string') {
      try {
        await api.readdir(s.rootDir); // throws if the folder no longer exists
        rootDir = s.rootDir;
        selectedDir = rootDir;
        dirViews.clear();
        $('#folder-name').textContent = baseName(rootDir);
        await renderDir(rootDir, $('#tree'), 0);
        reindex();
      } catch { /* folder is gone: start empty */ }
    }

    const files = Array.isArray(s.files) ? s.files.filter((f) => typeof f === 'string') : [];
    for (const f of files) await openFile(f); // files that were deleted are skipped
    if (typeof s.active === 'string' && openFiles.has(s.active)) activate(s.active);
  } finally {
    restoring = false;
    for (const [p, f] of openFiles) applyLanguage(f.model, p);
    persist();
  }
}

// ---------- Tabs / files ----------
function renderTabs() {
  const tabs = $('#tabs');
  tabs.replaceChildren();
  for (const [p, f] of openFiles) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (p === active ? ' active' : '');
    const name = document.createElement('span');
    name.append(fileBadge(baseName(p)), baseName(p));
    const mark = document.createElement('span');
    mark.className = f.dirty ? 'dirty' : 'x';
    mark.textContent = f.dirty ? '●' : '×';
    mark.addEventListener('click', (e) => { e.stopPropagation(); closeFile(p); });
    tab.append(name, mark);
    tab.addEventListener('click', () => activate(p));
    tabs.appendChild(tab);
  }
  document.querySelectorAll('#tree .row').forEach((r) =>
    r.classList.toggle('active', r.dataset.path === active)
  );
  persist();
}

function activate(p) {
  active = p;
  editor.setModel(openFiles.get(p).model);
  editor.focus();
  renderTabs();
}

async function openFile(p) {
  if (!monaco) return;
  if (openFiles.has(p)) return activate(p);
  let text;
  try { text = await api.readFile(p); }
  catch (e) { return setStatus('Could not open ' + baseName(p) + ': ' + e.message); }
  const model = monaco.editor.createModel(text, undefined, monaco.Uri.file(p));
  applyLanguage(model, p);
  openFiles.set(p, makeEntry(model, p));
  activate(p);
}

// One open file: its editor model, whether it has unsaved changes, and the auto-save timer.
function makeEntry(model, p) {
  const entry = { model, savedVer: model.getAlternativeVersionId(), dirty: false, timer: null };
  model.onDidChangeContent(() => {
    const dirty = model.getAlternativeVersionId() !== entry.savedVer;
    if (dirty !== entry.dirty) { entry.dirty = dirty; renderTabs(); }
    if (autoSave && dirty) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => { saveFile(p).catch(() => {}); }, 1000);
    }
  });
  return entry;
}

function closeFile(p) {
  const f = openFiles.get(p);
  if (f.dirty && !confirm(baseName(p) + ' has unsaved changes. Close anyway?')) return;
  clearRunErrors(p);
  clearTimeout(f.timer);
  f.model.dispose();
  openFiles.delete(p);
  if (active === p) {
    const next = [...openFiles.keys()].pop() || null;
    active = next;
    if (next) editor.setModel(openFiles.get(next).model);
    else editor.setModel(null);
  }
  renderTabs();
}

async function saveFile(p) {
  const f = openFiles.get(p);
  if (!f || f.model.isDisposed()) return;
  clearTimeout(f.timer);
  const ver = f.model.getAlternativeVersionId();
  await api.writeFile(p, f.model.getValue());
  f.savedVer = ver;
  f.dirty = f.model.getAlternativeVersionId() !== ver; // typed more while it was saving?
  renderTabs();
  updateIndexFor(p); // keep suggestions in step with what you just wrote
}

async function saveActive() {
  if (!active) return;
  await saveFile(active);
  setStatus('Saved ' + baseName(active));
}

async function saveAll() {
  for (const [p, f] of [...openFiles]) if (f.dirty) await saveFile(p);
}

// ---------- New file ----------
// New items go into the folder you last clicked (or the project root).
let newKind = 'file';
function startNew(kind) {
  if (!rootDir) return setStatus('Open a folder first.');
  newKind = kind;
  const target = selectedDir || rootDir;
  const input = $('#new-file-input');
  input.placeholder = `new ${kind} in ${baseName(target)}, then Enter`;
  input.hidden = false;
  input.value = '';
  input.focus();
}
async function refreshTree() {
  if (!rootDir) return setStatus('Open a folder first.');
  dirViews.clear();
  try { await api.readdir(rootDir); } catch { return setStatus('That folder no longer exists.'); }
  await renderDir(rootDir, $('#tree'), 0);
  if (selectedDir && !dirViews.has(selectedDir)) selectedDir = rootDir; // selected folder was deleted
  reindex();
  setStatus('File list refreshed');
}
$('#btn-refresh').addEventListener('click', refreshTree);
$('#btn-new').addEventListener('click', () => startNew('file'));
$('#btn-new-folder').addEventListener('click', () => startNew('folder'));

$('#new-file-input').addEventListener('keydown', async (e) => {
  const input = e.target;
  if (e.key === 'Escape') { input.hidden = true; return; }
  if (e.key !== 'Enter') return;
  const name = input.value.trim();
  input.hidden = true;
  // A plain name only: no path separators, so it can't escape the target folder.
  if (!name || /[\\/]/.test(name) || name === '.' || name === '..') {
    return setStatus('Use a plain name (no slashes).');
  }
  const target = selectedDir || rootDir;
  const p = target + sep + name;
  try {
    if (newKind === 'folder') await api.createFolder(p);
    else await api.createFile(p);
  } catch (err) {
    return setStatus(/EEXIST/.test(err.message) ? `"${name}" already exists.` : `Could not create "${name}".`);
  }
  const view = dirViews.get(target) || { container: $('#tree'), depth: 0 };
  await renderDir(target, view.container, view.depth);
  if (newKind === 'file') openFile(p);
  else setStatus(`Created folder ${name}`);
});

// ---------- Running ----------
const out = $('#output');
let running = false;

let typedEl = null;   // shows what you've typed but not sent yet, with a blinking caret
let pending = '';

function appendOut(text, kind) {
  const span = document.createElement('span');
  if (kind) span.className = kind;
  span.textContent = text;
  // Keep what you're typing at the very end, after any new program output.
  if (typedEl && typedEl.parentNode === out) out.insertBefore(span, typedEl);
  else out.appendChild(span);
  out.scrollTop = out.scrollHeight;
}

function renderPending() {
  if (!typedEl) return;
  if (typedEl.parentNode !== out) out.appendChild(typedEl); // e.g. after pressing Clear
  typedEl.textContent = pending;
  out.scrollTop = out.scrollHeight;
}

function setRunning(v) {
  running = v;
  $('#btn-run').disabled = v;
  $('#btn-stop').disabled = !v;
  pending = '';
  if (v) {
    typedEl = document.createElement('span');
    typedEl.className = 'typed';
    out.appendChild(typedEl);
    out.focus({ preventScroll: true }); // so you can answer input() straight away
    setStatus('Running. Type in the Output panel to answer input.');
  } else if (typedEl) {
    typedEl.remove();
    typedEl = null;
  }
}

async function runActive() {
  if (!active || running) return;
  showPanel('output');
  await saveActive();
  out.replaceChildren();
  runOutput = '';
  runFile = active;
  clearRunErrors();
  const res = await api.run(active);
  if (res.error) return appendOut(res.error + '\n', 'err');
  setRunning(true);
}

api.onRunData((p) => {
  appendOut(p.text, p.kind === 'out' ? '' : p.kind);
  if (runOutput.length < 200000) runOutput += p.text;
});
api.onRunExit((code) => {
  appendOut(`\n[process exited with code ${code}]\n`, 'info');
  setRunning(false);
  markErrors(runOutput, runFile, code).catch(() => {});
});

// ---- Typing straight into the Output panel (answers input(), Scanner, etc.) ----
function sendLine(line) {
  // Programs don't echo piped input, so show the line ourselves.
  const done = document.createElement('span');
  done.className = 'sent';
  done.textContent = line + '\n';
  if (typedEl && typedEl.parentNode === out) out.insertBefore(done, typedEl);
  else out.appendChild(done);
  api.sendStdin(line + '\n');
}

out.addEventListener('keydown', (e) => {
  if (!running) return;
  const altGr = !!(e.getModifierState && e.getModifierState('AltGraph')); // AltGr reports Ctrl+Alt on Windows
  if ((e.ctrlKey || e.metaKey) && !altGr) {
    // Ctrl+C with nothing selected stops the program; with a selection it still copies.
    if (e.key.toLowerCase() === 'c' && !String(window.getSelection()).length) { e.preventDefault(); api.stop(); }
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    sendLine(pending);
    pending = '';
    renderPending();
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    pending = pending.slice(0, -1);
    renderPending();
  } else if (e.key.length === 1 && (!e.altKey || altGr)) {
    e.preventDefault();
    pending += e.key;
    renderPending();
  }
});

document.addEventListener('paste', (e) => {
  if (!running || document.activeElement !== out) return;
  e.preventDefault();
  const parts = e.clipboardData.getData('text').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < parts.length - 1; i++) { pending += parts[i]; sendLine(pending); pending = ''; }
  pending += parts[parts.length - 1];
  renderPending();
});

// ---------- Languages (plugins) ----------
let languages = [];
const registered = new Set();

function langForPath(p) {
  const i = p.lastIndexOf('.');
  const ext = i >= 0 ? p.slice(i).toLowerCase() : '';
  return languages.find((l) => l.extensions.includes(ext));
}

function applyLanguage(model, p) {
  const lang = langForPath(p);
  const id = lang && (lang.monarch ? lang.id : lang.monacoLanguage);
  if (id) monaco.editor.setModelLanguage(model, id);
}

async function refreshLanguages() {
  languages = await api.listLanguages();
  for (const lang of languages) {
    if (!lang.monarch) continue;
    try {
      if (!registered.has(lang.id)) {
        monaco.languages.register({ id: lang.id, extensions: lang.extensions, aliases: [lang.name] });
        registered.add(lang.id);
      }
      monaco.languages.setMonarchTokensProvider(lang.id, lang.monarch);
      if (lang.configuration) monaco.languages.setLanguageConfiguration(lang.id, lang.configuration);
    } catch (e) {
      setStatus(`Bad syntax grammar in ${lang.name}: ${e.message}`);
    }
  }
  for (const [p, f] of openFiles) applyLanguage(f.model, p);
}

// Languages page: grouped, laid out in columns so it is wide rather than tall.
const LANG_GROUPS = [
  ['Programming', ['python', 'javascript', 'typescript', 'java', 'c', 'cpp', 'c-header', 'csharp', 'go', 'rust', 'kotlin', 'swift', 'ruby', 'php']],
  ['Scripts and shell', ['shell', 'batch', 'powershell']],
  ['Web', ['html', 'css', 'javascript-react', 'typescript-react']],
  ['Data and documents', ['json', 'xml', 'yaml', 'sql', 'markdown', 'text']],
];

function showLanguages(msg) {
  $('#lang-modal').hidden = false;
  $('#lang-msg').textContent = msg || '';
  const list = $('#lang-list');
  list.replaceChildren();

  const byId = new Map(languages.map((l) => [l.id, l]));
  const used = new Set();
  const groups = LANG_GROUPS.map(([title, ids]) => [title, ids.map((id) => byId.get(id)).filter(Boolean)]);
  groups.forEach(([, items]) => items.forEach((l) => used.add(l.id)));
  const extra = languages.filter((l) => !used.has(l.id)); // languages the user added themselves
  if (extra.length) groups.push(['Added by you', extra]);

  const ready = languages.filter((l) => l.installed).length;
  const sum = document.createElement('div');
  sum.className = 'lang-sum';
  sum.textContent = `${ready} of ${languages.length} ready to use. Click a language marked ✗ to see how to get it.`;
  list.appendChild(sum);

  for (const [title, items] of groups) {
    if (!items.length) continue;
    const h = document.createElement('h4');
    h.className = 'lang-group';
    h.textContent = title;
    const grid = document.createElement('div');
    grid.className = 'lang-grid';
    for (const l of items) {
      const card = document.createElement('div');
      card.className = 'lang-card' + (l.installed ? '' : ' missing');
      const mark = document.createElement('span');
      mark.className = 'lang-mark';
      mark.textContent = l.installed ? '✓' : '✗';
      const text = document.createElement('span');
      text.className = 'lang-text';
      const name = document.createElement('b');
      name.textContent = l.name;
      const exts = document.createElement('small');
      exts.textContent = l.extensions.join(' ') + (l.run ? '' : '  · edit only');
      text.append(name, exts);
      card.append(mark, fileBadge('x' + l.extensions[0]), text);
      if (!l.installed) {
        card.title = l.installHint || 'Not found';
        card.addEventListener('click', () => { $('#lang-msg').textContent = `${l.name} not found. ${l.installHint || ''}`; });
      }
      grid.appendChild(card);
    }
    list.append(h, grid);
  }
}

$('#mi-tutorial').addEventListener('click', () => { closeViewMenu(); startTutorial(); });
$('#mi-langs').addEventListener('click', async () => {
  closeViewMenu();
  setStatus('Checking installed languages…');
  await refreshLanguages();
  setStatus('');
  showLanguages();
});
const toolLines = {};
api.onToolProgress(({ id, text }) => {
  toolLines[id] = text;
  $('#tool-progress').textContent = Object.entries(toolLines).map(([k, v]) => `${k}: ${v}`).join('\n');
});
async function runToolInstall(ids) {
  const btn = $('#lang-tools');
  btn.disabled = true;
  for (const k of Object.keys(toolLines)) delete toolLines[k];
  $('#tool-progress').textContent = '';
  $('#lang-msg').textContent = 'Installing toolchains. This downloads several hundred MB and can take a few minutes…';
  const r = await api.installToolchains(ids);
  btn.disabled = false;
  if (r.error) return showLanguages(r.error);
  await refreshLanguages();
  const failed = r.results.filter((x) => x.status === 'failed');
  showLanguages(
    failed.length
      ? 'Some installs failed:\n' + failed.map((f) => `${f.name}: ${f.error}`).join('\n')
      : 'Selected toolchains are ready.'
  );
}

// Picker: choose specific toolchains, or select all of the ones not installed yet.
async function openToolPicker() {
  const list = $('#tool-list');
  $('#tool-modal').hidden = false;
  $('#tool-go').disabled = true;
  $('#tool-all').disabled = true;
  $('#tool-all').checked = false;
  $('#tool-note').textContent = '';
  list.textContent = 'Checking what is already installed…';

  let tools;
  try { tools = await api.listToolchains(); }
  catch { list.textContent = 'Could not check the installed toolchains.'; return; }

  list.replaceChildren();
  const boxes = [];
  const sync = () => {
    const open = boxes.filter((b) => !b.disabled);
    $('#tool-go').disabled = !boxes.some((b) => b.checked);
    $('#tool-all').checked = open.length > 0 && open.every((b) => b.checked);
    const on = (id) => boxes.some((b) => b.checked && b.value === id);
    $('#tool-note').textContent = on('rust') ? 'Rust needs the C and C++ compiler, so it is added automatically if missing.'
      : on('kotlin') ? 'Kotlin needs Java, so it is added automatically if missing.' : '';
  };

  for (const t of tools) {
    const row = document.createElement('label');
    row.className = 'tool-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = t.id;
    box.disabled = t.installed;
    box.addEventListener('change', sync);
    boxes.push(box);
    const text = document.createElement('span');
    text.className = 'tool-text';
    const name = document.createElement('b');
    name.textContent = t.name;
    const meta = document.createElement('small');
    meta.textContent = t.installed ? '✓ ready' : (t.covers === t.name ? t.size : `${t.covers} · ${t.size}`);
    text.append(name, meta);
    row.append(box, text);
    list.appendChild(row);
  }

  $('#tool-all').disabled = boxes.every((b) => b.disabled);
  if ($('#tool-all').disabled) $('#tool-note').textContent = 'Everything is already available.';
  $('#tool-all').onchange = (e) => {
    boxes.forEach((b) => { if (!b.disabled) b.checked = e.target.checked; });
    sync();
  };
  $('#tool-go').onclick = () => {
    const ids = boxes.filter((b) => b.checked).map((b) => b.value);
    $('#tool-modal').hidden = true;
    runToolInstall(ids);
  };
}
$('#lang-tools').addEventListener('click', openToolPicker);
$('#tool-cancel').addEventListener('click', () => { $('#tool-modal').hidden = true; });
$('#lang-install').addEventListener('click', async () => {
  const r = await api.installLanguage();
  if (!r) return;
  if (r.error) return showLanguages(r.error);
  await refreshLanguages();
  showLanguages(`Installed ${r.name}.`);
});
$('#lang-folder').addEventListener('click', async () => {
  await api.openLanguagesFolder();
  $('#lang-msg').textContent = 'Drop a language folder in there, then reopen Languages to refresh.';
});
$('#lang-close').addEventListener('click', () => { $('#lang-modal').hidden = true; });

// ---------- "Language not found?" help: languages the installer does not cover ----------
const INSTALLER_COVERS = new Set(['python', 'javascript', 'typescript', 'java', 'c', 'cpp', 'rust', 'go', 'php', 'ruby', 'kotlin', 'csharp']);

async function showHowTo() {
  if (!languages.length) await refreshLanguages();
  const list = $('#how-list');
  list.replaceChildren();
  const items = languages.filter((l) => l.run && !INSTALLER_COVERS.has(l.id));
  for (const l of items) {
    const card = document.createElement('div');
    card.className = 'how-card';
    const head = document.createElement('div');
    head.className = 'how-head';
    const st = document.createElement('span');
    st.className = 'lang-mark' + (l.installed ? '' : ' bad');
    st.textContent = l.installed ? '✓' : '✗';
    const nm = document.createElement('b');
    nm.textContent = l.name;
    head.append(st, fileBadge('x' + l.extensions[0]), nm);
    const hint = document.createElement('div');
    hint.className = 'how-hint';
    hint.textContent = l.installHint || 'Install its tools and make sure they are on your PATH.';
    card.append(head, hint);
    list.appendChild(card);
  }
  const tip = document.createElement('div');
  tip.className = 'how-tip';
  tip.textContent = 'Using a language that is not listed at all? Add it with "Add a language from a folder…" below. Each language is a folder with a language.json file.';
  list.appendChild(tip);
  $('#how-modal').hidden = false;
}
const closeHowTo = () => { $('#how-modal').hidden = true; };
$('#lang-howto').addEventListener('click', () => { $('#lang-modal').hidden = true; showHowTo(); });
$('#tool-howto').addEventListener('click', () => { $('#tool-modal').hidden = true; $('#lang-modal').hidden = true; showHowTo(); });
$('#how-close').addEventListener('click', closeHowTo);
$('#how-modal').addEventListener('click', (e) => { if (e.target.id === 'how-modal') closeHowTo(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#how-modal').hidden) closeHowTo(); });
$('#how-own').addEventListener('click', async () => {
  const r = await api.installLanguage();
  if (!r) return;
  closeHowTo();
  await refreshLanguages();
  showLanguages(r.error || `Installed ${r.name}.`);
});

// ---------- Bottom panel: Output / Terminal ----------
let term = null;
let fitAddon = null;
let termId = null;
let termStarted = false;

function showPanel(view) {
  setPanelHidden(false); // running code or clicking a tab should never leave you staring at nothing
  document.querySelectorAll('.ptab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#view-output').hidden = view !== 'output';
  $('#view-terminal').hidden = view !== 'terminal';
  $('#output-tools').hidden = view !== 'output';
  $('#terminal-tools').hidden = view !== 'terminal';
  if (view === 'terminal') openTerminal();
}
document.querySelectorAll('.ptab').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.view)));

function fitTerminal() {
  if (!term || $('#view-terminal').hidden) return;
  try { fitAddon.fit(); } catch { return; }
  if (termId != null) api.termResize(termId, term.cols, term.rows);
}

async function startShell() {
  termStarted = true;
  const r = await api.termCreate({
    cols: term.cols, rows: term.rows, cwd: rootDir || null, shell: $('#term-shell').value,
  });
  if (r.error) {
    term.write('\x1b[31m' + r.error + '\x1b[0m\r\n');
    termStarted = false;
    return;
  }
  termId = r.id;
  fitTerminal();
}

async function openTerminal() {
  if (!term) {
    // The UMD builds expose either the class itself or an object holding it.
    const Term = window.Terminal && (window.Terminal.Terminal || window.Terminal);
    const Fit = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
    if (typeof Term !== 'function' || typeof Fit !== 'function') {
      $('#term').textContent = 'Terminal files are missing. Run "npm install" in the project folder, then restart.';
      return;
    }
    const shells = await api.termShells();
    for (const s of shells) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      $('#term-shell').appendChild(opt);
    }
    term = new Term({
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize,
      cursorBlink: true,
      theme: { ...palette.term },
    });
    fitAddon = new Fit();
    term.loadAddon(fitAddon);
    term.open($('#term'));
    term.onData((d) => { if (termId != null) api.termWrite(termId, d); });
    let raf = 0;
    new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fitTerminal); })
      .observe($('#view-terminal'));
  }
  fitTerminal();
  if (!termStarted) await startShell();
  term.focus();
}

// Output arrives before the create call returns, so accept data while the id is still unknown.
api.onTermData(({ id, data }) => { if (term && (termId === null || id === termId)) term.write(data); });
api.onTermExit(({ id, code }) => {
  if (!term || id !== termId) return;
  term.write(`\r\n\x1b[90m[shell exited with code ${code}. Press Restart for a new one.]\x1b[0m\r\n`);
  termId = null;
  termStarted = false;
});
$('#term-restart').addEventListener('click', async () => {
  if (!term) return;
  if (termId != null) { const old = termId; termId = null; await api.termKill(old); }
  term.reset();
  await startShell();
  term.focus();
});
$('#term-shell').addEventListener('change', () => $('#term-restart').click());

// Drag the bar above the panel to resize it.
$('#panel-resizer').addEventListener('mousedown', (e) => {
  e.preventDefault();
  const startY = e.clientY;
  const startH = $('#panel').offsetHeight;
  const move = (ev) => {
    const h = Math.max(100, Math.min(window.innerHeight - 200, startH + (startY - ev.clientY)));
    $('#panel').style.height = h + 'px';
  };
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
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
          quickSuggestions: false,
          suggestOnTriggerCharacters: false,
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
    <li>Click <b>🔍</b> or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> to search every file in the folder. Click a result to jump to it.</li>
    <li>When you close and reopen BZ Code, your folder and open files come back.</li></ul>` },
  { title: 'Write and save code', body: `<ul>
    <li>Type in the editor. Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save. A dot on a tab means it has unsaved changes.</li>
    <li>Click the <b>×</b> on a tab to close it. Closing the whole window asks first if anything is unsaved.</li>
    <li>Colors and the language are picked from the file ending, like <code>.py</code> or <code>.java</code>.</li>
    <li>Want it to save for you? Turn on <b>⚙ Settings → Auto save</b>. <b>Word wrap</b> is there too, and <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> (or <kbd>Ctrl</kbd> and the mouse wheel) changes the text size.</li></ul>` },
  { title: 'Run your program', body: `<ul>
    <li>Press <b>▶ Run</b> or <kbd>F5</kbd>. The file is saved and run, and the result shows in the <b>Output</b> tab at the bottom.</li>
    <li>If your program asks for input (like Python's <code>input()</code>), click the Output panel, type your answer and press <kbd>Enter</kbd>.</li>
    <li><b>■ Stop</b> ends a program that is still running.</li></ul>` },
  { title: 'Errors are marked for you', body: `<ul>
    <li>When a program fails, the line with the error turns <b style="color:#ff4d6d">red</b> and a red mark appears on the scrollbar on the right.</li>
    <li>Hover over the line to read the message. It is also shown in the bar at the top.</li>
    <li>The marks go away when you edit the file or run it again.</li></ul>` },
  { title: 'Built-in terminal', body: `<ul>
    <li>Click the <b>Terminal</b> tab at the bottom for a real command line, like in VS Code.</li>
    <li>Use the dropdown to switch between Command Prompt and PowerShell. It opens in your project folder.</li>
    <li>Good for things like <code>npm install</code>, <code>git</code>, or programs that need a lot of typing.</li></ul>` },
  { title: 'Languages', body: `<ul>
    <li>Open <b>⚙ Settings → Languages…</b> to see which languages are ready to run.</li>
    <li>Missing one? Use the <b>one-click installer</b>. You can pick specific languages or choose all of them. Python, JavaScript/TypeScript, Java, C/C++, C#, Rust, Go, Kotlin, PHP and Ruby are included.</li>
    <li>Everything installs inside BZ Code, so nothing else on your computer changes.</li>
    <li>Swift, Shell, Batch and PowerShell are built in too, but need their own tools installed. <b>HTML</b> files open in your web browser when you press Run. CSS, JSON, XML, YAML, Markdown, SQL and text files are for editing only.</li></ul>` },
  { title: 'Code suggestions', body: `<ul>
    <li>Turn it on under <b>⚙ Settings → Code suggestions</b>. It starts off.</li>
    <li>It learns from the current file and the other code in your open folder, then suggests names as you type. Picking a function fills in its arguments, and <kbd>Tab</kbd> jumps between them.</li>
    <li>Type <code>self.</code> or an object name and a dot to see its methods. Short words like <code>for</code> or <code>def</code> offer ready-made templates.</li>
    <li><kbd>Ctrl</kbd>+<kbd>Space</kbd> opens suggestions manually. Everything stays on your computer.</li></ul>` },
  { title: 'Change the colors', body: `<ul>
    <li>Open <b>⚙ Settings → Colors…</b> to restyle the whole app. It starts out purple and white.</li>
    <li>Pick a <b>Main color</b> (backgrounds, buttons, accents) and a <b>Secondary color</b> (highlights, titles, the cursor). Click one, then choose a new color.</li>
    <li>Use the <b>Palette</b> tab for quick presets, the <b>Color wheel</b> tab to drag to any shade (with a brightness slider), or the <b>Hex code</b> tab to type an exact code like <code>#ff8800</code>.</li>
    <li>Changes show instantly in the editor, terminal and menus, and are remembered next time. <b>Reset to original colors</b> brings back purple and white.</li></ul>` },
  { title: 'Settings and shortcuts', body: `<ul>
    <li><b>⚙ Settings</b> lets you hide the file list or the bottom panel for more room, or hide both at once.</li>
    <li><kbd>Ctrl</kbd>+<kbd>B</kbd> shows or hides the file list. <kbd>Ctrl</kbd>+<kbd>J</kbd> shows or hides the bottom panel.</li>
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
    ['Show / hide the file list', 'Ctrl+B'],
    ['Show / hide the bottom panel', 'Ctrl+J'],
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
  $('#mi-autosave .chk').textContent = autoSave ? '✓' : '';
  $('#mi-wrap .chk').textContent = wordWrap ? '✓' : '';
  $('#mi-all-label').textContent = sidebarHidden && panelHidden ? 'Show both' : 'Hide both';
}
function toggleFocus() {
  const hide = !(sidebarHidden && panelHidden);
  setSidebarHidden(hide);
  setPanelHidden(hide);
}

// ---------- Text size, word wrap and auto save ----------
function applyView() {
  if (editor) editor.updateOptions({ fontSize, wordWrap: wordWrap ? 'on' : 'off' });
  if (term) { term.options.fontSize = fontSize; fitTerminal(); }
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
tree.addEventListener('dragover', (e) => {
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

// A small name box (window.prompt does not exist in Electron).
let nameResolve = null;
function askName(title, initial, selectEnd, err) {
  return new Promise((resolve) => {
    nameResolve = resolve;
    $('#name-title').textContent = title;
    $('#name-err').textContent = err || '';
    const inp = $('#name-input');
    inp.value = initial;
    $('#name-modal').hidden = false;
    inp.focus();
    inp.setSelectionRange(0, selectEnd == null ? initial.length : selectEnd);
  });
}
function finishName(v) {
  $('#name-modal').hidden = true;
  const r = nameResolve;
  nameResolve = null;
  if (r) r(v);
}
$('#name-ok').addEventListener('click', () => finishName($('#name-input').value));
$('#name-cancel').addEventListener('click', () => finishName(null));
$('#name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') finishName(e.target.value);
  else if (e.key === 'Escape') finishName(null);
});

// After a rename: tabs that were open under the old path now point at the new one.
function moveOpenFiles(oldP, newP) {
  const entries = [...openFiles];
  openFiles.clear();
  let newActive = active;
  for (const [p, f] of entries) {
    if (!under(p, oldP)) { openFiles.set(p, f); continue; }
    const np = newP + p.slice(oldP.length);
    const text = f.model.getValue();
    const wasDirty = f.dirty;
    clearRunErrors(p);
    clearTimeout(f.timer);
    f.model.dispose();
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.file(np));
    applyLanguage(model, np);
    const entry = makeEntry(model, np);
    if (wasDirty) { entry.savedVer = -1; entry.dirty = true; } // keep unsaved changes marked as unsaved
    openFiles.set(np, entry);
    if (active === p) newActive = np;
  }
  active = newActive;
  if (active && openFiles.has(active)) editor.setModel(openFiles.get(active).model);
}

function closeOpenUnder(base) {
  for (const [p, f] of [...openFiles]) {
    if (!under(p, base)) continue;
    clearRunErrors(p);
    clearTimeout(f.timer);
    f.model.dispose();
    openFiles.delete(p);
  }
  if (active && !openFiles.has(active)) {
    active = [...openFiles.keys()].pop() || null;
    editor.setModel(active ? openFiles.get(active).model : null);
  }
  renderTabs();
}

async function renameItem(p, isDir) {
  const oldName = baseName(p);
  const dot = oldName.lastIndexOf('.');
  let initial = oldName;
  let err = '';
  for (;;) {
    const name = await askName(isDir ? 'Rename folder' : 'Rename file', initial, !isDir && dot > 0 ? dot : null, err);
    if (name === null || name.trim() === oldName) return;
    try {
      const np = await api.renameFile(p, name);
      moveOpenFiles(p, np);
      const remap = (x) => (under(x, p) ? np + x.slice(p.length) : x);
      const exp = [...expanded].map(remap);
      expanded.clear();
      exp.forEach((x) => expanded.add(x));
      selectedDir = remap(selectedDir);
      renderTabs();
      await refreshTree();
      setStatus(`Renamed to ${baseName(np)}`);
      return;
    } catch (e) {
      err = cleanErr(e);
      initial = name;
    }
  }
}

async function deleteItem(p, isDir) {
  const name = baseName(p);
  if (!confirm(`Move "${name}"${isDir ? ' and everything in it' : ''} to the Recycle Bin?`)) return;
  try { await api.deleteFile(p); }
  catch (e) { return setStatus('Could not delete: ' + cleanErr(e)); }
  closeOpenUnder(p);
  for (const x of [...expanded]) if (under(x, p)) expanded.delete(x);
  if (under(selectedDir, p)) selectedDir = rootDir;
  await refreshTree();
  setStatus(`Moved "${name}" to the Recycle Bin`);
}

// ---------- Find in files ----------
let searchSeq = 0;
function showSearch() {
  if (!rootDir) return setStatus('Open a folder first.');
  const inp = $('#search-input');
  if (editor) {
    const sel = editor.getSelection();
    const m = editor.getModel();
    if (m && sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber) inp.value = m.getValueInRange(sel);
  }
  $('#search-modal').hidden = false;
  inp.focus();
  inp.select();
}
function closeSearch() { $('#search-modal').hidden = true; if (editor) editor.focus(); }

async function openAt(m) {
  closeSearch();
  await openFile(m.path);
  const f = openFiles.get(m.path);
  if (!f || !editor) return;
  editor.setSelection(new monaco.Range(m.line, m.col, m.line, m.col + m.len));
  editor.revealLineInCenter(m.line);
  editor.focus();
}

async function runSearch() {
  const q = $('#search-input').value;
  const box = $('#search-results');
  const st = $('#search-status');
  if (!q) { box.replaceChildren(); st.textContent = ''; return; }
  if (!rootDir) { st.textContent = 'Open a folder first.'; return; }
  const cs = $('#search-cs').checked;
  const seq = ++searchSeq;
  st.textContent = 'Searching…';
  let r;
  try { r = await api.searchFiles(rootDir, q, cs); }
  catch { st.textContent = 'The search failed.'; return; }
  if (seq !== searchSeq) return; // a newer search replaced this one
  box.replaceChildren();
  const byFile = new Map();
  for (const m of r.results) {
    if (!byFile.has(m.path)) byFile.set(m.path, []);
    byFile.get(m.path).push(m);
  }
  for (const [p, list] of byFile) {
    const h = document.createElement('div');
    h.className = 'sr-file';
    h.append(fileBadge(baseName(p)), `${p.slice(rootDir.length + 1)}  (${list.length})`);
    box.appendChild(h);
    for (const m of list) {
      const row = document.createElement('div');
      row.className = 'sr-line';
      const n = document.createElement('span');
      n.className = 'sr-n';
      n.textContent = m.line;
      const t = document.createElement('span');
      t.className = 'sr-t';
      const at = cs ? m.text.indexOf(q) : m.text.toLowerCase().indexOf(q.toLowerCase());
      if (at >= 0) {
        const mk = document.createElement('mark');
        mk.textContent = m.text.slice(at, at + q.length);
        t.append(m.text.slice(0, at), mk, m.text.slice(at + q.length));
      } else t.textContent = m.text;
      row.append(n, t);
      row.addEventListener('click', () => openAt(m));
      box.appendChild(row);
    }
  }
  const total = r.results.length;
  st.textContent = total
    ? `${total} match${total === 1 ? '' : 'es'} in ${byFile.size} file${byFile.size === 1 ? '' : 's'}${r.truncated ? ' (stopped early, try a more specific search)' : ''}. Searches saved files.`
    : 'No matches.';
}
$('#btn-search').addEventListener('click', showSearch);
$('#search-go').addEventListener('click', runSearch);
$('#search-close').addEventListener('click', closeSearch);
$('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
$('#search-cs').addEventListener('change', runSearch);
$('#search-modal').addEventListener('click', (e) => { if (e.target.id === 'search-modal') closeSearch(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#search-modal').hidden) closeSearch(); });

// ---------- Closing the window with unsaved files ----------
api.onClosing(async () => {
  const dirty = [...openFiles].filter(([, f]) => f.dirty).map(([p]) => baseName(p));
  if (dirty.length) {
    const choice = await api.askUnsaved(dirty);
    if (choice === 'cancel') return;
    if (choice === 'save') {
      try { await saveAll(); }
      catch (e) { return setStatus('Could not save, so the window stays open: ' + cleanErr(e)); }
    }
  }
  try { await api.saveSession(sessionData()); } catch { /* closing anyway */ }
  api.closeNow();
});

// ---------- Buttons / shortcuts ----------
// View menu: pick what to show. A check mark means "currently shown".
const viewMenu = $('#view-menu');
const closeViewMenu = () => { viewMenu.hidden = true; };
$('#btn-view').addEventListener('click', () => { viewMenu.hidden = !viewMenu.hidden; });
$('#mi-sidebar').addEventListener('click', () => { setSidebarHidden(!sidebarHidden); closeViewMenu(); });
$('#mi-panel').addEventListener('click', () => { setPanelHidden(!panelHidden); closeViewMenu(); });
$('#mi-all').addEventListener('click', () => { toggleFocus(); closeViewMenu(); });
$('#mi-complete').addEventListener('click', () => { setCompletion(!completionOn); closeViewMenu(); });
$('#mi-autosave').addEventListener('click', () => { setAutoSave(!autoSave); closeViewMenu(); });
$('#mi-wrap').addEventListener('click', () => { wordWrap = !wordWrap; applyView(); persist(); setStatus(wordWrap ? 'Word wrap on' : 'Word wrap off'); closeViewMenu(); });
$('#mi-bigger').addEventListener('click', () => { setFontSize(fontSize + 1); closeViewMenu(); });
$('#mi-smaller').addEventListener('click', () => { setFontSize(fontSize - 1); closeViewMenu(); });
$('#mi-find').addEventListener('click', () => { closeViewMenu(); showSearch(); });
// Capture phase, so clicking inside the editor or terminal (which swallow events) still closes it.
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#view-menu-wrap')) closeViewMenu();
}, true);
updateToggleButton();
$('#btn-open').addEventListener('click', openFolder);
$('#btn-save').addEventListener('click', saveActive);
$('#btn-run').addEventListener('click', runActive);
$('#btn-stop').addEventListener('click', () => api.stop());
$('#btn-clear').addEventListener('click', () => out.replaceChildren());
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5') { e.preventDefault(); runActive(); }
  if (e.key === 'Escape') { closeViewMenu(); closeCtx(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveActive(); }
  // Ctrl+B / Ctrl+J mean something to a shell, so leave them alone while typing in the terminal.
  const inTerminal = e.target.closest && e.target.closest('#term');
  if ((e.ctrlKey || e.metaKey) && !inTerminal) {
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); setSidebarHidden(!sidebarHidden); }
    if (k === 'j') { e.preventDefault(); setPanelHidden(!panelHidden); }
    if (e.shiftKey && k === 'f') { e.preventDefault(); showSearch(); }
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setFontSize(fontSize + 1); }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); setFontSize(fontSize - 1); }
    if (e.key === '0') { e.preventDefault(); setFontSize(14); }
  }
});
// Ctrl + mouse wheel over the editor changes the text size.
$('#editor').addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  setFontSize(fontSize + (e.deltaY < 0 ? 1 : -1));
}, { passive: false, capture: true });

// ---------- Colors page (Settings > Colors...) ----------
const CT = ColorTools;
let colorTarget = 'main';                 // which color the pickers are editing
let wheelHsv = { h: 258, s: 0.6, v: 1 };  // wheel position; kept apart so hue survives when it hits black or white
let wheelDrawnV = -1;
const WHEEL = 200, WHEEL_R = 100;

function buildPalette() {
  const grid = $('#pal-grid');
  grid.innerHTML = '';
  const add = (hex) => {
    const b = document.createElement('button');
    b.className = 'cell';
    b.dataset.hex = hex;
    b.title = hex;
    b.style.background = hex;
    b.addEventListener('click', () => setColor(hex, 'palette'));
    grid.appendChild(b);
  };
  const hues = [0, 25, 45, 65, 100, 145, 175, 200, 225, 258, 290, 325];
  for (const l of [0.78, 0.65, 0.52, 0.40]) for (const h of hues) add(CT.hslToHex(h, 0.8, l));
  const gap = document.createElement('div');
  gap.className = 'gap';
  grid.appendChild(gap);
  add(CT.DEFAULTS.main);
  add(CT.DEFAULTS.secondary);
  for (let i = 1; i <= 10; i++) { const v = 255 * (1 - i / 10); add(CT.rgbToHex(v, v, v)); }
}

function drawWheel() {
  const v = wheelHsv.v;
  if (v === wheelDrawnV) return;
  wheelDrawnV = v;
  const ctx = $('#wheel').getContext('2d');
  const img = ctx.createImageData(WHEEL, WHEEL);
  for (let y = 0; y < WHEEL; y++) {
    for (let x = 0; x < WHEEL; x++) {
      const dx = x + 0.5 - WHEEL_R, dy = y + 0.5 - WHEEL_R;
      const r = Math.hypot(dx, dy);
      const i = (y * WHEEL + x) * 4;
      if (r > WHEEL_R) { img.data[i + 3] = 0; continue; }
      const hue = (Math.atan2(-dy, dx) * 180) / Math.PI;
      const c = CT.hsvToRgb(hue, r / WHEEL_R, v);
      img.data[i] = c.r; img.data[i + 1] = c.g; img.data[i + 2] = c.b;
      img.data[i + 3] = r > WHEEL_R - 1 ? Math.round(255 * (WHEEL_R - r)) : 255; // soft edge
    }
  }
  ctx.putImageData(img, 0, 0);
}

function placeWheelDot() {
  const a = (wheelHsv.h * Math.PI) / 180, r = wheelHsv.s * WHEEL_R;
  const dot = $('#wheel-dot');
  dot.style.left = WHEEL_R + r * Math.cos(a) + 'px';
  dot.style.top = WHEEL_R - r * Math.sin(a) + 'px';
}

// Redraws every part of the page from `colors`. `source` is the control the change came from,
// so it isn't overwritten while the person is still typing or dragging in it.
function refreshColorsUI(source) {
  for (const t of ['main', 'secondary']) {
    $('#sw-' + t).style.background = colors[t];
    $('#hx-' + t).textContent = colors[t];
    $('#ct-' + t).classList.toggle('sel', colorTarget === t);
  }
  const hex = colors[colorTarget];
  for (const c of $('#pal-grid').querySelectorAll('.cell')) c.classList.toggle('sel', c.dataset.hex === hex);

  const rgb = CT.hexToRgb(hex);
  if (source !== 'hex') { $('#hex-in').value = hex; $('#hex-in').classList.remove('bad'); $('#hex-note').textContent = ''; }
  if (source !== 'rgb') { $('#rgb-r').value = rgb.r; $('#rgb-g').value = rgb.g; $('#rgb-b').value = rgb.b; }

  if (source !== 'wheel') {
    const hsv = CT.rgbToHsv(rgb.r, rgb.g, rgb.b);
    if (hsv.s > 0 && hsv.v > 0) wheelHsv.h = hsv.h; // grey/black have no hue: keep the old one
    wheelHsv.s = hsv.s; wheelHsv.v = hsv.v;
  }
  drawWheel();
  placeWheelDot();
  $('#wheel-val').value = Math.round(wheelHsv.v * 100);
  $('#wheel-prev').style.background = hex;

  $('#col-warn').textContent = CT.luminance(colors.secondary) < 0.15
    ? 'Heads up: the secondary color is used for highlighted text and the cursor, so very dark colors are hard to see.'
    : '';
}

function setColor(hex, source) {
  colors[colorTarget] = hex;
  applyColors();
  persist();
  refreshColorsUI(source);
}

function setFromWheel() {
  const c = CT.hsvToRgb(wheelHsv.h, wheelHsv.s, wheelHsv.v);
  setColor(CT.rgbToHex(c.r, c.g, c.b), 'wheel');
}

function showColors() {
  colorTarget = 'main';
  refreshColorsUI();
  $('#colors-modal').hidden = false;
}
function closeColors() { $('#colors-modal').hidden = true; if (editor) editor.focus(); }

(function initColorsPage() {
  buildPalette();

  for (const t of ['main', 'secondary']) {
    $('#ct-' + t).addEventListener('click', () => { colorTarget = t; refreshColorsUI(); });
  }
  for (const tab of document.querySelectorAll('.col-tab')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.col-tab')) t.classList.toggle('sel', t === tab);
      for (const p of ['pal', 'wheel', 'hex']) $('#pane-' + p).hidden = p !== tab.dataset.pane;
    });
  }

  // Color wheel: drag anywhere on the circle; the slider sets brightness.
  const wheel = $('#wheel');
  let dragging = false;
  const pick = (e) => {
    const rect = wheel.getBoundingClientRect();
    const dx = (e.clientX - rect.left) * (WHEEL / rect.width) - WHEEL_R;
    const dy = (e.clientY - rect.top) * (WHEEL / rect.height) - WHEEL_R;
    wheelHsv.s = Math.min(1, Math.hypot(dx, dy) / WHEEL_R);
    wheelHsv.h = (((Math.atan2(-dy, dx) * 180) / Math.PI) + 360) % 360;
    if (wheelHsv.v === 0) wheelHsv.v = 0.01; // at 0 brightness every spot is black, so nudge it
    setFromWheel();
  };
  wheel.addEventListener('pointerdown', (e) => { dragging = true; wheel.setPointerCapture(e.pointerId); pick(e); });
  wheel.addEventListener('pointermove', (e) => { if (dragging) pick(e); });
  const stop = () => { dragging = false; };
  wheel.addEventListener('pointerup', stop);
  wheel.addEventListener('pointercancel', stop);
  $('#wheel-val').addEventListener('input', (e) => { wheelHsv.v = Number(e.target.value) / 100; setFromWheel(); });

  // Hex code and RGB numbers
  $('#hex-in').addEventListener('input', (e) => {
    const n = CT.normHex(e.target.value);
    e.target.classList.toggle('bad', !n && e.target.value.trim() !== '');
    $('#hex-note').textContent = n || e.target.value.trim() === '' ? '' : 'Use 3 or 6 hex digits, like #8b5cf6.';
    if (n) setColor(n, 'hex');
  });
  $('#hex-in').addEventListener('blur', () => refreshColorsUI());
  const onRgb = () => {
    const v = ['#rgb-r', '#rgb-g', '#rgb-b'].map((id) => $(id).value);
    if (v.some((x) => x === '' || !/^\d+$/.test(x) || Number(x) > 255)) return;
    setColor(CT.rgbToHex(Number(v[0]), Number(v[1]), Number(v[2])), 'rgb');
  };
  for (const id of ['#rgb-r', '#rgb-g', '#rgb-b']) {
    $(id).addEventListener('input', onRgb);
    $(id).addEventListener('blur', () => refreshColorsUI());
  }

  $('#col-reset').addEventListener('click', () => {
    colors = { main: CT.DEFAULTS.main, secondary: CT.DEFAULTS.secondary };
    applyColors();
    persist();
    refreshColorsUI();
  });
  $('#col-close').addEventListener('click', closeColors);
  $('#colors-modal').addEventListener('click', (e) => { if (e.target.id === 'colors-modal') closeColors(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#colors-modal').hidden) closeColors(); });
  $('#mi-colors').addEventListener('click', () => { closeViewMenu(); showColors(); });
})();

// ---------- Desktop shortcut ----------
api.onNotice((msg) => setStatus(msg));
$('#mi-shortcut').addEventListener('click', async () => {
  closeViewMenu();
  const r = await api.makeShortcut();
  setStatus(r.message);
});
