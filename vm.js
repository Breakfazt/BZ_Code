// v2.0 part 5: virtual machines through VirtualBox.
// BZ Code installs VirtualBox for you (Windows), downloads Linux ISO files, and drives VirtualBox's own
// command-line tool (VBoxManage) to create, start, stop and delete VMs, take snapshots and share folders.
// Everything runs without a shell, so nothing the user types can turn into a command.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const isWin = process.platform === 'win32';
const OK_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,48}$/;
const OK_ID = /^[0-9a-f-]{36}$/i;

// Linux systems BZ Code can download. The page looks up the current file name when you press Download.
const DISTROS = [
  { id: 'ubuntu', name: 'Ubuntu Desktop 24.04 LTS', about: 'The friendliest Linux. A full desktop. About 6 GB.', ostype: 'Ubuntu_64',
    dir: 'https://releases.ubuntu.com/noble/', file: /ubuntu-24\.04(?:\.\d+)?-desktop-amd64\.iso/, sums: 'SHA256SUMS' },
  { id: 'ubuntu-server', name: 'Ubuntu Server 24.04 LTS', about: 'No desktop, just a terminal. Small and fast. About 3 GB.', ostype: 'Ubuntu_64',
    dir: 'https://releases.ubuntu.com/noble/', file: /ubuntu-24\.04(?:\.\d+)?-live-server-amd64\.iso/, sums: 'SHA256SUMS' },
  { id: 'debian', name: 'Debian (current stable)', about: 'Rock solid. Downloads the installer, which fetches the rest while installing. About 700 MB.', ostype: 'Debian_64',
    dir: 'https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/', file: /debian-\d+\.\d+\.\d+-amd64-netinst\.iso/, sums: 'SHA256SUMS' },
  { id: 'mint', name: 'Linux Mint (Cinnamon)', about: 'Familiar, Windows-like desktop. About 3 GB.', ostype: 'Ubuntu_64',
    dir: 'https://mirrors.edge.kernel.org/linuxmint/stable/', pickNewestDir: true, file: /linuxmint-\d+(?:\.\d+)?-cinnamon-64bit\.iso/, sums: 'sha256sum.txt' },
];

function createVm({ app, ipcMain, send, dialog, shell, getWin }) {
  const baseDir = () => path.join(app.getPath('userData'), 'vm');
  const isoDir = () => path.join(baseDir(), 'isos');
  const machDir = () => path.join(baseDir(), 'machines');
  const mkdirs = () => { for (const d of [isoDir(), machDir(), path.join(baseDir(), '_downloads')]) fs.mkdirSync(d, { recursive: true }); };

  // ---------- VBoxManage ----------
  function findVBox() {
    const cands = [];
    if (isWin) {
      for (const k of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) if (process.env[k]) cands.push(path.join(process.env[k], 'Oracle', 'VirtualBox', 'VBoxManage.exe'));
    } else cands.push('/usr/bin/VBoxManage', '/usr/local/bin/VBoxManage', '/Applications/VirtualBox.app/Contents/MacOS/VBoxManage');
    for (const c of cands) if (fs.existsSync(c)) return c;
    for (const d of (process.env.PATH || '').split(path.delimiter)) {
      const f = path.join(d, isWin ? 'VBoxManage.exe' : 'VBoxManage');
      if (d && fs.existsSync(f)) return f;
    }
    return null;
  }
  function vb(args, timeout = 60000) {
    const exe = findVBox();
    if (!exe) return Promise.reject(new Error('VirtualBox is not installed yet.'));
    return new Promise((resolve, reject) => {
      execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, out, errOut) => {
        if (err) {
          const t = String(errOut || out || err.message).replace(/\s+/g, ' ').trim();
          reject(new Error(/REGDB_E_CLASSNOTREG/.test(t) ? 'VirtualBox is installed but Windows has not finished setting it up (REGDB_E_CLASSNOTREG). Open the My VMs tab and press Fix it.' : t.slice(0, 400)));
        }
        else resolve(String(out));
      });
    });
  }
  const kv = (text) => { const o = {}; for (const l of text.split(/\r?\n/)) { const m = l.match(/^([^=]+)=(.*)$/); if (m) o[m[1]] = m[2].replace(/^"|"$/g, ''); } return o; };

  async function vmList() {
    const names = [...(await vb(['list', 'vms'])).matchAll(/^"(.*)" \{([0-9a-f-]{36})\}/gim)].map((m) => ({ name: m[1], id: m[2] }));
    const out = [];
    for (const v of names) {
      let info = {};
      try { info = kv(await vb(['showvminfo', v.id, '--machinereadable'])); } catch { /* it may be mid-change */ }
      const state = info.VMState || 'unknown';
      const e = { id: v.id, name: v.name, state, running: state === 'running' || state === 'starting', os: info.ostype || '', ramMB: Number(info.memory) || 0, cpus: Number(info.cpus) || 0 };
      if (e.running) e.live = await live(v.name);
      out.push(e);
    }
    return out;
  }
  // best effort: VirtualBox's own metrics (needs "metrics setup" once per VM)
  const setup = new Set();
  async function live(name) {
    try {
      if (!setup.has(name)) { await vb(['metrics', 'setup', '--period', '2', '--samples', '1', name, 'CPU/Load/User,RAM/Usage/Used'], 15000); setup.add(name); }
      const t = await vb(['metrics', 'query', name, 'CPU/Load/User,RAM/Usage/Used'], 15000);
      const cpu = t.match(/CPU\/Load\/User\s+([\d.]+)%/), ram = t.match(/RAM\/Usage\/Used\s+(\d+)\s*kB/i);
      return { cpu: cpu ? Number(cpu[1]) : null, ramMB: ram ? Math.round(Number(ram[1]) / 1024) : null };
    } catch { return null; }
  }
  async function resolveVm(id) {   // only a VM VirtualBox itself lists can be changed
    if (typeof id !== 'string' || !OK_ID.test(id)) throw new Error('Unknown virtual machine.');
    const list = await vb(['list', 'vms']);
    if (!list.toLowerCase().includes(id.toLowerCase())) throw new Error('That virtual machine is not in VirtualBox any more.');
    return id;
  }

  // ---------- downloads ----------
  async function getText(url) {
    const res = await fetch(url, { headers: { 'User-Agent': 'BZ-Code' } });
    if (!res.ok) throw new Error(`Could not read ${new URL(url).host} (HTTP ${res.status}).`);
    return res.text();
  }
  let ctl = null;   // the running download, so it can be cancelled
  async function download(url, dest, sha256, onProgress) {
    ctl = new AbortController();
    const part = dest + '.part';
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'BZ-Code' }, signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      const hash = crypto.createHash('sha256'); let got = 0, last = 0;
      const meter = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); got += chunk.length; const n = Date.now(); if (n - last > 400) { last = n; onProgress(got, total); } cb(null, chunk); } });
      await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part), { signal: ctl.signal });
      onProgress(got, total);
      if (sha256 && hash.digest('hex').toLowerCase() !== sha256.toLowerCase()) throw new Error('The download was corrupted (checksum mismatch). Try again.');
      fs.renameSync(part, dest);
    } catch (e) {
      try { fs.unlinkSync(part); } catch { /* none */ }
      if (ctl && ctl.signal.aborted) throw new Error('Cancelled.');
      throw e;
    } finally { ctl = null; }
  }
  const sumFor = (text, file) => { for (const l of text.split(/\r?\n/)) { const m = l.match(/^([0-9a-f]{64})\s+\*?(.+)$/i); if (m && m[2].trim() === file) return m[1]; } return null; };
  const pct = (g, t) => (t ? Math.round((g / t) * 100) : null);
  const mb = (n) => (n / 1048576).toFixed(0) + ' MB';

  // ---------- IPC ----------
  const H = {};

  H.status = async () => {
    const exe = findVBox();
    const r = { installed: !!exe, windows: isWin, version: '', vms: [], totalGB: Math.round(os.totalmem() / 1073741824), cores: os.cpus().length, isos: [], isoDir: isoDir(), distros: DISTROS.map((d) => ({ id: d.id, name: d.name, about: d.about })) };
    mkdirs();
    try { r.isos = fs.readdirSync(isoDir()).filter((f) => /\.iso$/i.test(f)).map((f) => ({ name: f, size: fs.statSync(path.join(isoDir(), f)).size })); } catch { /* none */ }
    if (exe) {
      try { r.version = (await vb(['--version'], 15000)).trim().split('r')[0]; } catch { /* the version is optional */ }
      try { r.vms = await vmList(); }
      catch (e) {
        r.error = e.message;
        // the program is there but Windows does not know its parts (a half-finished install, or a restart is still needed)
        if (/REGDB_E_CLASSNOTREG|Failed to create the VirtualBox object|CLSID_VirtualBox|VBoxSVC/i.test(e.message)) { r.broken = true; r.error = 'VirtualBox is installed, but Windows has not finished setting it up (error REGDB_E_CLASSNOTREG).'; }
      }
    }
    return r;
  };

  H.install = async () => {
    if (!isWin) return { ok: false, error: 'On this system, install VirtualBox from virtualbox.org or your package manager, then come back.' };
    if (findVBox()) return { ok: true, already: true };
    try {
      mkdirs();
      const say = (text, p) => send('vm:progress', { kind: 'install', text, pct: p == null ? null : p });
      say('Looking up the newest VirtualBox…');
      const ver = (await getText('https://download.virtualbox.org/virtualbox/LATEST.TXT')).trim();
      if (!/^\d+\.\d+\.\d+$/.test(ver)) throw new Error('Could not read the newest VirtualBox version.');
      const base = `https://download.virtualbox.org/virtualbox/${ver}/`;
      const listing = await getText(base);
      const m = listing.match(/VirtualBox-\d+\.\d+\.\d+-\d+-Win\.exe/);
      if (!m) throw new Error('Could not find the Windows installer for VirtualBox ' + ver + '.');
      let sha = null;
      try { sha = sumFor(await getText(base + 'SHA256SUMS'), m[0]); } catch { /* checksum list is optional */ }
      const exe = path.join(baseDir(), '_downloads', m[0]);
      await download(base + m[0], exe, sha, (g, t) => say(`Downloading VirtualBox ${ver}… ${mb(g)}${t ? ' of ' + mb(t) : ''}`, pct(g, t)));
      say('Installing VirtualBox. Windows will ask for permission. Choose Yes.', null);
      const code = await new Promise((resolve, reject) => {
        const quoted = exe.replace(/'/g, "''");
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `try { $p = Start-Process -FilePath '${quoted}' -ArgumentList '--silent' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`], { windowsHide: true });
        p.on('error', reject); p.on('close', resolve);
      });
      try { fs.unlinkSync(exe); } catch { /* keep it if locked */ }
      if (code === 1223) throw new Error('The permission window was closed, so VirtualBox was not installed. Press Install again and choose Yes.');
      if (code !== 0 && code !== 3010) throw new Error(`The VirtualBox installer stopped with code ${code}.`);
      if (!findVBox()) throw new Error('The installer finished but VirtualBox was not found. Restart BZ Code and try again.');
      return { ok: true, reboot: code === 3010 };
    } catch (e) { return { ok: false, error: e.message }; }
  };

  // re-register VirtualBox's parts with Windows (fixes REGDB_E_CLASSNOTREG), then check again
  H.repair = async () => {
    const exe = findVBox();
    if (!isWin || !exe) return { ok: false, error: 'VirtualBox is not installed.' };
    const dir = path.dirname(exe).replace(/'/g, "''");
    const script = `try { $d='${dir}'; Start-Process -FilePath (Join-Path $d 'VBoxSVC.exe') -ArgumentList '/RegServer' -Wait; Start-Process -FilePath 'regsvr32.exe' -ArgumentList '/s',(Join-Path $d 'VBoxC.dll') -Wait; exit 0 } catch { exit 1 }`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const outer = `try { $p = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-EncodedCommand','${encoded}' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`;
    const code = await new Promise((resolve, reject) => {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', outer], { windowsHide: true });
      p.on('error', reject); p.on('close', resolve);
    });
    if (code === 1223) return { ok: false, error: 'The permission window was closed. Press Fix it again and choose Yes.' };
    try { await vb(['list', 'vms']); return { ok: true }; }
    catch (e) { return { ok: false, error: 'Still not working: ' + e.message + ' Restart your PC, then try again. If it still fails, press Reinstall VirtualBox.' }; }
  };
  // run the VirtualBox installer again in repair mode
  H.reinstall = async () => {
    if (!isWin) return { ok: false, error: 'Reinstall VirtualBox from virtualbox.org.' };
    try {
      mkdirs();
      const say = (text, p) => send('vm:progress', { kind: 'install', text, pct: p == null ? null : p });
      say('Looking up the newest VirtualBox…');
      const ver = (await getText('https://download.virtualbox.org/virtualbox/LATEST.TXT')).trim();
      if (!/^\d+\.\d+\.\d+$/.test(ver)) throw new Error('Could not read the newest VirtualBox version.');
      const base = `https://download.virtualbox.org/virtualbox/${ver}/`;
      const m = (await getText(base)).match(/VirtualBox-\d+\.\d+\.\d+-\d+-Win\.exe/);
      if (!m) throw new Error('Could not find the Windows installer.');
      let sha = null; try { sha = sumFor(await getText(base + 'SHA256SUMS'), m[0]); } catch { /* optional */ }
      const exe = path.join(baseDir(), '_downloads', m[0]);
      await download(base + m[0], exe, sha, (g, t) => say(`Downloading VirtualBox ${ver}… ${mb(g)}${t ? ' of ' + mb(t) : ''}`, pct(g, t)));
      say('Repairing VirtualBox. Windows will ask for permission. Choose Yes.', null);
      const code = await new Promise((resolve, reject) => {
        const quoted = exe.replace(/'/g, "''");
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `try { $p = Start-Process -FilePath '${quoted}' -ArgumentList '--silent','--msiparams','REINSTALL=ALL REINSTALLMODE=vomus' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`], { windowsHide: true });
        p.on('error', reject); p.on('close', resolve);
      });
      try { fs.unlinkSync(exe); } catch { /* keep it if locked */ }
      if (code === 1223) throw new Error('The permission window was closed. Press Reinstall VirtualBox again and choose Yes.');
      if (code !== 0 && code !== 3010) throw new Error(`The installer stopped with code ${code}.`);
      return { ok: true, reboot: code === 3010 };
    } catch (e) { return { ok: false, error: e.message }; }
  };

  H.isoGet = async (id) => {
    const d = DISTROS.find((x) => x.id === id);
    if (!d) return { ok: false, error: 'Unknown system.' };
    try {
      mkdirs();
      const say = (text, p) => send('vm:progress', { kind: 'iso', id, text, pct: p == null ? null : p });
      say('Finding the current download…');
      let dir = d.dir;
      if (d.pickNewestDir) {
        const vers = [...(await getText(dir)).matchAll(/href="(\d+(?:\.\d+)?)\/"/g)].map((m) => m[1]).sort((a, b) => parseFloat(b) - parseFloat(a));
        if (!vers.length) throw new Error('Could not find the newest version.');
        dir += vers[0] + '/';
      }
      const m = (await getText(dir)).match(d.file);
      if (!m) throw new Error('Could not find the file on the download server. Use the Get it yourself link instead.');
      const file = m[0];
      const dest = path.join(isoDir(), file);
      if (fs.existsSync(dest)) return { ok: true, file, already: true };
      let sha = null;
      try { sha = sumFor(await getText(dir + d.sums), file); } catch { /* optional */ }
      await download(dir + file, dest, sha, (g, t) => say(`Downloading ${d.name}… ${mb(g)}${t ? ' of ' + mb(t) : ''}`, pct(g, t)));
      return { ok: true, file };
    } catch (e) { return { ok: false, error: e.message }; }
  };
  H.isoCancel = async () => { if (ctl) ctl.abort(); return { ok: true }; };
  H.isoDelete = async (name) => {
    if (typeof name !== 'string' || path.basename(name) !== name || !/\.iso$/i.test(name)) return { ok: false, error: 'Not an ISO file.' };
    try { fs.unlinkSync(path.join(isoDir(), name)); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  };
  H.pickIso = async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Choose an ISO file', properties: ['openFile'], filters: [{ name: 'ISO disc image', extensions: ['iso'] }] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  };
  H.pickFolder = async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Choose a folder to share with the VM', properties: ['openDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  };
  const PAGES = { windows11: 'https://www.microsoft.com/software-download/windows11', windows10: 'https://www.microsoft.com/software-download/windows10', virtualbox: 'https://www.virtualbox.org/wiki/Downloads', ubuntu: 'https://ubuntu.com/download/desktop', debian: 'https://www.debian.org/distrib/', mint: 'https://linuxmint.com/download.php', fedora: 'https://fedoraproject.org/workstation/download' };
  H.openPage = async (k) => { if (PAGES[k]) { await shell.openExternal(PAGES[k]); return { ok: true }; } return { ok: false }; };
  H.openManager = async () => {
    const exe = findVBox(); if (!exe) return { ok: false, error: 'VirtualBox is not installed.' };
    const gui = path.join(path.dirname(exe), isWin ? 'VirtualBox.exe' : 'VirtualBox');
    try { spawn(gui, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  };

  const step = async (fn) => { try { const r = await fn(); return { ok: true, ...(r || {}) }; } catch (e) { return { ok: false, error: e.message }; } };

  H.create = (o) => step(async () => {
    o = o || {};
    if (!findVBox()) throw new Error('Install VirtualBox first.');
    const name = String(o.name || '').trim();
    if (!OK_NAME.test(name)) throw new Error('Give the VM a name using letters, numbers, spaces, dots or dashes.');
    if ((await vb(['list', 'vms'])).toLowerCase().includes(`"${name.toLowerCase()}"`)) throw new Error('A VM with that name already exists.');
    const types = { ubuntu: 'Ubuntu_64', debian: 'Debian_64', otherlinux: 'Linux_64', windows11: 'Windows11_64', windows10: 'Windows10_64' };
    const ostype = types[o.os]; if (!ostype) throw new Error('Pick the operating system.');
    const win = /^windows/.test(o.os);
    const iso = String(o.iso || '');
    if (!/\.iso$/i.test(iso) || !fs.existsSync(iso)) throw new Error('Pick an ISO file for the installer.');
    const cap = Math.max(1024, Math.floor((os.totalmem() / 1048576) * 0.75));
    const ram = Math.min(cap, Math.max(1024, Math.round(Number(o.ramMB) || 2048)));
    const cpus = Math.min(os.cpus().length, Math.max(1, Math.round(Number(o.cpus) || 2)));
    const disk = Math.min(2000, Math.max(8, Math.round(Number(o.diskGB) || 25)));
    mkdirs();
    await vb(['createvm', '--name', name, '--ostype', ostype, '--register', '--basefolder', machDir()]);
    try {
      const mod = ['modifyvm', name, '--memory', String(ram), '--cpus', String(cpus), '--vram', '128', '--graphicscontroller', win ? 'vboxsvga' : 'vmsvga', '--nic1', 'nat', '--ioapic', 'on', '--boot1', 'dvd', '--boot2', 'disk', '--boot3', 'none', '--boot4', 'none'];
      if (o.os === 'windows11') mod.push('--firmware', 'efi', '--tpm-type', '2.0');
      await vb(mod);
      try { await vb(['modifyvm', name, '--clipboard-mode', 'bidirectional']); } catch { /* optional */ }
      const vdi = path.join(machDir(), name, name + '.vdi');
      await vb(['createmedium', 'disk', '--filename', vdi, '--size', String(disk * 1024), '--format', 'VDI'], 120000);
      await vb(['storagectl', name, '--name', 'SATA', '--add', 'sata', '--controller', 'IntelAhci']);
      await vb(['storageattach', name, '--storagectl', 'SATA', '--port', '0', '--device', '0', '--type', 'hdd', '--medium', vdi]);
      await vb(['storagectl', name, '--name', 'IDE', '--add', 'ide']);
      await vb(['storageattach', name, '--storagectl', 'IDE', '--port', '0', '--device', '0', '--type', 'dvddrive', '--medium', iso]);
    } catch (e) {
      try { await vb(['unregistervm', name, '--delete'], 60000); } catch { /* nothing to clean */ }
      throw e;
    }
    return { name };
  });

  H.start = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    await vb(['startvm', id, '--type', o.mode === 'hidden' ? 'headless' : 'gui'], 90000);
  });
  H.stop = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    await vb(['controlvm', id, o.how === 'off' ? 'poweroff' : 'acpipowerbutton'], 30000);
  });
  H.delete = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    const info = kv(await vb(['showvminfo', id, '--machinereadable']));
    if (info.VMState && info.VMState !== 'poweroff' && info.VMState !== 'aborted' && info.VMState !== 'saved') throw new Error('Stop the VM before deleting it.');
    await vb(['unregistervm', id, '--delete'], 120000);
  });

  const snapName = (n) => { n = String(n || '').trim(); if (!OK_NAME.test(n)) throw new Error('Give the snapshot a name using letters, numbers, spaces, dots or dashes.'); return n; };
  H.snaps = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    let out = '';
    try { out = await vb(['snapshot', id, 'list', '--machinereadable']); } catch { return { list: [] }; }
    const names = [...out.matchAll(/^SnapshotName(?:-[\d-]+)?="(.*)"$/gm)].map((m) => m[1]);
    const cur = (out.match(/^CurrentSnapshotName="(.*)"$/m) || [])[1] || '';
    return { list: names, current: cur };
  });
  H.snapTake = (o) => step(async () => { const id = await resolveVm(o && o.id); await vb(['snapshot', id, 'take', snapName(o.name)], 300000); });
  H.snapRestore = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    const info = kv(await vb(['showvminfo', id, '--machinereadable']));
    if (info.VMState === 'running') throw new Error('Stop the VM before going back to a snapshot.');
    await vb(['snapshot', id, 'restore', snapName(o.name)], 300000);
  });
  H.snapDelete = (o) => step(async () => { const id = await resolveVm(o && o.id); await vb(['snapshot', id, 'delete', snapName(o.name)], 300000); });

  H.shares = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    const info = kv(await vb(['showvminfo', id, '--machinereadable']));
    const list = [];
    for (let i = 1; info['SharedFolderNameMachineMapping' + i] != null; i++) list.push({ name: info['SharedFolderNameMachineMapping' + i], path: info['SharedFolderPathMachineMapping' + i] || '' });
    return { list };
  });
  H.shareAdd = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    const name = String(o.name || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/.test(name)) throw new Error('Give the share a short name using letters, numbers, dashes or underscores.');
    const p = String(o.path || '');
    if (!path.isAbsolute(p) || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error('Pick a folder that exists on this computer.');
    const running = kv(await vb(['showvminfo', id, '--machinereadable'])).VMState === 'running';
    await vb(['sharedfolder', 'add', id, '--name', name, '--hostpath', p, '--automount'].concat(running ? ['--transient'] : []));
  });
  H.shareRemove = (o) => step(async () => {
    const id = await resolveVm(o && o.id);
    const name = String(o.name || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/.test(name)) throw new Error('Unknown share.');
    const running = kv(await vb(['showvminfo', id, '--machinereadable'])).VMState === 'running';
    try { await vb(['sharedfolder', 'remove', id, '--name', name].concat(running ? ['--transient'] : [])); }
    catch (e) { if (running) await vb(['sharedfolder', 'remove', id, '--name', name]); else throw e; }
  });

  ipcMain.handle('vm:call', async (_e, name, arg) => {
    if (!Object.prototype.hasOwnProperty.call(H, name)) return { ok: false, error: 'Unknown VM action.' };
    try { return await H[name](arg); } catch (e) { return { ok: false, error: e.message }; }
  });
  return { DISTROS };
}

module.exports = { createVm };
