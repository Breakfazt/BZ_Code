// Builds "BZ Code.exe" (Windows x64) with the BZ icon, so the taskbar, Start menu and
// shortcuts show your logo instead of Electron's.
//
// One-time setup:   npm install --save-dev @electron/packager
// Then build with:  node package-app.js
const fs = require('fs');
const path = require('path');

const root = __dirname;
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const installed = (name) => {
  try { return readJson(path.join(root, 'node_modules', name, 'package.json')).version; } catch { return null; }
};

const monaco = installed('monaco-editor');
const electron = installed('electron');
if (!monaco || !electron) {
  console.error('Missing packages. Run these first:\n  npm install --save-dev electron\n  npm install monaco-editor');
  process.exit(1);
}

// Make sure package.json lists what is installed. The packager uses it to keep monaco-editor
// inside the built app and leave out dev-only tools. (Copying a fresh zip over your folder can
// reset package.json, so this repairs it every time.)
const pkgPath = path.join(root, 'package.json');
const pkg = readJson(pkgPath);
pkg.dependencies = { ...pkg.dependencies };
pkg.devDependencies = { ...pkg.devDependencies };
if (!pkg.dependencies['monaco-editor']) pkg.dependencies['monaco-editor'] = '^' + monaco;
if (!pkg.devDependencies.electron) pkg.devDependencies.electron = '^' + electron;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

let mod;
try { mod = require('@electron/packager'); }
catch {
  console.error('The packager is not installed. Run this once, then try again:\n  npm install --save-dev @electron/packager');
  process.exit(1);
}
const packager = mod.packager || mod.default || mod;

packager({
  dir: root,
  name: 'BZ Code',
  platform: 'win32',
  arch: 'x64',
  icon: path.join(root, 'assets', 'icon.ico'),
  out: path.join(root, 'dist'),
  overwrite: true,
  prune: true,
  ignore: [/^\/dist($|\/)/, /^\/package-app\.js$/],
  win32metadata: { ProductName: 'Breakfazt Code', FileDescription: 'Breakfazt Code' },
})
  .then((paths) => console.log('\nBuilt:\n' + paths.join('\n') + '\n\nOpen that folder and run "BZ Code.exe".'))
  .catch((e) => { console.error(e); process.exit(1); });
