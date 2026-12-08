// v2.0 part 4: emoji (picker and :shortcodes:), terminal command history that survives restarts, and the resource monitor.

// ---------- Emoji ----------
(function () {
  const list = String(window.BZ_EMOJI || '').split('\n').map((l) => { const p = l.trim().split(/\s+/); return { ch: p[0], name: p[1], words: p.slice(1).join(' ') }; }).filter((e) => e.ch && e.name);
  const box = $('#em-modal'), search = $('#em-search');
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };

  function insert(ch) {
    emojiRecent = [ch, ...emojiRecent.filter((x) => x !== ch)].slice(0, 24); persist();
    box.hidden = true;
    if (editor && active) { editor.executeEdits('emoji', [{ range: editor.getSelection(), text: ch, forceMoveMarkers: true }]); editor.focus(); setStatus('Inserted ' + ch); }
    else { navigator.clipboard.writeText(ch).then(() => setStatus(ch + ' copied. Open a file to insert emoji.')).catch(() => setStatus('Open a file first, then pick an emoji.')); }
  }
  function grid(host, items) {
    host.textContent = '';
    for (const e of items) { const b = el('button', 'em-b', e.ch); b.title = ':' + e.name + ':'; b.addEventListener('click', () => insert(e.ch)); host.appendChild(b); }
  }
  function draw() {
    const q = search.value.trim().toLowerCase().replace(/^:|:$/g, '');
    const items = q ? list.filter((e) => e.words.toLowerCase().includes(q)) : list;
    const rec = !q ? emojiRecent.map((c) => list.find((e) => e.ch === c)).filter(Boolean) : [];
    $('#em-recent-h').hidden = $('#em-recent').hidden = !rec.length;
    grid($('#em-recent'), rec); grid($('#em-grid'), items);
    $('#em-all-h').textContent = q ? (items.length ? 'Results' : 'Nothing found') : 'All emoji';
  }
  function open() { search.value = ''; box.hidden = false; draw(); search.focus(); }
  window.bzOpenEmoji = open;
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const b = $('#em-grid .em-b'); if (b) b.click(); } });
  box.addEventListener('mousedown', (e) => { if (e.target === box) box.hidden = true; });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !box.hidden) { box.hidden = true; if (editor) editor.focus(); }
    if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); open(); }
  });
  $('#sb-emoji').addEventListener('click', open);

  // inside the editor: Ctrl+Alt+E, the right-click menu, and :name: suggestions
  const wait = setInterval(() => {
    if (!window.monaco || !editor) return;
    clearInterval(wait);
    editor.updateOptions({ fontFamily: 'Consolas, "Courier New", "Segoe UI Emoji", "Noto Color Emoji", monospace' });
    editor.addAction({ id: 'bz.emoji', label: 'Insert emoji…', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyE], contextMenuGroupId: '9_cutcopypaste', contextMenuOrder: 9, run: open });
    monaco.languages.registerCompletionItemProvider('*', {
      triggerCharacters: [':'],
      provideCompletionItems(model, pos) {
        const before = model.getValueInRange({ startLineNumber: pos.lineNumber, startColumn: 1, endLineNumber: pos.lineNumber, endColumn: pos.column });
        const m = before.match(/(?:^|[\s("'\[{,=])(:[a-z0-9_+-]{2,})$/i); if (!m) return { suggestions: [] };
        const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: pos.column - m[1].length, endColumn: pos.column };
        const q = m[1].slice(1).toLowerCase();
        return { suggestions: list.filter((e) => e.words.toLowerCase().includes(q)).slice(0, 40).map((e, i) => ({ label: `${e.ch}  :${e.name}:`, kind: monaco.languages.CompletionItemKind.Text, insertText: e.ch, filterText: ':' + e.words, sortText: String(1000 + i), range, detail: 'Emoji' })) };
      },
    });
    // Code suggestions can be off, so open the list ourselves while a :shortcode is being typed
    editor.onDidType(() => {
      const pos = editor.getPosition(), model = editor.getModel(); if (!pos || !model) return;
      const before = model.getValueInRange({ startLineNumber: pos.lineNumber, startColumn: 1, endLineNumber: pos.lineNumber, endColumn: pos.column });
      if (/(?:^|[\s("'\[{,=]):[a-z0-9_+-]{2,}$/i.test(before)) editor.trigger('emoji', 'editor.action.triggerSuggest', {});
    });
  }, 400);
})();

// ---------- Terminal command history ----------
// Command Prompt and Git Bash lose their Up-arrow history when the terminal closes, so BZ Code keeps the last 200 commands
// and recalls them with Up and Down. (PowerShell keeps its own history, so it is left alone.)
window.bzTermHistory = function (t) {
  if (t !== terminals.main || !t.term) return;
  let buf = '', dirty = false, idx = termHistory.length, draft = '';
  const shellId = () => $('#term-shell').value;
  const ours = () => !t.override && !(typeof ubuntuMode !== 'undefined' && ubuntuMode === 'replace') && ['cmd', 'gitbash'].includes(shellId());
  // delete whatever is on the line (jump to its end, then backspace over it), then type the recalled command
  const recall = (text) => { if (t.id == null) return; const n = dirty ? 260 : buf.length + 2; api.termWrite(t.id, '\x1b[F' + '\x7f'.repeat(n) + text); buf = text; dirty = false; };
  t.term.onData((d) => {
    if (!ours()) return;
    if (d === '\r') { const c = buf.trim(); if (c && !dirty && termHistory[termHistory.length - 1] !== c) { termHistory.push(c); if (termHistory.length > 200) termHistory.shift(); persist(); } buf = ''; dirty = false; idx = termHistory.length; draft = ''; return; }
    if (d === '\x7f') { buf = buf.slice(0, -1); return; }
    if (d === '\x03' || d === '\x15' || d === '\x1b') { buf = ''; dirty = false; return; }
    if (d.charCodeAt(0) >= 32 && !d.includes('\x1b') && !d.includes('\r') && !d.includes('\n')) { buf += d; return; }
    if (d === '\t' || d.startsWith('\x1b')) dirty = true;   // the shell changed the line in a way we cannot see
  });
  t.histKey = (e) => {
    if (e.type !== 'keydown' || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || !ours()) return true;
    if (e.key === 'ArrowUp') { if (idx > 0) { if (idx === termHistory.length) draft = buf; idx--; recall(termHistory[idx]); } return false; }
    if (e.key === 'ArrowDown') { if (idx < termHistory.length) { idx++; recall(idx === termHistory.length ? draft : termHistory[idx]); } return false; }
    return true;
  };
};

// ---------- Terminal copy and paste ----------
// Paste: Ctrl+V, Ctrl+Shift+V, Shift+Insert, or a right-click with nothing selected.
// Copy: Ctrl+Shift+C, or Ctrl+C / right-click while text is selected. Ctrl+C with nothing selected still stops the program.
window.bzTermClipboard = function (t) {
  if (!t.term) return;
  const paste = async () => { try { const s = await api.clipRead(); if (s) t.term.paste(s); } catch { /* nothing to paste */ } };
  const copy = () => { const s = t.term.getSelection(); if (!s) return false; api.clipWrite(s); t.term.clearSelection(); return true; };
  t.term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === 'v') { e.preventDefault(); paste(); return false; }
      if (e.shiftKey && !e.ctrlKey && e.key === 'Insert') { e.preventDefault(); paste(); return false; }
      if (e.ctrlKey && e.shiftKey && k === 'c') { e.preventDefault(); copy(); return false; }
      if (e.ctrlKey && !e.shiftKey && k === 'c' && t.term.hasSelection()) { e.preventDefault(); copy(); return false; }
    }
    return t.histKey ? t.histKey(e) : true;
  });
  if (t.term.element) t.term.element.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!copy()) paste(); });
};

// ---------- Resource monitor ----------
(function () {
  const pop = $('#mon-pop'), hist = { cpu: [], ram: [] }, N = 20;
  let last = null;
  window.bzMonPush = (r) => { last = r; hist.cpu.push(r.cpu); hist.ram.push(r.totalGB ? (r.ramGB / r.totalGB) * 100 : 0); if (hist.cpu.length > N) { hist.cpu.shift(); hist.ram.shift(); } if (!pop.hidden) paint(); };
  function line(c, data, color) {
    const g = c.getContext('2d'), w = c.width, h = c.height; g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.moveTo(0, h - 0.5); g.lineTo(w, h - 0.5); g.stroke();
    if (data.length < 2) return;
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    data.forEach((v, i) => { const x = (i / (N - 1)) * w, y = h - 2 - (Math.min(100, v) / 100) * (h - 4); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
  function paint() {
    if (!last) return;
    const css = getComputedStyle(document.documentElement), col = css.getPropertyValue('--purple-hi').trim() || '#b388ff';
    $('#mon-cpu').textContent = last.cpu + '%'; $('#mon-ram').textContent = `${last.ramGB.toFixed(1)} of ${(last.totalGB || 0).toFixed(0)} GB`;
    $('#mon-disk').textContent = last.disk == null ? 'unknown' : last.disk + '% full'; $('#mon-disk-b').style.width = (last.disk || 0) + '%';
    $('#mon-app').textContent = `BZ Code: about ${last.appCpu}% CPU and ${last.appMB >= 1024 ? (last.appMB / 1024).toFixed(1) + ' GB' : last.appMB + ' MB'} of memory`;
    line($('#mon-cpu-c'), hist.cpu, col); line($('#mon-ram-c'), hist.ram, col);
  }
  const toggle = () => { pop.hidden = !pop.hidden; if (!pop.hidden) paint(); };
  for (const id of ['#sb-cpu', '#sb-ram', '#sb-disk']) { const e = $(id); e.style.cursor = 'pointer'; e.title = 'Open the resource monitor'; e.addEventListener('click', toggle); }
  $('#mon-x').addEventListener('click', () => { pop.hidden = true; });
  document.addEventListener('mousedown', (e) => { if (!pop.hidden && !e.target.closest('#mon-pop') && !e.target.closest('#statusbar')) pop.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.hidden = true; });
})();
