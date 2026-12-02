const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Files dragged in from outside the app: remember their paths when the drop happens (the page itself cannot read them).
let droppedPaths = [];
document.addEventListener('drop', (e) => {
  const files = e.dataTransfer && e.dataTransfer.files;
  droppedPaths = [];
  if (!files || !files.length) return;
  for (const f of files) {
    let p = '';
    try { p = webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(f) : (f.path || ''); } catch { p = f.path || ''; }
    if (p) droppedPaths.push(p);
  }
}, true);

contextBridge.exposeInMainWorld('api', {
  takeDroppedPaths: () => { const r = droppedPaths; droppedPaths = []; return r; },
  dropInfo: (dest, paths) => ipcRenderer.invoke('fs:dropInfo', dest, paths),
  dropImport: (dest, items) => ipcRenderer.invoke('fs:dropImport', dest, items),
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  readdir: (dir) => ipcRenderer.invoke('fs:readdir', dir),
  readFile: (file) => ipcRenderer.invoke('fs:readFile', file),
  writeFile: (file, content) => ipcRenderer.invoke('fs:writeFile', file, content),
  scanProject: (root) => ipcRenderer.invoke('index:scan', root),
  indexFile: (file) => ipcRenderer.invoke('index:file', file),
  termShells: () => ipcRenderer.invoke('term:shells'),
  termCreate: (opts) => ipcRenderer.invoke('term:create', opts),
  termWrite: (id, data) => ipcRenderer.send('term:write', id, data),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
  termKill: (id) => ipcRenderer.invoke('term:kill', id),
  onTermData: (cb) => ipcRenderer.on('term:data', (_e, p) => cb(p)),
  onTermExit: (cb) => ipcRenderer.on('term:exit', (_e, p) => cb(p)),
  loadSession: () => ipcRenderer.invoke('session:load'),
  saveSession: (data) => ipcRenderer.invoke('session:save', data),
  createFile: (file) => ipcRenderer.invoke('fs:createFile', file),
  createFolder: (dir) => ipcRenderer.invoke('fs:createFolder', dir),
  renameFile: (file, name) => ipcRenderer.invoke('fs:rename', file, name),
  moveFile: (file, destDir) => ipcRenderer.invoke('fs:move', file, destDir),
  deleteFile: (file) => ipcRenderer.invoke('fs:delete', file),
  revealFile: (file) => ipcRenderer.invoke('fs:reveal', file),
  searchFiles: (root, query, caseSensitive) => ipcRenderer.invoke('search:files', root, query, caseSensitive),
  onClosing: (cb) => ipcRenderer.on('app:closing', () => cb()),
  askUnsaved: (names) => ipcRenderer.invoke('app:askUnsaved', names),
  closeNow: () => ipcRenderer.send('app:closeNow'),
  ghStatus: () => ipcRenderer.invoke('gh:status'),
  ghLoginStart: (clientId) => ipcRenderer.invoke('gh:loginStart', clientId),
  ghLoginWait: () => ipcRenderer.invoke('gh:loginWait'),
  ghLoginCancel: () => ipcRenderer.invoke('gh:loginCancel'),
  ghSetToken: (token) => ipcRenderer.invoke('gh:setToken', token),
  ghLogout: () => ipcRenderer.invoke('gh:logout'),
  ghPlan: (root) => ipcRenderer.invoke('gh:plan', root),
  ghRepoExists: (name) => ipcRenderer.invoke('gh:repoExists', name),
  ghListRepos: () => ipcRenderer.invoke('gh:listRepos'),
  ghPublish: (opts) => ipcRenderer.invoke('gh:publish', opts),
  ghOpenRepo: (owner, repo) => ipcRenderer.invoke('gh:openRepo', owner, repo),
  ghProjectRestore: (root, proj, local) => ipcRenderer.invoke('gh:projectRestore', root, proj, local),
  ghProjectLink: (dir, owner, repo) => ipcRenderer.invoke('gh:projectLink', dir, owner, repo),
  pubSearch: (q) => ipcRenderer.invoke('pub:search', q),
  pubDownload: (owner, repo, name) => ipcRenderer.invoke('pub:download', owner, repo, name),
  ghProjectClear: (force) => ipcRenderer.invoke('gh:projectClear', force),
  ghProjectGet: () => ipcRenderer.invoke('gh:projectGet'),
  ghChooseLocal: () => ipcRenderer.invoke('gh:chooseLocal'),
  ghLocalSet: (dir) => ipcRenderer.invoke('gh:localSet', dir),
  onGhProgress: (cb) => ipcRenderer.on('gh:progress', (_e, t) => cb(t)),
  onGhSync: (cb) => ipcRenderer.on('gh:sync', (_e, p) => cb(p)),
  ghOpen: (url) => ipcRenderer.invoke('gh:open', url),
  run: (file) => ipcRenderer.invoke('run:start', file),
  stop: () => ipcRenderer.invoke('run:stop'),
  sendStdin: (text) => ipcRenderer.send('run:stdin', text),
  onRunData: (cb) => ipcRenderer.on('run:data', (_e, p) => cb(p)),
  onRunExit: (cb) => ipcRenderer.on('run:exit', (_e, code) => cb(code)),
  listLanguages: () => ipcRenderer.invoke('lang:list'),
  installLanguage: () => ipcRenderer.invoke('lang:install'),
  openLanguagesFolder: () => ipcRenderer.invoke('lang:openFolder'),
  listToolchains: () => ipcRenderer.invoke('tools:list'),
  makeShortcut: () => ipcRenderer.invoke('app:makeShortcut'),
  onNotice: (cb) => ipcRenderer.on('app:notice', (_e, msg) => cb(msg)),
  debugStart: (file, root, bps) => ipcRenderer.invoke('debug:start', file, root, bps),
  debugCmd: (name) => ipcRenderer.send('debug:cmd', name),
  debugBreakpoints: (file, lines) => ipcRenderer.send('debug:breakpoints', file, lines),
  onDebugEvent: (cb) => ipcRenderer.on('debug:event', (_e, p) => cb(p)),
  toolchainInfo: (id) => ipcRenderer.invoke('tools:info', id),
  removeToolchain: (id) => ipcRenderer.invoke('tools:remove', id),
  installToolchains: (ids) => ipcRenderer.invoke('tools:install', ids),
  onToolProgress: (cb) => ipcRenderer.on('tools:progress', (_e, p) => cb(p)),
});
