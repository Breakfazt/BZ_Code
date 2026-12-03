// Checks GitHub for a newer BZ Code release and, if the person agrees, installs it in place (built Windows app).
//
// How an update works:
//   1. The newest release is looked up (public, no sign-in needed) and compared with this app's version.
//   2. If it is newer, the page shows a window with "Update now" / "Not now".
//   3. "Update now" downloads the release zip, checks it, unpacks it, then starts a tiny helper script and closes BZ Code.
//   4. The helper waits for BZ Code to exit, copies the new files over the old ones, and starts BZ Code again.
// Settings, open files and installed languages live outside the app folder, so they carry over.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { download, extractZip } = require('./toolchains');

const REPO = 'Breakfazt/BZ_Code';
const API = 'https://api.github.com';

// "v1.7.0" -> [1, 7, 0]. Anything that is not a plain version (like a pre-release tag) gives null.
function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(s || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : null;
}
function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// Looks up the newest release. Returns null when there is nothing newer, or when GitHub can't be reached
// (being offline is normal and must never bother the person).
async function checkLatest(current, base = API) {
  let res;
  try {
    res = await fetch(`${base}/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BZ-Code' },
      signal: AbortSignal.timeout(8000),
    });
  } catch { return null; }
  if (!res.ok) return null; // no release yet (404), rate limited, etc.
  let j;
  try { j = await res.json(); } catch { return null; }
  if (!j || j.draft || j.prerelease || !isNewer(j.tag_name, current)) return null;

  const zips = (j.assets || []).filter((a) => a && /\.zip$/i.test(a.name || '') && /^https:\/\//.test(a.browser_download_url || ''));
  const a = zips.find((x) => /^BZ-Code-.*\.zip$/i.test(x.name)) || null; // the built app, not "Source code (zip)"
  const page = typeof j.html_url === 'string' && /^https:\/\/github\.com\//.test(j.html_url) ? j.html_url : `https://github.com/${REPO}/releases`;
  const digest = a && typeof a.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(a.digest) ? a.digest.slice(7) : undefined;
  return {
    version: parseVersion(j.tag_name).join('.'),
    current,
    notes: String(j.body || '').slice(0, 4000),
    page,
    asset: a ? { url: a.browser_download_url, name: a.name, size: a.size || 0, sha256: digest } : null,
  };
}

// Finds the folder that holds "BZ Code.exe" inside an unpacked release (the zip may have one wrapper folder).
function findAppRoot(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'BZ Code.exe'))) return dir;
  if (depth >= 2) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const r = findAppRoot(path.join(dir, e.name), depth + 1);
    if (r) return r;
  }
  return null;
}

// The helper that runs after BZ Code closes. Plain Windows batch, so nothing has to be installed.
function buildScript({ pid, src, dst, exe, work, failFile }) {
  const q = (p) => '"' + String(p).replace(/%/g, '%%') + '"';
  return [
    '@echo off',
    ':wait',
    `tasklist /FI "PID eq ${pid}" /NH 2>NUL | find "${pid}" >NUL`,
    'if not errorlevel 1 (',
    '  timeout /t 1 /nobreak >NUL',
    '  goto wait',
    ')',
    `robocopy ${q(src)} ${q(dst)} /E /R:10 /W:2 /NFL /NDL /NJH /NP > ${q(path.join(work, 'update.log'))} 2>&1`,
    'if %errorlevel% GEQ 8 (',
    `  echo The update could not be copied into the BZ Code folder. > ${q(failFile)}`,
    `  start "" ${q(exe)}`,
    '  exit /b 1',
    ')',
    `start "" ${q(exe)}`,
    'cd /d "%TEMP%"',
    `(goto) 2>nul & rmdir /s /q ${q(work)}`,
    '',
  ].join('\r\n');
}

function createUpdater({ app, ipcMain, shell, send, getWin }) {
  let checking = null;   // the one lookup made per launch
  let found = null;      // what it found
  let installing = false;

  const canInstall = () => app.isPackaged && process.platform === 'win32';
  const failFile = () => path.join(app.getPath('userData'), 'update-failed.txt');

  ipcMain.handle('app:version', () => app.getVersion()); // shown by the page's What's new tour

  ipcMain.handle('update:check', () => {
    if (!checking) checking = checkLatest(app.getVersion()).then((r) => { found = r; return r; }).catch(() => null);
    return checking.then((r) => (r ? { ...r, canInstall: canInstall() && !!r.asset } : null));
  });

  ipcMain.handle('update:openPage', () => {
    if (found) shell.openExternal(found.page);
  });

  ipcMain.handle('update:install', async () => {
    if (!found || !found.asset) return { error: 'There is no update to install.' };
    if (!canInstall()) return { error: 'Updating in place only works in the built app (BZ Code.exe).' };
    if (installing) return { error: 'The update is already being installed.' };
    installing = true;
    const say = (t) => send('update:progress', t);
    try {
      const appDir = path.dirname(process.execPath);
      // Make sure the folder can be changed before spending time on a download (for example Program Files can't).
      const probe = path.join(appDir, '.bz-write-test');
      try { fs.writeFileSync(probe, ''); fs.unlinkSync(probe); }
      catch { throw new Error(`BZ Code can't change files in its own folder (${appDir}). Move the BZ Code folder somewhere like Documents, or update it by hand from the download page.`); }

      const work = path.join(os.tmpdir(), 'bz-code-update');
      fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(path.join(work, 'new'), { recursive: true });

      const zip = path.join(work, 'update.zip');
      const mb = (n) => (n / 1048576).toFixed(0);
      await download(found.asset.url, zip, found.asset.sha256, (got, total) =>
        say(total ? `Downloading ${found.version}… ${mb(got)} MB of ${mb(total)} MB` : `Downloading ${found.version}… ${mb(got)} MB`));
      say('Unpacking the update…');
      await extractZip(zip, path.join(work, 'new'));
      fs.rmSync(zip, { force: true });
      const src = findAppRoot(path.join(work, 'new'));
      if (!src) throw new Error('The downloaded file does not look like a BZ Code release (no BZ Code.exe in it).');

      const exe = process.execPath;
      const script = path.join(work, 'apply.cmd');
      fs.writeFileSync(script, buildScript({ pid: process.pid, src, dst: appDir, exe, work, failFile: failFile() }));
      say('Restarting to finish the update…');
      const p = spawn(process.env.ComSpec || 'cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true });
      p.unref();
      // Close through the normal path, so GitHub projects finish saving first.
      const w = getWin();
      if (w && !w.isDestroyed()) w.close(); else app.quit();
      return { ok: true };
    } catch (e) {
      installing = false;
      return { error: String((e && e.message) || e) };
    }
  });

  // If the last update could not be copied in, say so once (the old version was started again).
  async function reportFailedUpdate() {
    try {
      const text = fs.readFileSync(failFile(), 'utf8').trim();
      fs.unlinkSync(failFile());
      if (text) send('app:notice', 'The last update could not be installed, so you are still on the old version. Try again, or update by hand from the download page.');
    } catch { /* nothing failed */ }
  }

  return { reportFailedUpdate };
}

module.exports = { createUpdater, checkLatest, parseVersion, isNewer, findAppRoot, buildScript };
