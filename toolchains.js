// One-click portable toolchains (Windows x64). Downloads official builds into the app's own
// folder and puts them on PATH only for commands the IDE runs. Nothing is installed system-wide.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');

const UA = { 'User-Agent': 'my-ide', Accept: 'application/json' };
const mb = (n) => (n / 1048576).toFixed(1);

async function getJson(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`${url} returned HTTP ${r.status}`);
  return r.json();
}

function subdirBins(dir, re) {
  try {
    const d = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.isDirectory() && re.test(e.name));
    return d ? [path.join(dir, d.name, 'bin')] : [];
  } catch { return []; }
}

function subdir(dir, re) {
  try {
    const d = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.isDirectory() && re.test(e.name));
    return d ? [path.join(dir, d.name)] : [];
  } catch { return []; }
}

const TOOLCHAINS = [
  {
    // The full python.org build, installed quietly into our own folder (no admin rights, nothing on PATH,
    // no shortcuts). Unlike the small "embeddable" zip it includes tkinter (windows for turtle and graphics.py
    // programs), pip and IDLE.
    id: 'python',
    name: 'Python',
    covers: 'Python (with tkinter and pip)',
    size: '~60 MB',
    check: 'python --version',
    checkExtra: 'python -c "import tkinter"', // a Python without tkinter counts as "not ready" so the picker offers the fix
    install: installPython,
    bins: (dir) => [dir, path.join(dir, 'Scripts')],
  },
  {
    id: 'java',
    name: 'Java',
    covers: 'Java',
    size: '~200 MB',
    check: 'javac -version',
    async resolve() {
      const j = await getJson('https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jdk&os=windows');
      const p = j.map((x) => x.binary && x.binary.package).find((p) => p && /\.zip$/.test(p.name));
      if (!p) throw new Error('Adoptium returned no .zip build');
      return { url: p.link, sha256: p.checksum };
    },
    bins: (dir) => subdirBins(dir, /^jdk/i),
  },
  {
    id: 'mingw',
    name: 'C and C++',
    covers: 'C, C++',
    size: '~300 MB',
    check: 'g++ --version',
    async resolve() {
      const rel = await getJson('https://api.github.com/repos/brechtsanders/winlibs_mingw/releases/latest');
      // gcc-only x86_64 build; the "-llvm-" variants have extra name segments and are excluded.
      const a = (rel.assets || []).find((x) => /^winlibs-x86_64-posix-seh-gcc-[0-9.]+-mingw-w64ucrt-.*\.zip$/.test(x.name));
      if (!a) throw new Error('No matching WinLibs .zip in the latest release');
      const sha = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : undefined;
      return { url: a.browser_download_url, sha256: sha };
    },
    bins: (dir) => [path.join(dir, 'mingw64', 'bin')],
  },
  {
    // Rust has no portable zip, so we run its official installer (rustup) but keep everything
    // inside our folder. Uses the GNU toolchain so it links with the MinGW compiler above and
    // doesn't need Visual Studio build tools.
    id: 'rust',
    name: 'Rust',
    covers: 'Rust',
    size: '~250 MB',
    check: 'rustc --version',
    install: installRust,
    bins: (dir) => [path.join(dir, 'cargo', 'bin')],
    env: (dir) => ({ RUSTUP_HOME: path.join(dir, 'rustup'), CARGO_HOME: path.join(dir, 'cargo') }),
  },
  {
    id: 'go',
    name: 'Go',
    covers: 'Go',
    size: '~80 MB',
    check: 'go version',
    async resolve() {
      const rels = await getJson('https://go.dev/dl/?mode=json');
      const rel = rels.find((r) => r.stable) || rels[0];
      const f = rel.files.find((f) => f.os === 'windows' && f.arch === 'amd64' && f.kind === 'archive');
      if (!f) throw new Error('No Windows zip in the latest Go release');
      return { url: `https://go.dev/dl/${f.filename}`, sha256: f.sha256 };
    },
    bins: (dir) => [path.join(dir, 'go', 'bin')],
  },
  {
    id: 'node',
    name: 'Node.js',
    covers: 'JavaScript, TypeScript',
    size: '~35 MB',
    check: 'node --version',
    async resolve() {
      const list = await getJson('https://nodejs.org/dist/index.json');
      const rel = list.find((r) => r.lts && Array.isArray(r.files) && r.files.includes('win-x64-zip'));
      if (!rel) throw new Error('No Windows zip in the Node.js release list');
      const file = `node-${rel.version}-win-x64.zip`;
      const base = `https://nodejs.org/dist/${rel.version}/`;
      let sha256;
      try {
        const txt = await (await fetch(base + 'SHASUMS256.txt', { headers: { 'User-Agent': 'my-ide' } })).text();
        const line = txt.split('\n').find((l) => l.trim().endsWith(' ' + file));
        if (line) sha256 = line.trim().split(/\s+/)[0];
      } catch { /* checksum is a bonus */ }
      return { url: base + file, sha256 };
    },
    bins: (dir) => subdir(dir, /^node-/),
  },
  {
    id: 'php',
    name: 'PHP',
    covers: 'PHP',
    size: '~30 MB',
    check: 'php --version',
    async resolve() {
      const j = await getJson('https://windows.php.net/downloads/releases/releases.json');
      const keys = Object.keys(j).filter((k) => /^\d+\.\d+$/.test(k))
        .sort((a, b) => { const [a1, a2] = a.split('.').map(Number), [b1, b2] = b.split('.').map(Number); return b1 - a1 || b2 - a2; });
      for (const k of keys) {
        const z = j[k]['nts-vs17-x64'] && j[k]['nts-vs17-x64'].zip;
        if (z && z.path) return { url: 'https://windows.php.net/downloads/releases/' + z.path, sha256: z.sha256 };
      }
      throw new Error('No Windows PHP zip found');
    },
    bins: (dir) => [dir],
  },
  {
    id: 'ruby',
    name: 'Ruby',
    covers: 'Ruby',
    size: '~100 MB',
    check: 'ruby --version',
    async resolve() {
      const rel = await getJson('https://api.github.com/repos/oneclick/rubyinstaller2/releases/latest');
      const a = (rel.assets || []).find((x) => /^rubyinstaller-\d+\.\d+\.\d+-\d+-x64\.7z$/.test(x.name));
      if (!a) throw new Error('No Ruby .7z archive in the latest RubyInstaller release');
      const sha = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : undefined;
      return { url: a.browser_download_url, sha256: sha };
    },
    bins: (dir) => subdirBins(dir, /^rubyinstaller-/),
  },
  {
    id: 'kotlin',
    name: 'Kotlin',
    covers: 'Kotlin (also adds Java)',
    size: '~80 MB',
    needs: ['java'],
    check: 'kotlinc -version',
    async resolve() {
      const rel = await getJson('https://api.github.com/repos/JetBrains/kotlin/releases/latest');
      const a = (rel.assets || []).find((x) => /^kotlin-compiler-[0-9.]+\.zip$/.test(x.name));
      if (!a) throw new Error('No Kotlin compiler zip in the latest release');
      const sha = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : undefined;
      return { url: a.browser_download_url, sha256: sha };
    },
    bins: (dir) => [path.join(dir, 'kotlinc', 'bin')],
  },
  {
    // The .NET SDK is installed with Microsoft's own dotnet-install script, kept inside our folder.
    id: 'dotnet',
    name: 'C# (.NET)',
    covers: 'C#',
    size: '~250 MB',
    check: 'dotnet --version',
    install: installDotnet,
    bins: (dir) => [dir],
    env: (dir) => ({ DOTNET_ROOT: dir, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_CLI_HOME: dir }),
  },
  {
    // Debugger helpers. They are downloaded together with their language (or the first time you press Debug)
    // and are not shown in the picker.
    id: 'delve',
    name: 'Go debugger',
    covers: 'Go debugger',
    size: '~25 MB',
    hidden: true,
    helperFor: 'go',
    check: 'dlv version',
    install: installDelve,
    bins: (dir) => [path.join(dir, 'bin')],
  },
  {
    id: 'netcoredbg',
    name: 'C# debugger',
    covers: 'C# debugger',
    size: '~15 MB',
    hidden: true,
    helperFor: 'dotnet',
    check: 'netcoredbg --version',
    async resolve() {
      const rel = await getJson('https://api.github.com/repos/Samsung/netcoredbg/releases/latest');
      const a = (rel.assets || []).find((x) => /^netcoredbg-win64\.zip$/i.test(x.name));
      if (!a) throw new Error('No Windows build of netcoredbg in the latest release');
      const sha = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : undefined;
      return { url: a.browser_download_url, sha256: sha };
    },
    bins: (dir) => [...subdir(dir, /^netcoredbg/i), dir],
  },
];

// ---------- PATH handling ----------
function toolBinDirs(base) {
  const dirs = [];
  for (const tc of TOOLCHAINS) {
    const dir = path.join(base, tc.id);
    if (fs.existsSync(dir)) dirs.push(...tc.bins(dir).filter((d) => fs.existsSync(d)));
  }
  return dirs;
}

// Returns a copy of env with installed toolchains first on PATH (handles Windows' "Path" casing)
// plus any variables a toolchain needs (Rust needs RUSTUP_HOME and CARGO_HOME to stay set).
function withToolPath(env, base) {
  const dirs = toolBinDirs(base);
  if (!dirs.length) return env;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const out = { ...env, [key]: dirs.join(path.delimiter) + path.delimiter + (env[key] || '') };
  for (const tc of TOOLCHAINS) {
    const dir = path.join(base, tc.id);
    if (tc.env && fs.existsSync(dir)) Object.assign(out, tc.env(dir));
  }
  return out;
}

// ---------- Download / unpack ----------
async function download(url, dest, sha256, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': 'my-ide' } });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  let got = 0;
  let last = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      got += chunk.length;
      const now = Date.now();
      if (now - last > 300) { last = now; onProgress(got, total); }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(dest));
  onProgress(got, total);
  if (sha256 && hash.digest('hex').toLowerCase() !== sha256.toLowerCase()) {
    throw new Error('Checksum mismatch: the download was corrupted or altered.');
  }
}

function extractZip(zip, dest) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    // Windows 10+ ships bsdtar as tar.exe, which can unpack zip files.
    const cmd = win ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'unzip';
    const args = win ? ['-xf', zip, '-C', dest] : ['-q', zip, '-d', dest];
    const p = spawn(cmd, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`Unpack failed (${c}): ${err.slice(0, 300)}`))));
  });
}

// Runs an installer program, streaming its latest output line to report().
function runInstaller(cmd, args, env, report) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env, windowsHide: true });
    let tail = '';
    const onData = (d) => {
      const text = d.toString();
      tail = (tail + text).slice(-2000);
      const line = text.split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean).pop();
      if (line) report(line.slice(0, 90));
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`Installer exited with code ${c}.\n${tail.slice(-400)}`))));
  });
}

// Delve (the Go debugger) is built with Go itself, into our own folder.
async function installDelve(base, report) {
  const dir = path.join(base, 'delve');
  const tmp = dir + '.tmp';
  await fsp.rm(tmp, { recursive: true, force: true });
  try {
    report('Building the Go debugger. This needs a connection to the Go package servers…');
    const env = {
      ...withToolPath(process.env, base),
      GOBIN: path.join(tmp, 'bin'), GOPATH: path.join(tmp, 'gopath'), GOFLAGS: '-modcacherw', GOTOOLCHAIN: 'local',
    };
    await runInstaller('go', ['install', 'github.com/go-delve/delve/cmd/dlv@latest'], env, report);
    await fsp.rm(path.join(tmp, 'gopath'), { recursive: true, force: true }); // build cache, not needed afterwards
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rename(tmp, dir);
    report('Installed');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// Python: run the official installer quietly into our folder, then check that tkinter really works.
const PYTHON_URL = 'https://www.python.org/ftp/python/3.13.15/python-3.13.15-amd64.exe';
async function installPython(base, report) {
  const dir = path.join(base, 'python');
  const exe = path.join(base, '_downloads', 'python-installer.exe');
  await fsp.mkdir(path.dirname(exe), { recursive: true });
  try {
    await download(PYTHON_URL, exe, undefined, (got, total) =>
      report(total ? `Downloading installer\u2026 ${mb(got)} / ${mb(total)} MB` : `Downloading installer\u2026 ${mb(got)} MB`)
    );
    report('Installing Python with tkinter. This takes a minute\u2026');
    await fsp.rm(dir, { recursive: true, force: true }); // an older small Python without tkinter is replaced
    await runInstaller(exe, [
      '/quiet', 'InstallAllUsers=0', `TargetDir=${dir}`, 'Include_tcltk=1', 'Include_pip=1', 'Include_launcher=0',
      'Include_test=0', 'Include_doc=0', 'Include_dev=0', 'PrependPath=0', 'Shortcuts=0', 'AssociateFiles=0', 'CompileAll=0',
    ], process.env, report);
    report('Checking tkinter\u2026');
    await runInstaller(path.join(dir, 'python.exe'), ['-c', 'import tkinter'], process.env, report);
    report('Installed');
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    await fsp.rm(exe, { force: true }).catch(() => {});
  }
}

async function installRust(base, report) {
  const dir = path.join(base, 'rust');
  const exe = path.join(base, '_downloads', 'rustup-init.exe');
  const url = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe';
  await fsp.mkdir(path.dirname(exe), { recursive: true });
  try {
    report('Looking up the installer…');
    // Best effort: verify against the published checksum when it can be read.
    let sha;
    try {
      const r = await fetch(url + '.sha256', { headers: { 'User-Agent': 'my-ide' } });
      const first = (await r.text()).trim().split(/\s+/)[0];
      if (r.ok && /^[0-9a-f]{64}$/i.test(first)) sha = first;
    } catch { /* checksum unavailable; the download itself is still HTTPS */ }
    await download(url, exe, sha, (got, total) =>
      report(total ? `Downloading installer… ${mb(got)} / ${mb(total)} MB` : `Downloading installer… ${mb(got)} MB`)
    );
    report('Installing Rust. This downloads the compiler and takes a few minutes…');
    await fsp.rm(dir, { recursive: true, force: true });
    const env = { ...process.env, RUSTUP_HOME: path.join(dir, 'rustup'), CARGO_HOME: path.join(dir, 'cargo') };
    await runInstaller(
      exe,
      ['-y', '--default-host', 'x86_64-pc-windows-gnu', '--default-toolchain', 'stable', '--profile', 'minimal', '--no-modify-path'],
      env,
      report
    );
    report('Installed');
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    await fsp.rm(exe, { force: true }).catch(() => {});
  }
}

async function installDotnet(base, report) {
  const dir = path.join(base, 'dotnet');
  const script = path.join(base, '_downloads', 'dotnet-install.ps1');
  await fsp.mkdir(path.dirname(script), { recursive: true });
  try {
    report('Downloading the installer script…');
    await download('https://dot.net/v1/dotnet-install.ps1', script, undefined, () => {});
    report('Installing .NET. This downloads the SDK and takes a few minutes…');
    await fsp.rm(dir, { recursive: true, force: true });
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await runInstaller(
      ps,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Channel', 'LTS', '-InstallDir', dir, '-NoPath'],
      { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
      report
    );
    report('Installed');
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    await fsp.rm(script, { force: true }).catch(() => {});
  }
}

async function installToolchain(base, tc, report) {
  const final = path.join(base, tc.id);
  const tmp = final + '.tmp';
  const zip = path.join(base, '_downloads', tc.id + '.zip');
  await fsp.mkdir(path.dirname(zip), { recursive: true });
  await fsp.rm(tmp, { recursive: true, force: true });
  try {
    report('Looking up the latest download…');
    const { url, sha256 } = await tc.resolve();
    await download(url, zip, sha256, (got, total) =>
      report(total ? `Downloading… ${mb(got)} / ${mb(total)} MB` : `Downloading… ${mb(got)} MB`)
    );
    report('Unpacking…');
    await fsp.mkdir(tmp, { recursive: true });
    await extractZip(zip, tmp);
    if (tc.post) await tc.post(tmp);
    await fsp.rm(final, { recursive: true, force: true });
    await fsp.rename(tmp, final);
    report('Installed');
  } finally {
    await fsp.rm(zip, { force: true }).catch(() => {});
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

const assertHttps = (u) => {
  if (typeof u !== 'string' || !u.startsWith('https://')) throw new Error('Refusing a non-HTTPS download');
};

// Installs the chosen toolchains (all of them when ids is omitted), skipping any that already
// work. report(name, text) is called with progress.
async function installAll(base, report, checkOk, ids) {
  let list = TOOLCHAINS;
  if (Array.isArray(ids)) {
    const want = new Set(ids);
    if (want.has('rust')) want.add('mingw'); // Rust links with the MinGW compiler
    for (const t of TOOLCHAINS) if (want.has(t.id) && t.needs) t.needs.forEach((n) => want.add(n)); // e.g. Kotlin needs Java
    for (const t of TOOLCHAINS) if (t.helperFor && want.has(t.helperFor)) want.add(t.id); // debugger that goes with a language
    list = TOOLCHAINS.filter((t) => want.has(t.id));
  }
  const results = [];
  for (const tc of list) {
    const say = (t) => report(tc.name, t);
    try {
      if ((await checkOk(tc.check)) && (!tc.checkExtra || (await checkOk(tc.checkExtra)))) {
        say('Already available');
        results.push({ id: tc.id, name: tc.name, status: 'present' });
        continue;
      }
      if (tc.install) {
        await tc.install(base, say);
      } else {
        const resolve = async () => { const r = await tc.resolve(); assertHttps(r.url); return r; };
        await installToolchain(base, { ...tc, resolve }, say);
      }
      results.push({ id: tc.id, name: tc.name, status: 'installed' });
    } catch (e) {
      say('Failed: ' + e.message);
      results.push({ id: tc.id, name: tc.name, status: 'failed', error: e.message });
    }
  }
  return results;
}

// ---------- Removing a toolchain BZ Code downloaded (frees disk space) ----------
const toolDir = (base, id) => {
  const tc = TOOLCHAINS.find((t) => t.id === id);
  if (!tc) throw new Error('Unknown toolchain.');
  return path.join(base, tc.id);
};
const isInstalledHere = (base, id) => { try { return fs.existsSync(toolDir(base, id)); } catch { return false; } };

async function dirSize(dir, id) {
  let total = 0;
  const stack = [dir, ...(id ? TOOLCHAINS.filter((t) => t.helperFor === id) : []).map((t) => path.join(path.dirname(dir), t.id))];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { total += (await fsp.stat(p)).size; } catch { /* skip */ } }
    }
  }
  return total;
}

// Other downloaded toolchains that stop working if this one goes away.
function dependentsOf(base, id) {
  const out = [];
  for (const t of TOOLCHAINS) {
    const needs = new Set(t.needs || []);
    if (t.id === 'rust') needs.add('mingw');
    if (needs.has(id) && isInstalledHere(base, t.id)) out.push(t.name);
  }
  return out;
}

async function removeToolchain(base, id) {
  const dir = toolDir(base, id);
  if (!fs.existsSync(dir)) throw new Error('That toolchain was not downloaded by BZ Code, so there is nothing here to remove.');
  const dirs = [dir, ...TOOLCHAINS.filter((t) => t.helperFor === id).map((t) => path.join(base, t.id))]; // its debugger goes too
  for (const d of dirs) await fsp.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  if (dirs.some((d) => fs.existsSync(d))) throw new Error('Some files could not be removed. Close anything using them and try again.');
}

module.exports = { isInstalledHere, dirSize, dependentsOf, removeToolchain, TOOLCHAINS, toolBinDirs, withToolPath, download, extractZip, runInstaller, installToolchain, installAll };
