// Language plugin loading. Pure Node (no Electron) so it can be tested on its own.
const fs = require('fs/promises');
const path = require('path');

const ID_RE = /^[a-z0-9_-]+$/;

// A command is either one string, or an object keyed by platform
// ("win32", "darwin", "linux") with an optional "default".
const isCmd = (v) =>
  typeof v === 'string' ||
  (!!v && typeof v === 'object' && Object.values(v).every((x) => typeof x === 'string'));

function validLang(m) {
  return (
    !!m &&
    typeof m.id === 'string' && ID_RE.test(m.id) &&
    typeof m.name === 'string' &&
    Array.isArray(m.extensions) && m.extensions.length > 0 &&
    m.extensions.every((x) => typeof x === 'string' && /^\.[a-z0-9_+-]+$/.test(x)) &&
    (m.run === undefined || isCmd(m.run)) &&
    (m.check === undefined || isCmd(m.check))
  );
}

function pick(v, platform = process.platform) {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') return v[platform] ?? v.default ?? null;
  return null;
}

// Placeholders: ${file} ${dir} ${name} (file name without extension) ${out} (temp build path) ${exe}
function fill(tpl, vars) {
  return tpl.replace(/\$\{(file|dir|name|out|exe)\}/g, (_, k) => vars[k]);
}

// Later directories override earlier ones with the same id (user languages beat bundled ones).
async function loadLanguages(dirs) {
  const found = new Map();
  for (const dir of dirs) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        const m = JSON.parse(await fs.readFile(path.join(dir, e.name, 'language.json'), 'utf8'));
        if (validLang(m)) found.set(m.id, m);
        else console.warn(`Skipping ${e.name}: invalid language.json`);
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`Skipping ${e.name}: ${err.message}`);
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { validLang, pick, fill, loadLanguages };
