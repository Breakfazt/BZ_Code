const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const os = require('os');
const { spawn, exec, execFile } = require('child_process');
const { validLang, pick, fill, loadLanguages } = require('./langs');
const { startDebug } = require('./debugger');
const { TOOLCHAINS, withToolPath, installAll, isInstalledHere, dirSize, dependentsOf, removeToolchain, download: dlFile, extractZip: unzipFile } = require('./toolchains');
const { extractSymbols, extractClasses } = require('./renderer/symbols.js');
const { createGithub } = require('./github');
const { createUpdater } = require('./updater');
const { createAI } = require('./ai');
const { createAiChat } = require('./aichat');
const { createMcp } = require('./mcp');
const { createVm } = require('./vm');
const ubuntuPkgs = require('./ubuntu');
let mcpRef = null;
const fs0 = require('fs');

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
      spellcheck: false, // not needed in a code editor, and skipping it saves startup work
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
ipcMain.on('app:closeNow', async () => {
  if (ghProject && (ghPending.length || ghTimer)) {
    askingUnsaved = true; // keeps the safety timer from closing the window while we finish saving to GitHub
    try {
      await ghFlush();
      if (ghPending.length) {
        const r = await dialog.showMessageBox(win, {
          type: 'warning', buttons: ['Close anyway', 'Cancel'], defaultId: 1, cancelId: 1,
          message: 'Some changes could not be saved to GitHub.',
          detail: `${ghLastError || 'GitHub could not be reached.'}\n\nIf you close now, those changes are lost.`,
        });
        if (r.response !== 0) return;
      }
    } finally { askingUnsaved = false; }
  }
  closeNow();
});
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

// ---------- GitHub projects: opened from GitHub, saved back to GitHub only ----------
// The files live in a hidden app folder (not somewhere you would browse). Every save, new file, rename, move and
// delete is sent to GitHub as a commit. Saves that come close together are bundled into one commit.
const projectsDir = () => path.join(app.getPath('userData'), 'github-projects');
let ghProject = null;      // { owner, repo, branch, root }
let ghPending = [];
let ghTimer = null;
let ghChain = Promise.resolve();
let ghLastError = null;

const inProject = (f) => !!ghProject && typeof f === 'string' &&
  path.resolve(f).toLowerCase().startsWith((path.resolve(ghProject.root) + path.sep).toLowerCase());
const relInProject = (f) => path.relative(ghProject.root, path.resolve(f)).split(path.sep).join('/');

function ghCommitMessage(ops) {
  const n = (p) => p.split('/').pop();
  if (ops.length === 1) {
    const x = ops[0];
    if (x.type === 'write') return `Update ${n(x.path)}`;
    if (x.type === 'delete') return `Delete ${n(x.path)}`;
    const sameDir = x.from.split('/').slice(0, -1).join('/') === x.to.split('/').slice(0, -1).join('/');
    return sameDir ? `Rename ${n(x.from)} to ${n(x.to)}` : `Move ${n(x.from)}`;
  }
  const paths = new Set(ops.map((x) => x.path || x.from));
  return `Update ${paths.size} file${paths.size === 1 ? '' : 's'} from BZ Code`;
}

function ghFlush() {
  clearTimeout(ghTimer);
  ghChain = ghChain.then(async () => {
    if (!ghProject || !ghPending.length) return;
    const ops = ghPending.splice(0);
    const proj = ghProject;
    send('gh:sync', { state: 'saving' });
    try {
      await gh().pushChanges(proj, ops, ghCommitMessage(ops));
      ghLastError = null;
      send('gh:sync', { state: ghPending.length ? 'pending' : 'saved' });
    } catch (e) {
      ghPending.unshift(...ops);
      ghLastError = e.message;
      send('gh:sync', { state: 'error', text: e.message });
    }
  });
  return ghChain;
}
// Optional second copy of the project in a folder the user picked (the "Save GitHub Projects to computer" setting).
let ghMirrorChain = Promise.resolve();
function ghMirror(op) {
  const dir = ghProject && ghProject.local;
  if (!dir) return;
  const at = (rel) => path.join(dir, ...rel.split('/'));
  ghMirrorChain = ghMirrorChain.then(async () => {
    try {
      if (op.type === 'write') { await fs.mkdir(path.dirname(at(op.path)), { recursive: true }); await fs.writeFile(at(op.path), op.data); }
      else if (op.type === 'delete') await fs.rm(at(op.path), { recursive: true, force: true });
      else if (op.type === 'move') { await fs.mkdir(path.dirname(at(op.to)), { recursive: true }); await fs.rename(at(op.from), at(op.to)); }
    } catch (e) { send('gh:sync', { state: 'localerror', text: e.message }); }
  });
}
function ghQueue(op, immediate) {
  if (!ghProject) return;
  ghMirror(op);
  if (op.type === 'write' && ghPending.every((x) => x.type === 'write')) ghPending = ghPending.filter((x) => x.path !== op.path);
  ghPending.push(op);
  clearTimeout(ghTimer);
  send('gh:sync', { state: 'pending' });
  if (immediate) return ghFlush();
  ghTimer = setTimeout(ghFlush, 2500);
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

// ---------- Files dragged in from outside the app ----------
const IMPORT_PUSH_MAX = 25 * 1024 * 1024;
const exists = (f) => fs.lstat(f).then((s) => s, () => null);
const isInside = (child, parent) => { const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase(); return c === p || c.startsWith(p + path.sep); };

// Which of the dropped items already exist in the destination folder.
ipcMain.handle('fs:dropInfo', async (_e, dest, paths) => {
  const ds = await exists(dest);
  if (!ds || !ds.isDirectory() || !Array.isArray(paths)) return { error: 'That folder is not available.' };
  const items = [];
  for (const src of paths.slice(0, 500)) {
    if (typeof src !== 'string' || !path.isAbsolute(src)) continue;
    const st = await exists(src);
    if (!st || st.isSymbolicLink()) continue;
    const name = path.basename(src);
    const there = await exists(path.join(dest, name));
    if (st.isDirectory() && isInside(dest, src)) { items.push({ src, name, isDir: true, skip: 'a folder cannot be copied into itself' }); continue; }
    if (path.resolve(path.dirname(src)).toLowerCase() === path.resolve(dest).toLowerCase()) { items.push({ src, name, isDir: st.isDirectory(), skip: 'it is already in this folder' }); continue; }
    items.push({ src, name, isDir: st.isDirectory(), conflict: !!there, thereIsDir: !!there && there.isDirectory() });
  }
  return { items };
});

async function uniqueName(dest, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { const n = `${base} (${i})${ext}`; if (!(await exists(path.join(dest, n)))) return n; }
  throw new Error('Could not find a free name for ' + name);
}
// items: [{ src, name, action: 'copy' | 'replace' | 'merge' | 'keep' }]. Replacing swaps a file; merging a folder only overwrites same-named files inside.
ipcMain.handle('fs:dropImport', async (_e, dest, items) => {
  const ds = await exists(dest);
  if (!ds || !ds.isDirectory() || !Array.isArray(items)) return { error: 'That folder is not available.' };
  const out = { copied: 0, names: [], failed: [], notSynced: 0 };
  const written = [];
  async function copyRec(src, dst) {
    const st = await exists(src);
    if (!st || st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      await fs.mkdir(dst, { recursive: true });
      for (const e of await fs.readdir(src)) await copyRec(path.join(src, e), path.join(dst, e));
    } else {
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
      written.push(dst);
    }
  }
  for (const it of items) {
    if (!it || typeof it.src !== 'string' || typeof it.name !== 'string' || !path.isAbsolute(it.src)) continue;
    if (it.name !== path.basename(it.src)) continue;
    if (it.action === 'skip') continue;
    try {
      let name = it.name;
      if (it.action === 'keep') name = await uniqueName(dest, name);
      const target = path.join(dest, name);
      const srcSt = await exists(it.src);
      if (!srcSt || (srcSt.isDirectory() && isInside(dest, it.src))) continue;
      if (it.action === 'replace') {
        const t = await exists(target);
        if (t && !t.isDirectory()) await fs.rm(target, { force: true });
        // a folder with the same name is merged: only same-named files inside are overwritten, nothing is deleted
      }
      await copyRec(it.src, target);
      out.copied++;
      out.names.push(name);
    } catch (e) { out.failed.push(`${it.name}: ${e.message}`); }
  }
  // A GitHub project: send every new or changed file to GitHub as well.
  if (ghProject) {
    let n = 0;
    for (const f of written) {
      if (!inProject(f)) continue;
      try {
        const st = await fs.stat(f);
        if (st.size > IMPORT_PUSH_MAX || n >= 1000) { out.notSynced++; continue; }
        ghQueue({ type: 'write', path: relInProject(f), data: await fs.readFile(f) }, false);
        n++;
      } catch { out.notSynced++; }
    }
  }
  return out;
});

ipcMain.handle('fs:writeFile', async (_e, file, content) => {
  await fs.writeFile(file, content, 'utf8');
  if (inProject(file)) ghQueue({ type: 'write', path: relInProject(file), data: Buffer.from(String(content), 'utf8') }, false);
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
// The terminal library is a native module, so it is only loaded the first time a terminal is opened (faster start).
let ptyLib = null;
let ptyTried = false;
function getPty() {
  if (!ptyTried) { ptyTried = true; try { ptyLib = require('@lydell/node-pty'); } catch { /* shown to the user when they open the tab */ } }
  return ptyLib;
}
const terms = new Map();
let nextTermId = 1;

const SHELLS = isWin
  ? [
      { id: 'cmd', name: 'Command Prompt', file: 'cmd.exe', args: [] },
      { id: 'powershell', name: 'PowerShell', file: 'powershell.exe', args: ['-NoLogo'] },
    ]
  : [{ id: 'default', name: path.basename(process.env.SHELL || 'bash'), file: process.env.SHELL || '/bin/bash', args: [] }];
// extra shells that are only listed when they are really installed
if (isWin) {
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  for (const base of pf) {
    const gb = path.join(base, 'Git', 'bin', 'bash.exe');
    if (!SHELLS.some((s) => s.id === 'gitbash') && fs0.existsSync(gb)) SHELLS.push({ id: 'gitbash', name: 'Git Bash', file: gb, args: ['--login', '-i'] });
    const p7 = path.join(base, 'PowerShell', '7', 'pwsh.exe');
    if (!SHELLS.some((s) => s.id === 'pwsh') && fs0.existsSync(p7)) SHELLS.push({ id: 'pwsh', name: 'PowerShell 7', file: p7, args: ['-NoLogo'] });
  }
}

ipcMain.handle('term:shells', () => SHELLS.map(({ id, name }) => ({ id, name })));
ipcMain.handle('term:sshAvailable', () => new Promise((res) => { require('child_process').execFile(isWin ? 'where' : 'which', ['ssh'], { windowsHide: true }, (e) => res(!e)); }));

// ---------- Ubuntu terminal (Windows only: Ubuntu runs through WSL) ----------
// Nothing is installed or started unless the person turns it on under Settings > Ubuntu terminal.
// Finds an installed Ubuntu in WSL and returns its name, or null when there is none.
function findUbuntu() {
  return new Promise((resolve) => {
    if (!isWin) return resolve(null);
    const wsl = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe');
    execFile(wsl, ['-l', '-q'], { encoding: 'buffer', timeout: 6000, windowsHide: true }, (err, out) => {
      if (err || !out) return resolve(null);
      // wsl.exe prints its list as UTF-16.
      const names = out.toString('utf16le').replace(/\uFEFF|\0/g, '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const ubuntu = names.filter((n) => /^ubuntu/i.test(n));
      resolve(ubuntu.find((n) => n.toLowerCase() === 'ubuntu') || ubuntu[0] || null);
    });
  });
}
ipcMain.handle('ubuntu:status', async () => {
  if (!isWin) return { available: false, canInstall: false, reason: 'The Ubuntu terminal is only available on Windows. It runs Ubuntu through WSL.' };
  const distro = await findUbuntu();
  return distro
    ? { available: true, canInstall: false, distro }
    : { available: false, canInstall: true, reason: 'Ubuntu is not installed on this computer yet.' };
});
// Package updates inside Ubuntu. Checking starts Ubuntu in the background, so the page only asks when Ubuntu is in use.
const wslExe = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe');
let ubuntuBusy = false;
ipcMain.handle('ubuntu:checkUpdates', async () => {
  if (ubuntuBusy) return { error: 'Ubuntu is busy with another task.' };
  const distro = await findUbuntu();
  if (!distro) return { error: 'Ubuntu is not installed.' };
  ubuntuBusy = true;
  try {
    const r = await ubuntuPkgs.checkUpdates(wslExe(), distro);
    return r.offline ? { error: 'Could not reach Ubuntu\'s update servers. Check your internet connection.' } : { ok: true, distro, count: r.count, names: r.names };
  } catch (e) { return { error: 'Could not check Ubuntu for updates: ' + e.message }; }
  finally { ubuntuBusy = false; }
});
ipcMain.handle('ubuntu:update', async () => {
  if (ubuntuBusy) return { error: 'Ubuntu is busy with another task.' };
  const distro = await findUbuntu();
  if (!distro) return { error: 'Ubuntu is not installed.' };
  ubuntuBusy = true;
  try {
    await ubuntuPkgs.updateAll(wslExe(), distro, (line) => send('ubuntu:progress', line));
    return { ok: true };
  } catch (e) { return { error: e.message }; }
  finally { ubuntuBusy = false; }
});

// Removes the Ubuntu in WSL and everything saved inside it. Windows files and BZ Code projects are not touched.
ipcMain.handle('ubuntu:uninstall', async () => {
  const distro = await findUbuntu();
  if (!distro) return { error: 'Ubuntu is not installed.' };
  const wsl = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe');
  return new Promise((resolve) => {
    execFile(wsl, ['--unregister', distro], { timeout: 90000, windowsHide: true }, (err) =>
      resolve(err ? { error: 'Could not remove Ubuntu: ' + err.message } : { ok: true, distro }));
  });
});
// Opens a normal console window that installs Ubuntu. Windows asks for permission and may need a restart afterwards.
ipcMain.handle('ubuntu:install', () => {
  if (!isWin) return { error: 'Only available on Windows.' };
  try {
    spawn('cmd.exe', ['/c', 'start "BZ Code - Installing Ubuntu" cmd /k wsl --install -d Ubuntu'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    return { ok: true };
  } catch (e) { return { error: 'Could not start the installer: ' + e.message }; }
});

ipcMain.handle('term:create', async (_e, opts) => {
  if (!getPty()) {
    return { error: 'Terminal support is not installed.\r\nRun this in the project folder, then restart:\r\n  npm install' };
  }
  const o = opts || {};
  const key = typeof o.key === 'string' ? o.key.slice(0, 20) : ''; // which terminal in the page asked, so output goes to the right one
  let cwd = os.homedir();
  let haveCwd = false;
  if (typeof o.cwd === 'string') {
    try { if ((await fs.stat(o.cwd)).isDirectory()) { cwd = o.cwd; haveCwd = true; } } catch { /* use home */ }
  }
  let file, args, env;
  if (o.shell === 'ssh') {
    // a terminal connected to a server over SSH (the ssh program that comes with Windows 10 and 11)
    const host = String(o.host || ''), port = parseInt(o.port, 10) || 22;
    if (!/^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9.-]{1,253}$|^[A-Za-z0-9.-]{1,253}$/.test(host) || host.startsWith('-')) return { error: 'That server address does not look right. Use user@host.' };
    file = isWin ? 'ssh.exe' : 'ssh'; args = ['-p', String(Math.max(1, Math.min(65535, port))), host]; env = { ...process.env };
  } else if (o.shell === 'ubuntu') {
    const distro = await findUbuntu();
    if (!distro) return { error: 'Ubuntu is not installed.\r\nOpen Settings > Ubuntu terminal to install it.' };
    file = 'wsl.exe';
    args = ['-d', distro, '--cd', haveCwd ? cwd : '~']; // starts in the open folder (or Ubuntu's home)
    env = { ...process.env };
  } else {
    const shell = SHELLS.find((s) => s.id === o.shell) || SHELLS[0];
    file = shell.file; args = shell.args;
    env = toolEnv(); // same environment as Run, so Python, Java, gcc and friends installed by the IDE work here too
  }
  const size = (n, d) => (Number.isInteger(n) && n > 0 && n < 1000 ? n : d);
  try {
    const p = ptyLib.spawn(file, args, { name: 'xterm-256color', cols: size(o.cols, 80), rows: size(o.rows, 24), cwd, env });
    const id = nextTermId++;
    terms.set(id, p);
    p.onData((data) => { if (terms.get(id) === p) send('term:data', { id, key, data }); });
    p.onExit(({ exitCode }) => {
      if (terms.get(id) === p) { terms.delete(id); send('term:exit', { id, key, code: exitCode }); }
    });
    return { id };
  } catch (e) {
    return { error: 'Could not start the shell: ' + e.message };
  }
});

// Copy and paste for the terminals (the page asks here because the terminal draws its own text).
ipcMain.handle('clip:read', () => clipboard.readText());
ipcMain.on('clip:write', (_e, text) => { if (typeof text === 'string') clipboard.writeText(text.slice(0, 5000000)); });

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
ipcMain.handle('fs:createFile', async (_e, file) => {
  await fs.writeFile(file, '', { flag: 'wx' });
  if (inProject(file)) ghQueue({ type: 'write', path: relInProject(file), data: Buffer.alloc(0) }, false);
});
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
  if (inProject(file) && inProject(dest)) ghQueue({ type: 'move', from: relInProject(file), to: relInProject(dest) }, true);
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
  if (inProject(file) && inProject(dest)) ghQueue({ type: 'move', from: relInProject(file), to: relInProject(dest) }, true);
  return dest;
});

// Delete goes to the Recycle Bin / Trash, so it can be undone from there.
ipcMain.handle('fs:delete', async (_e, file) => {
  if (typeof file !== 'string' || path.dirname(file) === file) throw new Error('Refusing to delete that.');
  await shell.trashItem(file);
  if (inProject(file)) ghQueue({ type: 'delete', path: relInProject(file) }, true);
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
    TOOLCHAINS.filter((t) => !t.hidden).map(async (t) => ({
      id: t.id, name: t.name, covers: t.covers, size: t.size, installed: (await checkOk(t.check)) && (!t.checkExtra || (await checkOk(t.checkExtra))), removable: isInstalledHere(toolsDir(), t.id),
    }))
  )
);

// Removing a toolchain BZ Code downloaded. Ones that came from elsewhere on the computer are never touched.
ipcMain.handle('tools:info', async (_e, id) => {
  if (typeof id !== 'string' || !TOOLCHAINS.some((t) => t.id === id)) return { error: 'Unknown toolchain.' };
  return { bytes: await dirSize(path.join(toolsDir(), id), id), dependents: dependentsOf(toolsDir(), id) };
});
ipcMain.handle('tools:remove', async (_e, id) => {
  if (typeof id !== 'string' || !TOOLCHAINS.some((t) => t.id === id)) return { error: 'Unknown toolchain.' };
  if (installingTools) return { error: 'An install is running. Wait for it to finish first.' };
  if (child) return { error: 'Stop the running program first, then remove it.' };
  try { await removeToolchain(toolsDir(), id); return { ok: true }; }
  catch (e) { return { error: e.message }; }
});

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
// Just the languages (grammar, file endings, run commands): no slow "is it installed" checks. Used at startup.
ipcMain.handle('lang:listFast', async () => {
  await reloadLanguages();
  return languages;
});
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

// ---------- Debugging ----------
// A language opts in with "debug": "<kind>" in its language.json. The debugger itself comes with the app or
// with the language's toolchain, so it works as soon as the language does.
let dbgSession = null;
const unsafePath = (p) => typeof p !== 'string' || /["`$%]/.test(p);

ipcMain.handle('debug:start', async (_e, file, root, breakpoints) => {
  if (child) return { error: 'Something is already running.' };
  if (unsafePath(file) || unsafePath(root)) {
    return { error: 'The file path contains a character unsafe for the shell ( " ` $ % ). Please rename it.' };
  }
  await reloadLanguages();
  const lang = langFor(file);
  if (!lang) return { error: `No language installed for "${extOf(file) || file}" files.` };
  if (!lang.debug) return { error: `Debugging is not available for ${lang.name} yet.` };
  const checkTpl = pick(lang.check);
  if (checkTpl && !(await checkOk(checkTpl))) {
    return { error: `${lang.name} toolchain not found (tried: ${checkTpl}).\n${lang.installHint || ''}` };
  }
  const spec = typeof lang.debug === 'string' ? { kind: lang.debug } : lang.debug;
  // Make sure the debugger for this language is there. Ones that come with a language are fetched on demand.
  if (spec.needs && !(await checkOk(spec.needs))) {
    const helper = TOOLCHAINS.find((t) => t.helperFor && t.check === spec.needs);
    if (helper && process.platform === 'win32' && process.arch === 'x64' && !installingTools) {
      installingTools = true;
      send('run:data', { kind: 'info', text: `Getting the ${lang.name} debugger (one time)…\n` });
      try {
        await installAll(toolsDir(), (id, text) => send('run:data', { kind: 'info', text: `${id}: ${text}\n` }), checkOk, [helper.id]);
      } finally { installingTools = false; }
    }
    if (!(await checkOk(spec.needs))) {
      return { error: `The ${lang.name} debugger was not found (tried: ${spec.needs}).\n${spec.hint || ''}` };
    }
  }
  const bps = {};
  for (const [f, lines] of Object.entries(breakpoints && typeof breakpoints === 'object' ? breakpoints : {})) {
    if (unsafePath(f) || !Array.isArray(lines)) continue;
    bps[f] = lines.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
  }
  // Python and Java cannot read files from inside the packaged app (app.asar), so copy the helpers out first.
  let helperDir;
  try {
    helperDir = path.join(app.getPath('userData'), 'debug-helpers');
    await fs.mkdir(helperDir, { recursive: true });
    for (const f of ['dbg_py.py', 'DbgJava.java']) {
      await fs.writeFile(path.join(helperDir, f), await fs.readFile(path.join(__dirname, 'debug', f)));
    }
  } catch (e) {
    return { error: 'Could not prepare the debugger: ' + e.message };
  }
  try {
    const session = await startDebug({
      debug: lang.debug, file, root, breakpoints: bps, cwd: path.dirname(file), env: toolEnv(), isWin,
      python: isWin ? 'python' : 'python3', node: 'node', adapter: path.join(helperDir, 'dbg_py.py'),
      javaAdapter: path.join(helperDir, 'DbgJava.java'), tmpDir: os.tmpdir(),
      onProc: (p) => { child = p; }, // so Stop works even while it is still building
      emit: (ev) => send('debug:event', ev),
      onOut: (kind, text) => send('run:data', { kind, text }),
      onExit: (code) => {
        dbgSession = null;
        child = null;
        send('debug:event', { event: 'ended' });
        send('run:exit', code);
      },
    });
    dbgSession = session;
    child = session.proc;
    return { ok: true };
  } catch (e) {
    child = null;
    dbgSession = null;
    return { error: e.message };
  }
});

ipcMain.on('debug:cmd', (_e, name) => {
  if (dbgSession && ['continue', 'next', 'stepIn', 'stepOut'].includes(name)) dbgSession.cmd(name);
});
ipcMain.on('debug:breakpoints', (_e, file, lines) => {
  if (!dbgSession || unsafePath(file) || !Array.isArray(lines)) return;
  dbgSession.setBreakpoints(file, lines.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500));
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

// ---------- GitHub (sign in and publish the open folder) ----------
let github = null;
const gh = () => {
  if (!github) {
    const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } };
    github = createGithub({
      dataDir: app.getPath('userData'),
      encrypt: canEncrypt() ? (t) => safeStorage.encryptString(t).toString('base64') : null,
      decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
      openExternal: (u) => { if (/^https:\/\/github\.com\//.test(u)) shell.openExternal(u); },
    });
  }
  return github;
};
// Errors cross the bridge as plain objects so the page gets a clean message and a short code.
const ghCall = async (fn) => {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, error: e.message || String(e), code: e.code || '' }; }
};
ipcMain.handle('gh:status', () => ghCall(() => gh().status()));
ipcMain.handle('gh:loginStart', (_e, clientId) => ghCall(() => gh().loginStart(clientId)));
ipcMain.handle('gh:loginWait', () => ghCall(() => gh().loginWait()));
ipcMain.handle('gh:loginCancel', () => { if (github) github.loginCancel(); });
ipcMain.handle('gh:setToken', (_e, t) => ghCall(() => gh().setToken(t)));
ipcMain.handle('gh:logout', () => ghCall(() => gh().logout()));
ipcMain.handle('gh:plan', (_e, root) => ghCall(() => gh().plan(root)));
ipcMain.handle('gh:listRepos', () => ghCall(() => gh().listRepos()));
ipcMain.handle('gh:repoExists', (_e, name) => ghCall(() => gh().repoExists(name)));
ipcMain.handle('gh:publish', (_e, opts) => ghCall(() => {
  const o = opts && typeof opts === 'object' ? opts : {};
  return gh().publish(
    { root: o.root, mode: o.mode === 'existing' ? 'existing' : 'new', owner: o.owner, repo: o.repo, isPrivate: !!o.isPrivate, description: o.description, message: o.message, allowExisting: !!o.allowExisting, only: Array.isArray(o.only) ? o.only.filter((x) => typeof x === 'string').slice(0, 5000) : undefined },
    (text) => send('gh:progress', text)
  );
}));
// ----- opening a GitHub project -----
const projectInfo = () => (ghProject ? { owner: ghProject.owner, repo: ghProject.repo, branch: ghProject.branch } : null);
async function leaveProject(force) {
  if (ghProject && ghPending.length) {
    await ghFlush();
    if (ghPending.length && !force) {
      return { error: `Your latest changes have not reached GitHub yet (${ghLastError || 'no connection'}).` };
    }
  }
  ghPending = [];
  clearTimeout(ghTimer);
  return {};
}
ipcMain.handle('gh:openRepo', async (_e, owner, repo) => {
  if (typeof owner !== 'string' || typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
    return { ok: false, error: 'Pick a repository from the list.' };
  }
  const left = await leaveProject(false);
  if (left.error) return { ok: false, error: left.error };
  const root = path.join(projectsDir(), `${owner}__${repo}`);
  const r = await ghCall(() => gh().openRepo({ owner, repo }, root, (text) => send('gh:progress', text)));
  if (!r.ok) return r;
  ghProject = { owner, repo, branch: r.value.branch, root };
  return { ok: true, value: { root, name: `${owner}/${repo}`, project: projectInfo(), count: r.value.count, skipped: r.value.skipped, url: r.value.url } };
});
ipcMain.handle('gh:projectRestore', async (_e, rootDir, proj, local) => {
  try {
    if (!proj || typeof proj.owner !== 'string' || typeof proj.repo !== 'string' || typeof proj.branch !== 'string') return false;
    const root = path.join(projectsDir(), `${proj.owner}__${proj.repo}`);
    if (proj.linked === true && typeof rootDir === 'string' && rootDir) { // a folder on this computer linked to the repository
      await fs.access(rootDir);
      ghProject = { owner: proj.owner, repo: proj.repo, branch: proj.branch, root: rootDir, local: null };
      ghPending = [];
      return true;
    }
    if (path.resolve(rootDir || '') !== path.resolve(root)) return false;
    await fs.access(root);
    ghProject = { owner: proj.owner, repo: proj.repo, branch: proj.branch, root, local: null };
    if (typeof local === 'string' && local) { try { await fs.access(local); ghProject.local = local; } catch { /* folder is gone */ } }
    ghPending = [];
    return true;
  } catch { return false; }
});
ipcMain.handle('gh:projectClear', (_e, force) => leaveProject(!!force).then((r) => { if (!r.error) ghProject = null; return r; }));
// Links a folder from this computer to a GitHub repository, so saving in it also updates GitHub.
ipcMain.handle('gh:projectLink', async (_e, dir, owner, repo) => {
  if (typeof dir !== 'string' || typeof owner !== 'string' || typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return { ok: false, error: 'Unknown repository.' };
  const left = await leaveProject(false);
  if (left.error) return { ok: false, error: left.error };
  const r = await ghCall(() => gh().repoBranch({ owner, repo }));
  if (!r.ok) return r;
  ghProject = { owner, repo, branch: r.value, root: dir, local: null };
  ghPending = [];
  return { ok: true, value: { owner, repo, branch: r.value } };
});
// ----- finding a public project and downloading it into a normal folder -----
const needSignIn = async () => { const s = await gh().status(); return s.signedIn ? null : { ok: false, error: 'Sign in with GitHub first (button at the bottom left).' }; };
ipcMain.handle('pub:search', async (_e, q) => (await needSignIn()) || ghCall(() => gh().searchPublic(q)));
ipcMain.handle('pub:download', async (_e, owner, repo, folderName) => {
  const blocked = await needSignIn();
  if (blocked) return blocked;
  if (typeof owner !== 'string' || typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return { ok: false, error: 'Pick a project from the list.' };
  const name = String(folderName || '').trim();
  if (!name || name.length > 100 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /^\.+$/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) {
    return { ok: false, error: 'That folder name cannot be used. Avoid slashes and these characters: < > : " | ? *' };
  }
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: `Where should the folder "${name}" be put?` });
  if (r.canceled) return { ok: false, canceled: true };
  const dest = path.join(r.filePaths[0], name);
  const out = await ghCall(() => gh().openRepo({ owner, repo }, dest, (t) => send('gh:progress', t), { anon: true }));
  if (!out.ok) return out;
  return { ok: true, value: { dest, count: out.value.count, skipped: out.value.skipped } };
});
ipcMain.handle('gh:projectGet', () => projectInfo());
ipcMain.handle('gh:syncNow', () => ghFlush().then(() => ({ pending: ghPending.length, error: ghLastError })));

// "Save GitHub Projects to computer": keeps a second copy of the open project in a folder, updated on every save.
async function copyInto(dest) {
  await fs.mkdir(dest, { recursive: true });
  await fs.cp(ghProject.root, dest, { recursive: true, force: true });
}
// Asks which folder (the copy goes in <chosen>/<repo>), copies the project there and starts mirroring.
ipcMain.handle('gh:chooseLocal', async () => {
  if (!ghProject) return null;
  await ghFlush();
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: `Where should ${ghProject.repo} be saved on this computer?` });
  if (r.canceled) return null;
  let dest = path.join(r.filePaths[0], ghProject.repo);
  for (let i = 2; ; i++) {
    try { await fs.access(dest); dest = path.join(r.filePaths[0], `${ghProject.repo}-${i}`); } catch { break; }
  }
  await ghMirrorChain;
  await copyInto(dest);
  ghProject.local = dest;
  return { dest };
});
// Starts (a known folder, re-synced) or stops (null) the second copy.
ipcMain.handle('gh:localSet', async (_e, dir) => {
  if (!ghProject) return { ok: false };
  if (!dir) { ghProject.local = null; return { ok: true }; }
  try { await fs.access(dir); await ghMirrorChain; await copyInto(dir); ghProject.local = dir; return { ok: true }; }
  catch { return { ok: false }; }
});
ipcMain.handle('gh:open', (_e, url) => { if (typeof url === 'string' && /^https:\/\/github\.com\//.test(url)) shell.openExternal(url); });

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
  const updater = createUpdater({ app, ipcMain, shell, send, getWin: () => win }); // checks GitHub for a newer release
  const ai = createAI({ app, ipcMain, send, download: dlFile, extractZip: unzipFile }); // optional AI assistant
  // computer stats for the bar at the bottom (CPU use since the last look, memory in use, how full the disk is)
  { const os = require('os'); let last = os.cpus();
    ipcMain.handle('sys:stats', async () => {
      const now = os.cpus(); let idle = 0, total = 0;
      now.forEach((c, i) => { const p = last[i] || c; for (const k of Object.keys(c.times)) { const d = c.times[k] - (p.times[k] || 0); total += d; if (k === 'idle') idle += d; } });
      last = now;
      let disk = null;
      try { const s = await require('fs/promises').statfs(app.getPath('userData')); disk = Math.round((1 - s.bavail / s.blocks) * 100); } catch { /* unknown */ }
      let appCpu = 0, appMB = 0;
      try { for (const m of app.getAppMetrics()) { appCpu += (m.cpu && m.cpu.percentCPUUsage) || 0; appMB += ((m.memory && m.memory.workingSetSize) || 0) / 1024; } } catch { /* optional */ }
      return { cpu: total ? Math.round((1 - idle / total) * 100) : 0, ramGB: (os.totalmem() - os.freemem()) / 1073741824, totalGB: os.totalmem() / 1073741824, disk, appCpu: Math.round(appCpu * 10) / 10, appMB: Math.round(appMB) };
    }); }
  // servers and MCP (tools the AI chat may use)
  let mcpRoot = '';
  ipcMain.on('srv:root', (_e, p) => { mcpRoot = typeof p === 'string' ? p : ''; });
  createVm({ app, ipcMain, send, dialog, shell, getWin: () => win });
  const mcp = createMcp({ app, ipcMain, send, getRoot: () => mcpRoot, github: () => gh() });
  ipcMain.handle('srv:open', (_e, u) => { if (typeof u === 'string' && /^http:\/\/127\.0\.0\.1:\d{4,5}(\/|$)/.test(u)) shell.openExternal(u); });
  const approvals = new Map(); let nextApproval = 1;
  ipcMain.on('mcp:answer', (_e, id, ok) => { const r = approvals.get(id); if (r) { approvals.delete(id); r(!!ok); } });
  mcp.approve = (tool, args) => new Promise((resolve) => {
    const id = nextApproval++; approvals.set(id, resolve);
    send('mcp:approve', { id, server: tool.serverName, tool: tool.name, args: JSON.stringify(args || {}).slice(0, 600) });
    setTimeout(() => { if (approvals.has(id)) { approvals.delete(id); resolve(false); } }, 120000);
  });
  mcpRef = mcp;
  const chatApi = createAiChat({ app, ipcMain, safeStorage, shell, mcp }); // cloud AI accounts and the chat
  mcp.setGate(() => chatApi.hasAccount());
  app.on('before-quit', () => { ai.stopServer(); if (mcpRef) mcpRef.stopAll(); });
  createWindow();   // the window opens first, and the languages load while it starts
  await reloadLanguages();
  firstRunShortcut().catch(() => {});
  win.webContents.once('did-finish-load', () => setTimeout(() => updater.reportFailedUpdate(), 2000));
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
