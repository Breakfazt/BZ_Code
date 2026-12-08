const $ = (s) => document.querySelector(s);

// Start reading the saved session right away, while the editor (the slowest part) is still loading.
const sessionPromise = api.loadSession().catch(() => null);

let monaco = null;
let editor = null;
let rootDir = null;
let active = null;               // path of the active file
const openFiles = new Map();     // path -> { model, savedVer, dirty }
const sep = navigator.platform.startsWith('Win') ? '\\' : '/';
const baseName = (p) => p.split(/[\\/]/).pop();

// ---------- Colors (see colors.js; the Colors page is further down) ----------
let setupVersion = 0;            // which setup page the person has already been through
let theme = 'original';          // 'original' | 'cyberpunk' | 'retro' (see themes.js)
let retroMode = 'dark';          // Retro comes in 'dark' and 'light'
const themeColors = {};          // the Colors choice each theme remembers (Retro has none)
let colors = { main: ColorTools.DEFAULTS.main, secondary: ColorTools.DEFAULTS.secondary };
let palette = BZThemes.palette(theme, retroMode, colors);

// Editor view settings (remembered between launches)
let fontSize = 14;
let wordWrap = false;
let autoSave = false;

function monacoThemeData() {
  const mp = palette.monaco;
  return {
    base: mp.base || 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: mp.comment, fontStyle: 'italic' },
      { token: 'keyword', foreground: mp.keyword },
      { token: 'string', foreground: mp.string || '9ee6b8' },
      { token: 'number', foreground: mp.number || 'ffd0a0' },
      { token: 'type', foreground: mp.type || '8fd3ff' },
    ],
    colors: mp.colors,
  };
}

// Recomputes the palette from the two chosen colors and pushes it to the page, the editor and the terminal.
function applyColors() {
  palette = BZThemes.palette(theme, retroMode, colors);
  const st = document.documentElement.style;
  for (const [k, v] of Object.entries(palette.css)) st.setProperty(k, v);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.retro = retroMode;
  if (monaco) {
    monaco.editor.defineTheme('purple-night', monacoThemeData());
    monaco.editor.setTheme('purple-night');
  }
  for (const t of termList()) if (t.term) t.term.options.theme = { ...palette.term };
  if (window.bzThemeUI) window.bzThemeUI();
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
    glyphMargin: true, // the strip left of the line numbers, where breakpoints go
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
  editor.addCommand(monaco.KeyCode.F6, () => debugActive());
  editor.addCommand(monaco.KeyCode.F8, () => debugCmd('continue'));
  editor.addCommand(monaco.KeyCode.F9, () => { const pos = editor.getPosition(); if (active && pos) toggleBp(active, pos.lineNumber); });
  editor.addCommand(monaco.KeyCode.F10, () => debugCmd('next'));
  editor.addCommand(monaco.KeyCode.F11, () => debugCmd('stepIn'));
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F11, () => debugCmd('stepOut'));
  editor.onMouseDown((e) => {
    if (active && e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) toggleBp(active, e.target.position.lineNumber);
  });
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
  registerAiProviders();
  restoreSession().then(() => { if (window.bzSetupMaybe) window.bzSetupMaybe(); else if (!tutorialSeen) showTutorialAsk(); });
  // Grammars and file types first (fast), then the slow "is it installed" checks in the background.
  refreshLanguages(true).then(() => { languagesReady = refreshLanguages(); });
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

let ghCopy = false;      // Settings: also keep GitHub projects in a folder on this computer
let ghSentDirs = {};     // folder path -> 'owner/repo' for folders that were sent to GitHub from this IDE
let ghLocalDirs = {};    // 'owner/repo' -> the folder chosen for its copy
let recentFolders = [];  // the last 3 opened: [{ dir, name, gh }]
let ghProj = null; // the GitHub project that is open ({ owner, repo, branch }), or null for a normal folder
async function setRoot(dir, name) {
  rootDir = dir;
  selectedDir = dir;
  dirViews.clear();
  expanded.clear();
  $('#folder-name').textContent = name || baseName(dir);
  await renderDir(dir, $('#tree'), 0);
  const same = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
  recentFolders = [{ dir, name: name || baseName(dir), gh: ghProj ? { owner: ghProj.owner, repo: ghProj.repo, branch: ghProj.branch, linked: !!ghProj.linked } : null },
    ...recentFolders.filter((x) => !same(x.dir, dir))].slice(0, 3);
  persist();
  reindex();
}
// Lets go of the open GitHub project (its latest changes are sent first). False means it could not, so stay where you are.
async function leaveGhProject() {
  if (!ghProj) return true;
  const left = await api.ghProjectClear(false);
  if (left && left.error) { alert(left.error + ' Try again in a moment.'); return false; }
  ghProj = null;
  return true;
}
async function openFolder() {
  const dir = await api.openFolder();
  if (!dir) return;
  if (!(await leaveGhProject())) return;
  // A folder that was saved from a GitHub project: always ask whether changes should go back to GitHub too.
  const same = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
  const key = Object.keys(ghLocalDirs).find((k) => same(ghLocalDirs[k], dir)) ||
    (Object.keys(ghSentDirs).find((p) => same(p, dir)) ? ghSentDirs[Object.keys(ghSentDirs).find((p) => same(p, dir))] : undefined);
  if (key && acctSignedIn && confirm(`"${baseName(dir)}" is connected to the GitHub project ${key}.\n\nAlso save your changes to GitHub when you save here?\n\nOK = save to GitHub too. Cancel = only on this computer.`)) {
    const [owner, repo] = key.split('/');
    const r = await api.ghProjectLink(dir, owner, repo);
    if (r.ok) {
      ghProj = { ...r.value, linked: true };
      await setRoot(dir, `${baseName(dir)} (also on GitHub)`);
      setStatus(`Changes you save here also go to ${key} on GitHub.`);
      return;
    }
    alert(`Could not link to GitHub: ${r.error}\n\nThe folder will open on this computer only.`);
  }
  await setRoot(dir);
}

// ---------- Session (reopen where you left off) ----------
let restoring = false;
let tutorialSeen = false;
let persistTimer = null;

// Everything remembered between launches.
function sessionData() {
  const tc = { ...themeColors, [theme]: colors };
  return {
    rootDir, active, files: [...openFiles.keys()], sidebarHidden, panelHidden, completion: completionOn,
    tutorialSeen, colors: tc.original || colors, cyberColors: tc.cyberpunk, theme, retroMode, setupVersion, fontSize, wordWrap, autoSave, ghProject: ghProj, ghCopy, ghLocalDirs, ghSentDirs, recentFolders, ubuntuMode, aiCompletion, aiRecs, aiChatPanel, aiPopSeen, aiChatSrc, aiChats, sidebarW, chatW, defaultShell, sshServers, termHistory, emojiRecent, profiles, aiLocalWarnClosed,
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
    const s = await sessionPromise;
    if (!s || typeof s !== 'object') return;
    if (typeof s.tutorialSeen === 'boolean') tutorialSeen = s.tutorialSeen;
    if (s.colors && typeof s.colors === 'object') {
      const m = ColorTools.normHex(s.colors.main), c2 = ColorTools.normHex(s.colors.secondary);
      if (m) colors.main = m;
      if (c2) colors.secondary = c2;
    }
    themeColors.original = colors;
    if (s.cyberColors && typeof s.cyberColors === 'object') {
      const m = ColorTools.normHex(s.cyberColors.main), c2 = ColorTools.normHex(s.cyberColors.secondary);
      themeColors.cyberpunk = { main: m || BZThemes.defaults('cyberpunk').main, secondary: c2 || BZThemes.defaults('cyberpunk').secondary };
    }
    if (['original', 'cyberpunk', 'retro'].includes(s.theme)) theme = s.theme;
    if (['dark', 'light'].includes(s.retroMode)) retroMode = s.retroMode;
    if (Number.isFinite(s.setupVersion)) setupVersion = s.setupVersion;
    colors = themeColors[theme] || { ...BZThemes.defaults(theme) };
    themeColors[theme] = colors;
    applyColors();
    if (typeof s.sidebarHidden === 'boolean') setSidebarHidden(s.sidebarHidden);
    if (typeof s.panelHidden === 'boolean') setPanelHidden(s.panelHidden);
    if (typeof s.completion === 'boolean') setCompletion(s.completion);
    if (Number.isFinite(s.fontSize)) fontSize = Math.max(8, Math.min(40, Math.round(s.fontSize)));
    if (typeof s.wordWrap === 'boolean') wordWrap = s.wordWrap;
    if (typeof s.autoSave === 'boolean') autoSave = s.autoSave;
    if (typeof s.ghCopy === 'boolean') ghCopy = s.ghCopy;
    aiChats = Array.isArray(s.aiChats) ? s.aiChats.filter((c) => c && typeof c.id === 'string' && Array.isArray(c.msgs)).slice(0, 10).map((c) => ({ id: c.id, title: String(c.title || 'Chat').slice(0, 60), updated: Number(c.updated) || 0, msgs: c.msgs.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-40) })) : [];
    if (typeof s.aiLocalWarnClosed === 'boolean') aiLocalWarnClosed = s.aiLocalWarnClosed;
    if (Array.isArray(s.profiles)) profiles = s.profiles.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.data && typeof p.data === 'object').slice(0, 10);
    if (Array.isArray(s.termHistory)) termHistory = s.termHistory.filter((x) => typeof x === 'string' && x.length < 500).slice(-200);
    if (Array.isArray(s.emojiRecent)) emojiRecent = s.emojiRecent.filter((x) => typeof x === 'string').slice(0, 24);
    if (typeof s.defaultShell === 'string') defaultShell = s.defaultShell.slice(0, 20);
    if (Array.isArray(s.sshServers)) sshServers = s.sshServers.filter((x) => x && typeof x.name === 'string' && typeof x.host === 'string').slice(0, 20).map((x) => ({ name: x.name.slice(0, 40), host: x.host.slice(0, 120), port: parseInt(x.port, 10) || 22 }));
    if (Number.isFinite(s.sidebarW)) sidebarW = Math.max(140, Math.min(600, Math.round(s.sidebarW)));
    if (Number.isFinite(s.chatW)) chatW = Math.max(240, Math.min(700, Math.round(s.chatW)));
    if (window.bzApplyWidths) window.bzApplyWidths();
    aiChatPanel = !!s.aiChatPanel; aiPopSeen = !!s.aiPopSeen; aiChatSrc = typeof s.aiChatSrc === 'string' ? s.aiChatSrc : ''; if (window.bzAiSync) window.bzAiSync();
    aiCompletion = !!s.aiCompletion; aiRecs = !!s.aiRecs; // switched off again at start if the AI is not installed
    if (['off', 'replace', 'add'].includes(s.ubuntuMode)) { ubuntuMode = s.ubuntuMode; applyUbuntuMode(); }
    if (Array.isArray(s.recentFolders)) recentFolders = s.recentFolders.filter((x) => x && typeof x.dir === 'string' && typeof x.name === 'string').slice(0, 3).map((x) => ({ dir: x.dir, name: x.name, gh: x.gh && typeof x.gh.owner === 'string' && typeof x.gh.repo === 'string' && typeof x.gh.branch === 'string' ? { owner: x.gh.owner, repo: x.gh.repo, branch: x.gh.branch, linked: x.gh.linked === true } : null }));
    if (s.ghSentDirs && typeof s.ghSentDirs === 'object') for (const [k, v] of Object.entries(s.ghSentDirs)) if (typeof v === 'string') ghSentDirs[k] = v;
    if (s.ghLocalDirs && typeof s.ghLocalDirs === 'object') for (const [k, v] of Object.entries(s.ghLocalDirs)) if (typeof v === 'string') ghLocalDirs[k] = v;
    applyView();

    if (typeof s.rootDir === 'string') {
      try {
        let projName = null;
        if (s.ghProject) { // a GitHub project: only reopen it if saving back to GitHub is set up again
          if (!(await api.ghProjectRestore(s.rootDir, s.ghProject, ghCopy ? ghLocalDirs[`${s.ghProject.owner}/${s.ghProject.repo}`] : null))) throw new Error('project gone');
          ghProj = s.ghProject;
          projName = ghProj.linked ? `${baseName(s.rootDir)} (also on GitHub)` : `${ghProj.owner}/${ghProj.repo}`;
        }
        await api.readdir(s.rootDir); // throws if the folder no longer exists
        rootDir = s.rootDir;
        selectedDir = rootDir;
        dirViews.clear();
        $('#folder-name').textContent = projName || baseName(rootDir);
        await renderDir(rootDir, $('#tree'), 0);
        reindex();
        if (ghProj && ghCopy && !ghProj.linked) ghSetupCopy().catch(() => {});
      } catch { ghProj = null; /* folder is gone: start empty */ }
    }

    const files = Array.isArray(s.files) ? s.files.filter((f) => typeof f === 'string') : [];
    // Read every file at once, then open them in order (files that were deleted are skipped).
    const texts = await Promise.all(files.map((f) => api.readFile(f).catch(() => null)));
    for (let i = 0; i < files.length; i++) if (texts[i] !== null) await openFile(files[i], texts[i]);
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

async function openFile(p, preloaded) {
  if (!monaco) return;
  if (openFiles.has(p)) return activate(p);
  let text = preloaded;
  if (typeof text !== 'string') {
    try { text = await api.readFile(p); }
    catch (e) { return setStatus('Could not open ' + baseName(p) + ': ' + e.message); }
  }
  const model = monaco.editor.createModel(text, undefined, monaco.Uri.file(p));
  applyLanguage(model, p);
  openFiles.set(p, makeEntry(model, p));
  setBpLines(p, bpBackup.get(p) || []);
  activate(p);
}

// One open file: its editor model, whether it has unsaved changes, and the auto-save timer.
function makeEntry(model, p) {
  const entry = { model, savedVer: model.getAlternativeVersionId(), dirty: false, timer: null, bp: [] };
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
  bpBackup.set(p, bpLines(p));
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
// Re-reads the open files from disk, so a change made outside the app shows up. Files with unsaved edits ask first.
async function syncOpenFiles() {
  let updated = 0;
  for (const [p, f] of [...openFiles]) {
    let text;
    try { text = await api.readFile(p); } catch { continue; } // deleted or too big: leave the tab alone
    if (text === f.model.getValue()) { if (f.dirty) { f.savedVer = f.model.getAlternativeVersionId(); f.dirty = false; renderTabs(); } continue; }
    if (f.dirty && !confirm(`"${baseName(p)}" was changed outside BZ Code, and you have unsaved edits in it.\n\nOK = load the version from disk (your edits are lost). Cancel = keep your edits.`)) continue;
    f.model.setValue(text);
    clearTimeout(f.timer);
    f.savedVer = f.model.getAlternativeVersionId();
    f.dirty = false;
    updated++;
  }
  if (updated) renderTabs();
  return updated;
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
$('#btn-refresh').addEventListener('click', async () => {
  await refreshTree();
  if (!rootDir) return;
  const n = await syncOpenFiles();
  setStatus(n ? `File list refreshed. ${n} open file${n === 1 ? '' : 's'} updated from disk.` : 'File list refreshed');
});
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
  $('#btn-debug').disabled = v;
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
  debugEnded();
  appendOut(`\n[process exited with code ${code}]\n`, 'info');
  if (/No module named '(?:_tkinter|tkinter|Tkinter)'/.test(runOutput)) {
    appendOut('\nTip: this Python has no tkinter, which graphics windows (turtle, graphics.py) need.\nOpen ⚙ Settings → Languages… → Install toolchains…, tick Python and install. BZ Code then uses a full Python that includes tkinter.\n', 'info');
  }
  setRunning(false);
  markErrors(runOutput, runFile, code).catch(() => {});
});

// ---------- Debugger ----------
// Breakpoints are Monaco decorations, so they move with the line when you type above them.
const bpBackup = new Map(); // path -> lines, for files that are closed
let debugging = false;
let dbgState = null;        // { frames, variables, sel } while stopped
let dbgLineIds = { path: null, ids: [] };

function bpLines(p) {
  const f = openFiles.get(p);
  if (!f) return bpBackup.get(p) || [];
  const lines = new Set();
  for (const id of f.bp || []) { const r = f.model.getDecorationRange(id); if (r) lines.add(r.startLineNumber); }
  return [...lines].sort((a, b) => a - b);
}
function setBpLines(p, lines) {
  const f = openFiles.get(p);
  if (!f) { bpBackup.set(p, lines); return; }
  const max = f.model.getLineCount();
  f.bp = f.model.deltaDecorations(f.bp || [], lines.filter((n) => n >= 1 && n <= max).map((n) => ({
    range: new monaco.Range(n, 1, n, 1),
    options: { glyphMarginClassName: 'bp-dot', glyphMarginHoverMessage: { value: 'Breakpoint. Click to remove.' }, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
  })));
}
function toggleBp(p, line) {
  const lines = bpLines(p);
  const i = lines.indexOf(line);
  if (i >= 0) lines.splice(i, 1); else lines.push(line);
  setBpLines(p, lines);
  if (debugging) api.debugBreakpoints(p, bpLines(p));
}
function allBreakpoints() {
  const all = {};
  for (const p of new Set([...openFiles.keys(), ...bpBackup.keys()])) {
    const l = bpLines(p);
    if (l.length) all[p] = l;
  }
  return all;
}

function clearDebugLine() {
  const f = dbgLineIds.path && openFiles.get(dbgLineIds.path);
  if (f && !f.model.isDisposed()) f.model.deltaDecorations(dbgLineIds.ids, []);
  dbgLineIds = { path: null, ids: [] };
}
async function showDebugLine(p, line) {
  clearDebugLine();
  if (!openFiles.has(p)) await openFile(p); else if (active !== p) activate(p);
  const f = openFiles.get(p);
  if (!f) return;
  const ids = f.model.deltaDecorations([], [
    { range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: 'dbg-line', glyphMarginClassName: 'dbg-arrow' } },
  ]);
  dbgLineIds = { path: p, ids };
  editor.revealLineInCenterIfOutsideViewport(line);
}

function setDebugButtons(paused) {
  for (const id of ['dbg-continue', 'dbg-next', 'dbg-in', 'dbg-out']) $('#' + id).disabled = !paused;
}
function debugCmd(name) {
  if (!debugging || !dbgState) return;
  api.debugCmd(name);
}

function renderDebugVars(i) {
  const box = $('#dbg-vars');
  box.replaceChildren();
  const vars = (dbgState && dbgState.variables[i]) || [];
  if (!vars.length) { const d = document.createElement('div'); d.className = 'dbg-none'; d.textContent = 'No variables here yet.'; box.appendChild(d); return; }
  for (const v of vars) {
    const row = document.createElement('div');
    row.className = 'dbg-row';
    row.title = v.value;
    for (const [cls, text] of [['n', v.name], ['v', v.value], ['t', v.type]]) {
      const s = document.createElement('span'); s.className = cls; s.textContent = text; row.appendChild(s);
    }
    box.appendChild(row);
  }
}
function renderDebugStack() {
  const box = $('#dbg-stack');
  box.replaceChildren();
  dbgState.frames.forEach((fr, i) => {
    const row = document.createElement('div');
    row.className = 'dbg-row dbg-frame' + (i === dbgState.sel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'n'; n.textContent = fr.name;
    const v = document.createElement('span'); v.className = 'v'; v.textContent = `${baseName(fr.file)}:${fr.line}`; v.title = fr.file;
    row.append(n, v);
    row.addEventListener('click', () => { dbgState.sel = i; renderDebugStack(); renderDebugVars(i); showDebugLine(fr.file, fr.line); });
    box.appendChild(row);
  });
}

async function onDebugStopped(ev) {
  dbgState = { frames: ev.frames || [], variables: ev.variables || {}, sel: 0 };
  $('#dbg-empty').hidden = true;
  $('#dbg-cols').hidden = false;
  renderDebugStack();
  renderDebugVars(0);
  setDebugButtons(true);
  showPanel('debug');
  const top = dbgState.frames[0];
  if (top) {
    setStatus(`Paused at ${baseName(top.file)}, line ${top.line}`);
    await showDebugLine(top.file, top.line);
  }
}
function debugEnded() {
  if (!debugging && !dbgState) return;
  debugging = false;
  dbgState = null;
  clearDebugLine();
  $('#dbg-cols').hidden = true;
  $('#dbg-empty').hidden = false;
}
api.onDebugEvent((ev) => {
  if (ev.event === 'stopped') onDebugStopped(ev);
  else if (ev.event === 'running') { dbgState = null; clearDebugLine(); setDebugButtons(false); setStatus('Running…'); }
  else if (ev.event === 'ended') debugEnded();
});

async function debugActive() {
  if (!active || running) return;
  let lang = langForPath(active);
  if (!lang || !lang.debug) return setStatus(`Debugging is not available for ${lang ? lang.name : 'this kind of'} files yet.`);
  if (lang.installed === undefined && languagesReady) { await languagesReady; lang = langForPath(active) || lang; } // the background check may still be running
  if (!lang.installed) return showLanguages(`${lang.name} is not installed yet. Install it here and the debugger turns on with it.`);
  showPanel('output');
  await saveAll();
  out.replaceChildren();
  runOutput = '';
  runFile = active;
  clearRunErrors();
  const bps = allBreakpoints();
  const res = await api.debugStart(active, rootDir || active.slice(0, Math.max(active.lastIndexOf('/'), active.lastIndexOf('\\'))), bps);
  if (res.error) return appendOut(res.error + '\n', 'err');
  debugging = true;
  setRunning(true);
  setDebugButtons(false);
  if (!Object.keys(bps).length) setStatus('No breakpoints are set, so it will just run. Click left of a line number to add one.');
}
$('#btn-debug').addEventListener('click', debugActive);
$('#dbg-continue').addEventListener('click', () => debugCmd('continue'));
$('#dbg-next').addEventListener('click', () => debugCmd('next'));
$('#dbg-in').addEventListener('click', () => debugCmd('stepIn'));
$('#dbg-out').addEventListener('click', () => debugCmd('stepOut'));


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

let languagesReady = null; // resolves once every language has been checked for being installed
async function refreshLanguages(quick) {
  languages = quick ? await api.listLanguagesFast() : await api.listLanguages();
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
    meta.textContent = t.installed ? (t.removable ? '✓ ready' : '✓ ready (already on your computer)') : (t.covers === t.name ? t.size : `${t.covers} · ${t.size}`);
    text.append(name, meta);
    row.append(box, text);
    if (t.removable) {
      // Only for toolchains BZ Code downloaded itself. Anything installed elsewhere is never touched.
      const rm = document.createElement('button');
      rm.className = 'tool-remove';
      rm.type = 'button';
      rm.textContent = 'Remove';
      rm.title = `Delete the ${t.name} that BZ Code downloaded, to free up space`;
      rm.addEventListener('click', async (e) => {
        e.preventDefault(); e.stopPropagation();
        const info = await api.toolchainInfo(t.id);
        if (info.error) { $('#tool-note').textContent = info.error; return; }
        const mbs = Math.max(1, Math.round(info.bytes / 1048576));
        let msg = `Remove ${t.name}? This frees about ${mbs} MB. You can download it again any time.`;
        if (info.dependents.length) msg += `\n\n${info.dependents.join(', ')} will stop working until ${t.name} is installed again.`;
        if (!confirm(msg)) return;
        rm.disabled = true;
        $('#tool-note').textContent = `Removing ${t.name}…`;
        const res = await api.removeToolchain(t.id);
        if (res.error) { rm.disabled = false; $('#tool-note').textContent = res.error; return; }
        await refreshLanguages();
        await openToolPicker();
        $('#tool-note').textContent = `${t.name} was removed. About ${mbs} MB freed.`;
      });
      row.appendChild(rm);
    }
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

// ---------- Bottom panel: Output / Terminal (and the optional Ubuntu terminal) ----------
// Each terminal is one object: its xterm, its shell process and the parts of the page it lives in.
// 'main' is the Terminal tab. 'ubuntu' is the extra Ubuntu tab (only used when it was added under Settings).
let aiCompletion = false; // AI code completion setting
let aiRecs = false;       // AI code recommendations setting
let aiChatPanel = false;  // the chat panel on the main page (starts closed)
let aiPopSeen = false;    // the one-time pop-up that points at the AI button
let profiles = [];           // saved workspace profiles (at most 10)
let aiLocalWarnClosed = false;   // the local-AI warning, once closed, stays closed
let termHistory = [];        // commands typed in the terminal (last 200), for the Up arrow after a restart
let emojiRecent = [];        // emoji picked lately
let defaultShell = '';       // the terminal chosen as the default on the Terminals page
let sshServers = [];         // saved servers: { name, host, port }
let sidebarW = 240, chatW = 340; // widths dragged by hand
let aiChats = [];         // saved chats (at most 10), each { id, title, updated, msgs }
let aiChatSrc = '';       // which AI the chat talks to
let ubuntuMode = 'off'; // 'off', 'replace' (the Terminal tab runs Ubuntu) or 'add' (Ubuntu gets its own tab)
const terminals = {
  main: { key: 'main', name: 'terminal', view: '#view-terminal', host: '#term', tools: '#terminal-tools', term: null, fit: null, id: null, started: false,
          shell: () => (ubuntuMode === 'replace' ? 'ubuntu' : $('#term-shell').value) },
  ubuntu: { key: 'ubuntu', name: 'ubuntu', view: '#view-ubuntu', host: '#term-ubuntu', tools: '#ubuntu-tools', term: null, fit: null, id: null, started: false,
            shell: () => 'ubuntu' },
};
const termList = () => Object.values(terminals);

function showPanel(view) {
  setPanelHidden(false); // running code or clicking a tab should never leave you staring at nothing
  document.querySelectorAll('.ptab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#view-output').hidden = view !== 'output';
  $('#view-debug').hidden = view !== 'debug';
  $('#debug-tools').hidden = view !== 'debug';
  $('#output-tools').hidden = view !== 'output';
  for (const t of termList()) {
    $(t.view).hidden = view !== t.name;
    $(t.tools).hidden = view !== t.name;
    if (view === t.name) openTerm(t);
  }
}
document.querySelectorAll('.ptab').forEach((b) => b.addEventListener('click', () => showPanel(b.dataset.view)));

function fitTerm(t) {
  if (!t.term || $(t.view).hidden) return;
  try { t.fit.fit(); } catch { return; }
  if (t.id != null) api.termResize(t.id, t.term.cols, t.term.rows);
}
function fitTerminal() { termList().forEach(fitTerm); }

async function startShell(t) {
  t.started = true;
  const r = await api.termCreate({
    key: t.key, cols: t.term.cols, rows: t.term.rows, cwd: rootDir || null, shell: t.override ? 'ssh' : t.shell(), host: t.override && t.override.host, port: t.override && t.override.port,
  });
  if (r.error) {
    t.term.write('\x1b[31m' + r.error + '\x1b[0m\r\n');
    t.started = false;
    return;
  }
  t.id = r.id;
  fitTerm(t);
}

async function openTerm(t) {
  if (!t.term) {
    // The UMD builds expose either the class itself or an object holding it.
    const Term = window.Terminal && (window.Terminal.Terminal || window.Terminal);
    const Fit = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
    if (typeof Term !== 'function' || typeof Fit !== 'function') {
      $(t.host).textContent = 'Terminal files are missing. Run "npm install" in the project folder, then restart.';
      return;
    }
    if (t === terminals.main && !$('#term-shell').options.length) {
      const shells = await api.termShells();
      for (const s of shells) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        $('#term-shell').appendChild(opt);
      }
      if (defaultShell && shells.some((s) => s.id === defaultShell)) $('#term-shell').value = defaultShell;
    }
    t.term = new Term({
      fontFamily: 'Consolas, "Courier New", "Segoe UI Emoji", "Noto Color Emoji", monospace',
      fontSize,
      cursorBlink: true,
      theme: { ...palette.term },
    });
    t.fit = new Fit();
    t.term.loadAddon(t.fit);
    t.term.open($(t.host));
    t.term.onData((d) => { if (t.id != null) api.termWrite(t.id, d); });
    if (window.bzTermHistory) window.bzTermHistory(t);
    if (window.bzTermClipboard) window.bzTermClipboard(t);
    let raf = 0;
    new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => fitTerm(t)); })
      .observe($(t.view));
  }
  fitTerm(t);
  if (!t.started) await startShell(t);
  t.term.focus();
}

// Output arrives before the create call returns, so accept data while the id is still unknown.
api.onTermData(({ id, key, data }) => {
  const t = terminals[key];
  if (t && t.term && (t.id === null || id === t.id)) t.term.write(data);
});
api.onTermExit(({ id, key, code }) => {
  const t = terminals[key];
  if (!t || !t.term || id !== t.id) return;
  t.term.write(`\r\n\x1b[90m[shell exited with code ${code}. Press Restart for a new one.]\x1b[0m\r\n`);
  t.id = null;
  t.started = false;
});

async function restartTerm(t) {
  if (!t.term) return;
  if (t.id != null) { const old = t.id; t.id = null; await api.termKill(old); }
  t.term.reset();
  await startShell(t);
  t.term.focus();
}
// Ends a terminal's shell and blanks it. If it is on screen it starts fresh straight away.
async function stopTerm(t) {
  if (t.id != null) { const old = t.id; t.id = null; await api.termKill(old); }
  t.started = false;
  if (t.term) t.term.reset();
  if (!$(t.view).hidden) openTerm(t);
}
$('#term-restart').addEventListener('click', () => restartTerm(terminals.main));
$('#ubuntu-restart').addEventListener('click', () => restartTerm(terminals.ubuntu));
$('#term-shell').addEventListener('change', () => { terminals.main.override = null; restartTerm(terminals.main); });

// Applies the Ubuntu setting to the page: the Terminal tab becomes Ubuntu, or a separate Ubuntu tab appears, or neither.
let appliedUbuntuMode = 'off';
function applyUbuntuMode() {
  const replace = ubuntuMode === 'replace', add = ubuntuMode === 'add';
  document.querySelector('.ptab[data-view="terminal"]').textContent = replace ? 'UBUNTU' : 'TERMINAL';
  $('#term-shell').hidden = replace;
  $('#ptab-ubuntu').hidden = !add;
  if (appliedUbuntuMode !== ubuntuMode) {
    if ((appliedUbuntuMode === 'replace') !== replace) stopTerm(terminals.main); // it has to start the other kind of shell
    if (!add) stopTerm(terminals.ubuntu);
  }
  appliedUbuntuMode = ubuntuMode;
}
