const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const os = require('os');
const { spawn, exec } = require('child_process');
const { validLang, pick, fill, loadLanguages } = require('./langs');
const { TOOLCHAINS, withToolPath, installAll } = require('./toolchains');
const { extractSymbols, extractClasses } = require('./renderer/symbols.js');

// Lets Windows group the window and pin it to the taskbar under our own identity.
app.setAppUserModelId('com.breakfazt.code');

const isWin = process.platform === 'win32';
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const HIDDEN = new Set(['node_modules', '.git', '__pycache__', '.venv']);

let win = null;
let child = null;
let languages = [];

const bundledLangDir = path.join(__dirname, 'languages');
const userLangDir = () => path.join(app.getPath('userData'), 'languages');
const reloadLanguages = async () => { languages = await loadLanguages([bundledLangDir, userLangDir()]); };

function createWindow() {
  win = new BrowserWindow({
    width: 1300,
    height: 820,
    title: 'Breakfazt Code',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#1a1326',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Closing asks the page whether any file has unsaved changes first. If the page never answers
  // (for example it crashed), the window still closes after a few seconds so you are never stuck.
  win.on('close', (e) => {
    if (forceClose || win.webContents.isLoading() || win.webContents.isCrashed()) return;
    e.preventDefault();
    send('app:closing');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { if (!askingUnsaved) closeNow(); }, 4000);
  });
}

let forceClose = false;
let closeTimer = null;
let askingUnsaved = false;
function closeNow() {
  clearTimeout(closeTimer);
  forceClose = true;
  if (win && !win.isDestroyed()) win.close();
}
ipcMain.on('app:closeNow', closeNow);
ipcMain.handle('app:askUnsaved', async (_e, names) => {
  const all = Array.isArray(names) ? names.filter((n) => typeof n === 'string') : [];
  const list = all.slice(0, 8);
  askingUnsaved = true;
  try {
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Save all and close', "Don't save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: 'You have unsaved changes.',
      detail: list.join('\n') + (all.length > list.length ? `\n...and ${all.length - list.length} more` : ''),
    });
    return ['save', 'discard', 'cancel'][r.response] || 'cancel';
  } finally {
    askingUnsaved = false;
  }
});

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- File system ----------
ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('fs:readdir', async (_e, dir) => {
  const ents = await fs.readdir(dir, { withFileTypes: true });
  return ents
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), isDir: e.isDirectory() }))
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
});

ipcMain.handle('fs:readFile', async (_e, file) => {
  const st = await fs.stat(file);
  if (st.size > MAX_FILE_BYTES) throw new Error('File is larger than 5 MB');
  return fs.readFile(file, 'utf8');
});

ipcMain.handle('fs:writeFile', async (_e, file, content) => {
  await fs.writeFile(file, content, 'utf8');
});

// ---------- Project index for code suggestions ----------
const SKIP_DIRS = new Set([...HIDDEN, 'dist', 'build', 'out', 'target', '.idea', '.vscode', 'venv', 'env', '.next', 'coverage']);
const CODE_EXTS = new Set([
  '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.java', '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp',
  '.cs', '.go', '.rs', '.rb', '.php', '.kt', '.swift', '.lua', '.sh', '.html', '.css', '.json', '.sql', '.dart', '.scala',
]);
const MAX_INDEX_FILES = 600;
const MAX_INDEX_CHARS = 8 * 1024 * 1024;
const MAX_INDEX_FILE_BYTES = 300 * 1024;

// Returns { symbols, classes } for one file, or null if it isn't indexable source code.
async function symbolsOf(file) {
  if (!CODE_EXTS.has(path.extname(file).toLowerCase())) return null;
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > MAX_INDEX_FILE_BYTES) return null;
    const text = await fs.readFile(file, 'utf8');
    if (text.includes('\0')) return null; // binary
    const symbols = [...extractSymbols(text)].map(([n, e]) => [n, e.kind, e.sig, e.count, e.pn]);
    const classes = extractClasses(text).map((c) => ({
      name: c.name, bases: c.bases, ctor: c.ctor, start: c.start, end: c.end,
      members: [...c.members],
    }));
    return { symbols, classes, chars: text.length };
  } catch { return null; }
}

ipcMain.handle('index:scan', async (_e, root) => {
  const files = [];
  let chars = 0;
  let truncated = false;
  if (typeof root !== 'string') return { files, truncated };
  const queue = [root];
  while (queue.length && !truncated) {
    const dir = queue.shift();
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue; // avoids loops and wandering outside the project
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) queue.push(p); continue; }
      if (!e.isFile()) continue;
      if (files.length >= MAX_INDEX_FILES || chars >= MAX_INDEX_CHARS) { truncated = true; break; }
      const r = await symbolsOf(p);
      if (r) { files.push({ path: p, symbols: r.symbols, classes: r.classes }); chars += r.chars; }
    }
  }
  return { files, truncated };
});

ipcMain.handle('index:file', async (_e, file) => {
  if (typeof file !== 'string') return null;
  const r = await symbolsOf(file);
  return r ? { symbols: r.symbols, classes: r.classes } : null;
});

// ---------- Terminal (real shell through a pseudo-terminal) ----------
let ptyLib = null;
try { ptyLib = require('@lydell/node-pty'); } catch { /* shown to the user when they open the tab */ }
const terms = new Map();
let nextTermId = 1;

const SHELLS = isWin
  ? [
      { id: 'cmd', name: 'Command Prompt', file: 'cmd.exe', args: [] },
      { id: 'powershell', name: 'PowerShell', file: 'powershell.exe', args: ['-NoLogo'] },
    ]
  : [{ id: 'default', name: path.basename(process.env.SHELL || 'bash'), file: process.env.SHELL || '/bin/bash', args: [] }];

ipcMain.handle('term:shells', () => SHELLS.map(({ id, name }) => ({ id, name })));

ipcMain.handle('term:create', async (_e, opts) => {
  if (!ptyLib) {
    return { error: 'Terminal support is not installed.\r\nRun this in the project folder, then restart:\r\n  npm install' };
  }
  const o = opts || {};
  const shell = SHELLS.find((s) => s.id === o.shell) || SHELLS[0];
  let cwd = os.homedir();
  if (typeof o.cwd === 'string') {
    try { if ((await fs.stat(o.cwd)).isDirectory()) cwd = o.cwd; } catch { /* use home */ }
  }
  const size = (n, d) => (Number.isInteger(n) && n > 0 && n < 1000 ? n : d);
  try {
    // Same environment as Run, so Python, Java, gcc and friends installed by the IDE work here too.
    const p = ptyLib.spawn(shell.file, shell.args, {
      name: 'xterm-256color', cols: size(o.cols, 80), rows: size(o.rows, 24), cwd, env: toolEnv(),
    });
    const id = nextTermId++;
    terms.set(id, p);
    p.onData((data) => { if (terms.get(id) === p) send('term:data', { id, data }); });
    p.onExit(({ exitCode }) => {
      if (terms.get(id) === p) { terms.delete(id); send('term:exit', { id, code: exitCode }); }
    });
    return { id };
  } catch (e) {
    return { error: 'Could not start the shell: ' + e.message };
  }
});

ipcMain.on('term:write', (_e, id, data) => {
  const p = terms.get(id);
  if (p && typeof data === 'string') p.write(data);
});
ipcMain.on('term:resize', (_e, id, cols, rows) => {
  const p = terms.get(id);
  if (p && Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) {
    try { p.resize(cols, rows); } catch { /* already exited */ }
  }
});
ipcMain.handle('term:kill', (_e, id) => {
  const p = terms.get(id);
  if (p) { terms.delete(id); try { p.kill(); } catch { /* already exited */ } }
});

// Remembers the open folder, open tabs and active file between launches.
const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
ipcMain.handle('session:load', async () => {
  try { return JSON.parse(await fs.readFile(sessionFile(), 'utf8')); } catch { return null; }
});
ipcMain.handle('session:save', async (_e, data) => {
  await fs.writeFile(sessionFile(), JSON.stringify(data), 'utf8');
});

// "wx" / non-recursive mkdir: fail if the name already exists instead of overwriting it.
ipcMain.handle('fs:createFile', (_e, file) => fs.writeFile(file, '', { flag: 'wx' }));
ipcMain.handle('fs:createFolder', (_e, dir) => fs.mkdir(dir));

// Rename keeps the item in the same folder and never overwrites something that already exists.
ipcMain.handle('fs:rename', async (_e, file, newName) => {
  if (typeof file !== 'string' || typeof newName !== 'string') throw new Error('Bad request');
  const name = newName.trim();
  if (!name || /[\\/:*?\"<>|]/.test(name) || name === '.' || name === '..') throw new Error('Use a plain name without slashes or special characters.');
  const dest = path.join(path.dirname(file), name);
  if (dest === file) return dest;
  let taken = true;
  try { await fs.access(dest); } catch { taken = false; }
  if (taken) throw new Error(`"${name}" already exists.`);
  await fs.rename(file, dest);
  return dest;
});

// Move an item into another folder (drag and drop). Never overwrites, never moves a folder into itself.
ipcMain.handle('fs:move', async (_e, file, destDir) => {
  if (typeof file !== 'string' || typeof destDir !== 'string') throw new Error('Bad request');
  const norm = (x) => path.resolve(x).toLowerCase();
  const src = norm(file), dst = norm(destDir);
  if (dst === src || dst.startsWith(src + path.sep)) throw new Error("A folder can't be moved into itself.");
  if (norm(path.dirname(file)) === dst) return file; // already there
  const st = await fs.stat(destDir);
  if (!st.isDirectory()) throw new Error('That is not a folder.');
  const dest = path.join(destDir, path.basename(file));
  let taken = true;
  try { await fs.access(dest); } catch { taken = false; }
  if (taken) throw new Error(`"${path.basename(file)}" already exists in that folder.`);
  try {
    await fs.rename(file, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e; // different drive: copy, then remove the original
    await fs.cp(file, dest, { recursive: true });
    await fs.rm(file, { recursive: true, force: true });
  }
  return dest;
});

// Delete goes to the Recycle Bin / Trash, so it can be undone from there.
ipcMain.handle('fs:delete', async (_e, file) => {
  if (typeof file !== 'string' || path.dirname(file) === file) throw new Error('Refusing to delete that.');
  await shell.trashItem(file);
});
ipcMain.handle('fs:reveal', (_e, file) => { if (typeof file === 'string') shell.showItemInFolder(file); });

// ---------- Search across the open folder ----------
ipcMain.handle('search:files', async (_e, root, query, caseSensitive) => {
  const results = [];
  let truncated = false;
  let scanned = 0;
  if (typeof root !== 'string' || typeof query !== 'string' || !query) return { results, truncated, scanned };
  const needle = caseSensitive ? query : query.toLowerCase();
  const MAX_RESULTS = 500, MAX_FILES = 3000, MAX_BYTES = 1024 * 1024;
  const queue = [root];
  outer: while (queue.length) {
    const dir = queue.shift();
    let ents;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) queue.push(p); continue; }
      if (!e.isFile()) continue;
      if (++scanned > MAX_FILES) { truncated = true; break outer; }
      let text;
      try {
        const st = await fs.stat(p);
        if (st.size > MAX_BYTES) continue;
        text = await fs.readFile(p, 'utf8');
      } catch { continue; }
      if (text.slice(0, 4096).includes('\0')) continue; // binary file
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
        const col = hay.indexOf(needle);
        if (col < 0) continue;
        results.push({ path: p, line: i + 1, col: col + 1, len: query.length, text: lines[i].trim().slice(0, 200) });
        if (results.length >= MAX_RESULTS) { truncated = true; break outer; }
      }
    }
  }
  return { results, truncated, scanned };
});

// ---------- Languages (plugins) ----------
const extOf = (file) => path.extname(file).toLowerCase();
const langFor = (file) => languages.find((l) => l.extensions.includes(extOf(file)));

// Toolchains downloaded by the IDE are put first on PATH for every command it runs.
const toolsDir = () => path.join(app.getPath('userData'), 'toolchains');
const toolEnv = () => withToolPath(process.env, toolsDir());

const checkOk = (cmd) =>
  new Promise((resolve) =>
    exec(cmd, { timeout: 15000, windowsHide: true, env: toolEnv() }, (err) => resolve(!err))
  );

// What the installer picker shows: each toolchain and whether it already works.
ipcMain.handle('tools:list', () =>
  Promise.all(
    TOOLCHAINS.map(async (t) => ({
      id: t.id, name: t.name, covers: t.covers, size: t.size, installed: await checkOk(t.check),
    }))
  )
);

let installingTools = false;
ipcMain.handle('tools:install', async (_e, ids) => {
  const chosen = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : undefined;
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    return { error: 'One-click install only works on 64-bit Windows. Use the download hints in the Languages list instead.' };
  }
  if (installingTools) return { error: 'An install is already running.' };
  installingTools = true;
  try {
    const results = await installAll(toolsDir(), (id, text) => send('tools:progress', { id, text }), checkOk, chosen);
    return { results };
  } finally {
    installingTools = false;
  }
});

// Returns every language manifest plus whether its toolchain is installed.
ipcMain.handle('lang:list', async () => {
  await reloadLanguages();
  return Promise.all(
    languages.map(async (l) => {
      const c = pick(l.check);
      return { ...l, installed: c ? await checkOk(c) : true };
    })
  );
});

ipcMain.handle('lang:install', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
    title: 'Select a language folder (the one containing language.json)',
  });
  if (r.canceled) return null;
  const src = r.filePaths[0];

  let m;
  try { m = JSON.parse(await fs.readFile(path.join(src, 'language.json'), 'utf8')); }
  catch { return { error: 'No valid language.json found in that folder.' }; }
  if (!validLang(m)) {
    return { error: 'language.json is invalid: it needs id, name, extensions (like ".py"), and string commands.' };
  }

  // Language plugins run shell commands, so make the user approve them.
  const cmds = [pick(m.check), pick(m.run)].filter(Boolean).join('\n') || '(none: highlighting only)';
  const c = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Install', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Install language "${m.name}"?`,
    detail: `It will run these shell commands on your computer:\n\n${cmds}\n\nOnly install languages from sources you trust.`,
  });
  if (c.response !== 0) return null;

  const dest = path.join(userLangDir(), m.id);
  await fs.mkdir(userLangDir(), { recursive: true });
  await fs.rm(dest, { recursive: true, force: true });
  await fs.cp(src, dest, { recursive: true });
  await reloadLanguages();
  return { ok: true, name: m.name };
});

ipcMain.handle('lang:openFolder', async () => {
  await fs.mkdir(userLangDir(), { recursive: true });
  return shell.openPath(userLangDir());
});

// ---------- Running code ----------
ipcMain.handle('run:start', async (_e, file) => {
  if (child) return { error: 'Something is already running.' };

  // File paths go inside shell commands, so refuse characters that could be expanded.
  if (/["`$%]/.test(file)) {
    return { error: 'The file path contains a character unsafe for the shell ( " ` $ % ). Please rename it.' };
  }

  await reloadLanguages();
  const lang = langFor(file);
  if (!lang) {
    return { error: `No language installed for "${extOf(file) || file}" files. Use Languages > Install.` };
  }
  const runTpl = pick(lang.run);
  if (!runTpl) {
    return { error: lang.run
      ? `${lang.name} has no run command for ${process.platform}.`
      : `${lang.name} files can't be run. They are for viewing and editing.` };
  }

  const checkTpl = pick(lang.check);
  if (checkTpl && !(await checkOk(checkTpl))) {
    return { error: `${lang.name} toolchain not found (tried: ${checkTpl}).\n${lang.installHint || ''}` };
  }

  const exe = isWin ? '.exe' : '';
  const vars = {
    file,
    dir: path.dirname(file),
    name: path.basename(file, path.extname(file)),
    exe,
    out: path.join(os.tmpdir(), 'my_ide_build_' + Date.now() + exe),
  };
  const cmd = fill(runTpl, vars);

  send('run:data', { kind: 'info', text: `> ${cmd}\n` });
  const proc = spawn(cmd, { cwd: vars.dir, shell: true, detached: !isWin, env: toolEnv() });
  child = proc;

  proc.stdout.on('data', (d) => send('run:data', { kind: 'out', text: d.toString() }));
  proc.stderr.on('data', (d) => send('run:data', { kind: 'err', text: d.toString() }));
  proc.on('error', (err) => send('run:data', { kind: 'err', text: `Failed to start: ${err.message}\n` }));
  proc.on('close', (code) => {
    if (child === proc) child = null;
    send('run:exit', code);
  });
  return { ok: true };
});

ipcMain.handle('run:stop', () => {
  if (!child) return;
  if (isWin) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  }
});

ipcMain.on('run:stdin', (_e, text) => {
  if (child && child.stdin.writable) child.stdin.write(text);
});

// ---------- Desktop shortcut (built Windows app only) ----------
// The first time BZ Code.exe runs, it puts a "BZ Code" shortcut on the desktop that points at the exe
// where it sits now. It only does this once, so deleting the shortcut later sticks.
const shortcutPath = () => path.join(app.getPath('desktop'), 'BZ Code.lnk');
const shortcutFlag = () => path.join(app.getPath('userData'), 'shortcut-made.json');

async function makeShortcut({ replace }) {
  if (!isWin) return { ok: false, message: 'Desktop shortcuts are only created on Windows.' };
  if (!app.isPackaged) {
    return { ok: false, message: 'Open the built app (BZ Code.exe) to create a shortcut. There is no exe to point to when started with npm start.' };
  }
  const lnk = shortcutPath();
  let exists = true;
  try { await fs.access(lnk); } catch { exists = false; }
  if (exists && !replace) return { ok: true, skipped: true, message: '' };
  const made = shell.writeShortcutLink(lnk, exists ? 'replace' : 'create', {
    target: process.execPath,
    cwd: path.dirname(process.execPath),
    description: 'Breakfazt Code',
    icon: process.execPath,
    iconIndex: 0,
    appUserModelId: 'com.breakfazt.code',
  });
  return made
    ? { ok: true, message: 'Created a "BZ Code" shortcut on your desktop.' }
    : { ok: false, message: 'Could not create the desktop shortcut.' };
}
ipcMain.handle('app:makeShortcut', () => makeShortcut({ replace: true }));

async function firstRunShortcut() {
  try { await fs.access(shortcutFlag()); return; } catch { /* not done yet */ }
  const r = await makeShortcut({ replace: false });
  if (!r.ok) return;
  await fs.writeFile(shortcutFlag(), '{}', 'utf8');
  if (r.message && win && !win.isDestroyed()) {
    const tell = () => send('app:notice', r.message);
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', tell); else tell();
  }
}

app.whenReady().then(async () => {
  await reloadLanguages();
  createWindow();
  firstRunShortcut().catch(() => {});
});
app.on('window-all-closed', () => {
  for (const p of terms.values()) {
    try { p.kill(); } catch { /* already exited */ }
  }
  if (child) {
    try { child.kill(); } catch {}
  }
  app.quit();
});
