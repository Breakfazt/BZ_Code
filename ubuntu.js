// Updating the packages inside Ubuntu (WSL). Runs as root through "wsl -u root", so no password is needed.
// The script is sent through stdin, which avoids every quoting problem between Windows and Linux.
const { spawn } = require('child_process');

function runInUbuntu(wsl, distro, script, { timeout = 120000, onLine } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(wsl, ['-d', distro, '-u', 'root', '--', 'sh', '-s'], { windowsHide: true }); }
    catch (e) { return reject(e); }
    let out = '';
    let buf = '';
    const feed = (d) => {
      const text = d.toString('utf8');
      out = (out + text).slice(-200000);
      if (!onLine) return;
      buf += text;
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop();
      for (const l of lines) if (l.trim()) onLine(l.trim());
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } reject(new Error('Ubuntu took too long to answer.')); }, timeout);
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    p.stdin.on('error', () => { /* it exited early */ });
    p.stdin.end(script);
  });
}

const CHECK = [
  'if ! apt-get update -qq >/dev/null 2>&1; then echo BZ_OFFLINE; exit 0; fi',
  "apt-get -s upgrade 2>/dev/null | awk '/^Inst /{print \"BZ_PKG \" $2}'",
  'echo BZ_DONE',
  '',
].join('\n');

// Lists the packages that have updates. { count, names } on success, { offline: true } when the package lists can't be refreshed.
function parseCheck(out) {
  if (/BZ_OFFLINE/.test(out)) return { offline: true };
  if (!/BZ_DONE/.test(out)) return null;
  const names = [...out.matchAll(/^BZ_PKG (\S+)/gm)].map((m) => m[1]);
  return { count: names.length, names: names.slice(0, 12) };
}

async function checkUpdates(wsl, distro) {
  const r = await runInUbuntu(wsl, distro, CHECK, { timeout: 120000 });
  const parsed = parseCheck(r.out);
  if (!parsed) throw new Error('Could not read the answer from Ubuntu.');
  return parsed;
}

const UPDATE = [
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update -qq 2>&1',
  'apt-get -y upgrade 2>&1',
  'echo "BZ_EXIT $?"',
  '',
].join('\n');

async function updateAll(wsl, distro, onLine) {
  const r = await runInUbuntu(wsl, distro, UPDATE, { timeout: 30 * 60000, onLine: (l) => { if (!/^BZ_EXIT/.test(l)) onLine(l.slice(0, 90)); } });
  const m = /BZ_EXIT (\d+)/.exec(r.out);
  if (!m) throw new Error('Ubuntu stopped before the update finished.');
  if (m[1] !== '0') throw new Error('The update did not finish (apt exited with ' + m[1] + '). Open the Ubuntu terminal and run: sudo apt update && sudo apt upgrade');
}

module.exports = { runInUbuntu, checkUpdates, updateAll, parseCheck };
