// A small name box (window.prompt does not exist in Electron).
let nameResolve = null;
function askName(title, initial, selectEnd, err) {
  return new Promise((resolve) => {
    nameResolve = resolve;
    $('#name-title').textContent = title;
    $('#name-err').textContent = err || '';
    const inp = $('#name-input');
    inp.value = initial;
    $('#name-modal').hidden = false;
    inp.focus();
    inp.setSelectionRange(0, selectEnd == null ? initial.length : selectEnd);
  });
}
function finishName(v) {
  $('#name-modal').hidden = true;
  const r = nameResolve;
  nameResolve = null;
  if (r) r(v);
}
$('#name-ok').addEventListener('click', () => finishName($('#name-input').value));
$('#name-cancel').addEventListener('click', () => finishName(null));
$('#name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') finishName(e.target.value);
  else if (e.key === 'Escape') finishName(null);
});

// After a rename: tabs that were open under the old path now point at the new one.
function moveOpenFiles(oldP, newP) {
  const entries = [...openFiles];
  openFiles.clear();
  let newActive = active;
  for (const [p, f] of entries) {
    if (!under(p, oldP)) { openFiles.set(p, f); continue; }
    const np = newP + p.slice(oldP.length);
    const text = f.model.getValue();
    const wasDirty = f.dirty;
    const lines = bpLines(p);
    clearRunErrors(p);
    clearTimeout(f.timer);
    f.model.dispose();
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.file(np));
    applyLanguage(model, np);
    const entry = makeEntry(model, np);
    if (wasDirty) { entry.savedVer = -1; entry.dirty = true; } // keep unsaved changes marked as unsaved
    openFiles.set(np, entry);
    setBpLines(np, lines);
    if (active === p) newActive = np;
  }
  active = newActive;
  if (active && openFiles.has(active)) editor.setModel(openFiles.get(active).model);
}

function closeOpenUnder(base) {
  for (const [p, f] of [...openFiles]) {
    if (!under(p, base)) continue;
    clearRunErrors(p);
    clearTimeout(f.timer);
    f.model.dispose();
    openFiles.delete(p);
  }
  if (active && !openFiles.has(active)) {
    active = [...openFiles.keys()].pop() || null;
    editor.setModel(active ? openFiles.get(active).model : null);
  }
  renderTabs();
}

async function renameItem(p, isDir) {
  const oldName = baseName(p);
  const dot = oldName.lastIndexOf('.');
  let initial = oldName;
  let err = '';
  for (;;) {
    const name = await askName(isDir ? 'Rename folder' : 'Rename file', initial, !isDir && dot > 0 ? dot : null, err);
    if (name === null || name.trim() === oldName) return;
    try {
      const np = await api.renameFile(p, name);
      moveOpenFiles(p, np);
      const remap = (x) => (under(x, p) ? np + x.slice(p.length) : x);
      const exp = [...expanded].map(remap);
      expanded.clear();
      exp.forEach((x) => expanded.add(x));
      selectedDir = remap(selectedDir);
      renderTabs();
      await refreshTree();
      setStatus(`Renamed to ${baseName(np)}`);
      return;
    } catch (e) {
      err = cleanErr(e);
      initial = name;
    }
  }
}

async function deleteItem(p, isDir) {
  const name = baseName(p);
  if (!confirm(`Move "${name}"${isDir ? ' and everything in it' : ''} to the Recycle Bin?`)) return;
  try { await api.deleteFile(p); }
  catch (e) { return setStatus('Could not delete: ' + cleanErr(e)); }
  closeOpenUnder(p);
  for (const x of [...expanded]) if (under(x, p)) expanded.delete(x);
  if (under(selectedDir, p)) selectedDir = rootDir;
  await refreshTree();
  setStatus(`Moved "${name}" to the Recycle Bin`);
}

// ---------- Find in files ----------
let searchSeq = 0;
function showSearch() {
  if (!rootDir) return setStatus('Open a folder first.');
  const inp = $('#search-input');
  if (editor) {
    const sel = editor.getSelection();
    const m = editor.getModel();
    if (m && sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber) inp.value = m.getValueInRange(sel);
  }
  $('#search-modal').hidden = false;
  inp.focus();
  inp.select();
}
function closeSearch() { $('#search-modal').hidden = true; if (editor) editor.focus(); }

async function openAt(m) {
  closeSearch();
  await openFile(m.path);
  const f = openFiles.get(m.path);
  if (!f || !editor) return;
  editor.setSelection(new monaco.Range(m.line, m.col, m.line, m.col + m.len));
  editor.revealLineInCenter(m.line);
  editor.focus();
}

async function runSearch() {
  const q = $('#search-input').value;
  const box = $('#search-results');
  const st = $('#search-status');
  if (!q) { box.replaceChildren(); st.textContent = ''; return; }
  if (!rootDir) { st.textContent = 'Open a folder first.'; return; }
  const cs = $('#search-cs').checked;
  const seq = ++searchSeq;
  st.textContent = 'Searching…';
  let r;
  try { r = await api.searchFiles(rootDir, q, cs); }
  catch { st.textContent = 'The search failed.'; return; }
  if (seq !== searchSeq) return; // a newer search replaced this one
  box.replaceChildren();
  const byFile = new Map();
  for (const m of r.results) {
    if (!byFile.has(m.path)) byFile.set(m.path, []);
    byFile.get(m.path).push(m);
  }
  for (const [p, list] of byFile) {
    const h = document.createElement('div');
    h.className = 'sr-file';
    h.append(fileBadge(baseName(p)), `${p.slice(rootDir.length + 1)}  (${list.length})`);
    box.appendChild(h);
    for (const m of list) {
      const row = document.createElement('div');
      row.className = 'sr-line';
      const n = document.createElement('span');
      n.className = 'sr-n';
      n.textContent = m.line;
      const t = document.createElement('span');
      t.className = 'sr-t';
      const at = cs ? m.text.indexOf(q) : m.text.toLowerCase().indexOf(q.toLowerCase());
      if (at >= 0) {
        const mk = document.createElement('mark');
        mk.textContent = m.text.slice(at, at + q.length);
        t.append(m.text.slice(0, at), mk, m.text.slice(at + q.length));
      } else t.textContent = m.text;
      row.append(n, t);
      row.addEventListener('click', () => openAt(m));
      box.appendChild(row);
    }
  }
  const total = r.results.length;
  st.textContent = total
    ? `${total} match${total === 1 ? '' : 'es'} in ${byFile.size} file${byFile.size === 1 ? '' : 's'}${r.truncated ? ' (stopped early, try a more specific search)' : ''}. Searches saved files.`
    : 'No matches.';
}
$('#btn-search').addEventListener('click', showSearch);
$('#search-go').addEventListener('click', runSearch);
$('#search-close').addEventListener('click', closeSearch);
$('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
$('#search-cs').addEventListener('change', runSearch);
$('#search-modal').addEventListener('click', (e) => { if (e.target.id === 'search-modal') closeSearch(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#search-modal').hidden) closeSearch(); });

// ---------- GitHub: sign in and publish the open folder ----------
let ghBusy = false;
let pbBusy = false;
let ghRepoUrl = '';

function ghStatus(text, bad) {
  const el = $('#gh-status');
  el.textContent = text || '';
  el.classList.toggle('bad', !!bad);
}
const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const ghRepoName = () => baseName(rootDir || '').replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]/g, '');

// Shows only the buttons that make sense right now.
function ghButtons({ signin, cancel, check, publish, open }) {
  $('#gh-signin').hidden = !signin;
  $('#gh-cancel-login').hidden = !cancel;
  $('#gh-check').hidden = !check;
  $('#gh-publish').hidden = !publish;
  $('#gh-open-repo').hidden = !open;
}

// Which files will be sent: everything in the plan, unless the user picks fewer.
let ghPlanData = null;
let ghSel = new Set();
function ghUpdatePlanText() {
  const p = ghPlanData;
  const txt = $('#gh-files-text');
  if (!p) { txt.textContent = ''; return; }
  const n = p.files.length, k = ghSel.size;
  let bytes = 0;
  for (const f of p.files) if (ghSel.has(f.rel)) bytes += f.size;
  const s = (x) => (x === 1 ? '' : 's');
  if (!n) txt.textContent = 'There is nothing to upload in this folder.';
  else if (k === n) txt.textContent = `${n} file${s(n)} (${fmtSize(bytes)}) will be uploaded from "${baseName(rootDir)}".`;
  else if (k === 0) txt.textContent = 'No files selected.';
  else txt.textContent = `${k} of ${n} file${s(n)} (${fmtSize(bytes)}) selected from "${baseName(rootDir)}".`;
  $('#gh-publish').disabled = k === 0;
}
async function ghShowPlan() {
  const notes = $('#gh-notes');
  notes.replaceChildren();
  ghPlanData = null; ghSel = new Set();
  ghUpdatePlanText();
  $('#gh-plan').hidden = true;
  if (!rootDir) return;
  const r = await api.ghPlan(rootDir);
  if (!r.ok) { ghStatus(r.error, true); return; }
  const p = r.value;
  ghPlanData = p;
  ghSel = new Set(p.files.map((f) => f.rel));
  $('#gh-plan').hidden = false;
  const add = (text, cls) => { const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = text; notes.appendChild(d); };
  if (p.skippedDirs.length) add('Left out: ' + p.skippedDirs.join(', ') + ' (build and package folders).');
  if (p.secrets.length) add('Left out because they look private: ' + p.secrets.slice(0, 8).join(', ') + (p.secrets.length > 8 ? ` and ${p.secrets.length - 8} more` : '') + '.', 'warn');
  if (p.tooBig.length) add('Too big to upload (over 25 MB): ' + p.tooBig.slice(0, 5).join(', ') + '.', 'warn');
  if (p.tooMany) add('This folder is very large, so only the first part will be uploaded (limit: 1000 files or 200 MB).', 'warn');
  ghUpdatePlanText();
  $('#gh-files-btn').disabled = !p.files.length;
}

// The smaller window with a check box for every file.
function ghPickerCount() {
  const n = ghPlanData ? ghPlanData.files.length : 0;
  $('#gh-files-count').textContent = `${ghSel.size} of ${n} selected`;
}
function ghOpenPicker() {
  if (!ghPlanData || !ghPlanData.files.length) return;
  const list = $('#gh-files-list');
  list.replaceChildren();
  for (const f of ghPlanData.files) {
    const row = document.createElement('label');
    row.className = 'gh-file';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = ghSel.has(f.rel);
    cb.addEventListener('change', () => { if (cb.checked) ghSel.add(f.rel); else ghSel.delete(f.rel); ghPickerCount(); });
    const name = document.createElement('span');
    name.className = 'gh-fname';
    name.textContent = f.rel;
    name.title = f.rel;
    const size = document.createElement('span');
    size.className = 'gh-fsize';
    size.textContent = fmtSize(f.size);
    row.append(cb, name, size);
    list.appendChild(row);
  }
  ghPickerCount();
  $('#gh-files').hidden = false;
  list.scrollTop = 0;
}
function ghClosePicker() {
  $('#gh-files').hidden = true;
  ghUpdatePlanText();
}
function ghSetAll(on) {
  ghSel = on ? new Set(ghPlanData.files.map((f) => f.rel)) : new Set();
  document.querySelectorAll('#gh-files-list input').forEach((c) => { c.checked = on; });
  ghPickerCount();
}
$('#gh-files-btn').addEventListener('click', ghOpenPicker);
$('#gh-sel-all').addEventListener('click', (e) => { e.preventDefault(); ghSetAll(true); });
$('#gh-sel-none').addEventListener('click', (e) => { e.preventDefault(); ghSetAll(false); });
$('#gh-send-all').addEventListener('click', () => { ghSetAll(true); ghClosePicker(); });
$('#gh-files-done').addEventListener('click', ghClosePicker);
$('#gh-files').addEventListener('click', (e) => { if (e.target.id === 'gh-files') ghClosePicker(); });
// Capture phase, so Esc closes just the small window and not the GitHub window behind it.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#gh-files').hidden) { e.stopImmediatePropagation(); ghClosePicker(); }
}, true);

const ghMode = () => (document.querySelector('input[name="gh-mode"]:checked') || {}).value || 'new';
let ghRepos = null;

async function ghLoadRepos(force) {
  const pick = $('#gh-pick');
  if (ghRepos && !force) return;
  pick.replaceChildren();
  const wait = document.createElement('option');
  wait.textContent = 'Loading your repositories…';
  pick.appendChild(wait);
  const r = await api.ghListRepos();
  pick.replaceChildren();
  if (!r.ok) { ghStatus(r.error, true); ghRepos = null; return; }
  ghRepos = r.value;
  if (!ghRepos.length) { const o = document.createElement('option'); o.textContent = 'No repositories found'; pick.appendChild(o); return; }
  for (const x of ghRepos) {
    const o = document.createElement('option');
    o.value = x.fullName;
    o.textContent = x.fullName + (x.isPrivate ? '  (private)' : '');
    pick.appendChild(o);
  }
  // Pre-select the repo that matches the folder name, if there is one.
  const guess = ghRepos.find((x) => x.name.toLowerCase() === ghRepoName().toLowerCase());
  if (guess) pick.value = guess.fullName;
}

function ghApplyMode() {
  const ex = ghMode() === 'existing';
  $('#gh-new-fields').hidden = ex;
  $('#gh-existing-fields').hidden = !ex;
  $('#gh-publish').textContent = ex ? 'Add to repository' : 'Publish';
  if (ex) ghLoadRepos(false);
}
document.querySelectorAll('input[name="gh-mode"]').forEach((r) => r.addEventListener('change', () => { ghStatus(''); ghApplyMode(); }));
$('#gh-reload').addEventListener('click', (e) => { e.preventDefault(); ghLoadRepos(true); });

// Account button at the bottom of the file list.
let acctSignedIn = false;
function updateAccount(st) {
  acctSignedIn = !!(st && st.signedIn);
  const btn = $('#acct-btn'), pfp = $('#acct-pfp');
  btn.classList.toggle('signed-in', acctSignedIn);
  $('#acct-name').textContent = acctSignedIn ? (st.login || 'GitHub') : 'Sign in with GitHub';
  btn.title = acctSignedIn ? 'Your GitHub account. Click to save this folder to GitHub.' : 'Sign in with GitHub';
  $('#acct-caret').hidden = true;
  $('#acct-dot').hidden = !acctSignedIn;
  $('#acct-who').hidden = !acctSignedIn;
  $('#acct-who').textContent = acctSignedIn ? `Signed in as ${st.login || 'GitHub'}` : '';
  if (acctSignedIn && st.avatar) { pfp.src = st.avatar; pfp.hidden = false; } else { pfp.hidden = true; pfp.removeAttribute('src'); }
  if (!acctSignedIn) $('#acct-menu').hidden = true;
  $('#mi-ghsave').hidden = !acctSignedIn;
  if (!acctSignedIn && !$('#pb-modal').hidden && !pbBusy) $('#pb-modal').hidden = true;
  if (!acctSignedIn) closeOpenMenu();
  $('#acct-caret').textContent = $('#acct-menu').hidden ? '▾' : '▴';
}
pfpFallback();
function pfpFallback() { $('#acct-pfp').addEventListener('error', () => { $('#acct-pfp').hidden = true; }); }
async function refreshAccount() { const r = await api.ghStatus(); updateAccount(r.ok ? r.value : null); }
$('#acct-btn').addEventListener('click', () => {
  if (!acctSignedIn) { openGithub(); return; }
  const m = $('#acct-menu');
  m.hidden = !m.hidden;
  $('#acct-caret').textContent = m.hidden ? '▾' : '▴';
});
$('#acct-existing').addEventListener('click', () => { $('#acct-menu').hidden = true; $('#acct-caret').textContent = '▾'; openGithub('existing'); });
$('#acct-new').addEventListener('click', () => { $('#acct-menu').hidden = true; $('#acct-caret').textContent = '▾'; openGithub('new'); });

async function ghRefresh() {
  const r = await api.ghStatus();
  const st = r.ok ? r.value : { signedIn: false, clientId: '' };
  updateAccount(st);
  const out = $('#gh-out'), inn = $('#gh-in');
  ghStatus('');
  $('#gh-open-repo').hidden = true;
  ghRepoUrl = '';
  if (!st.signedIn) {
    out.hidden = false; inn.hidden = true;
    $('#gh-code-wrap').hidden = true;
    $('#gh-client').value = st.clientId || $('#gh-client').value;
    ghButtons({ signin: true });
    return;
  }
  out.hidden = true; inn.hidden = false;
  $('#gh-login').textContent = st.login || 'GitHub';
  if (!st.canSaveToken) ghStatus('This computer cannot store the sign-in safely, so you will need to sign in again next time you open BZ Code.');
  if (!rootDir) {
    ghPlanData = null; $('#gh-plan').hidden = true;
    ghStatus('Open a folder first, then come back here.', true);
    ghButtons({});
    return;
  }
  if (!$('#gh-repo').value) $('#gh-repo').value = ghRepoName();
  ghButtons({ check: true, publish: true });
  $('#gh-publish').disabled = true;
  ghApplyMode();
  await ghShowPlan();
}

function openGithub(mode) {
  if (mode === 'new' || mode === 'existing') { const rb = document.querySelector(`input[name="gh-mode"][value="${mode}"]`); if (rb) rb.checked = true; }
  $('#gh-modal').hidden = false;
  $('#gh-howtext').hidden = true;
  $('#gh-tokenrow').hidden = true;
  $('#gh-repo').value = '';
  ghRepos = null;
  ghRefresh();
}
function closeGithub() {
  if (ghBusy) return;
  $('#gh-modal').hidden = true;
  api.ghLoginCancel();
  if (editor) editor.focus();
}

$('#gh-close').addEventListener('click', closeGithub);
$('#gh-modal').addEventListener('click', (e) => { if (e.target.id === 'gh-modal') closeGithub(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#gh-modal').hidden) closeGithub(); });
$('#gh-how').addEventListener('click', (e) => { e.preventDefault(); $('#gh-howtext').hidden = !$('#gh-howtext').hidden; });
$('#gh-usetoken').addEventListener('click', (e) => { e.preventDefault(); $('#gh-tokenrow').hidden = !$('#gh-tokenrow').hidden; });

$('#gh-signin').addEventListener('click', async () => {
  ghStatus('');
  ghBusy = true;
  $('#gh-signin').disabled = true;
  try {
    const s = await api.ghLoginStart($('#gh-client').value);
    if (!s.ok) { ghStatus(s.error, true); return; }
    $('#gh-code').textContent = s.value.userCode;
    $('#gh-code-wrap').hidden = false;
    $('#gh-howtext').hidden = true;
    ghButtons({ cancel: true });
    ghBusy = false; // closing the window cancels the sign-in
    const w = await api.ghLoginWait();
    if (!w.ok) { ghStatus(w.error, true); $('#gh-code-wrap').hidden = true; ghButtons({ signin: true }); return; }
    await ghRefresh();
    ghStatus('Signed in.');
  } finally {
    ghBusy = false;
    $('#gh-signin').disabled = false;
  }
});
$('#gh-cancel-login').addEventListener('click', () => { api.ghLoginCancel(); });

$('#gh-token-ok').addEventListener('click', async () => {
  const r = await api.ghSetToken($('#gh-token').value);
  $('#gh-token').value = '';
  if (!r.ok) return ghStatus(r.error, true);
  await ghRefresh();
});
$('#acct-logout').addEventListener('click', async () => {
  if (ghBusy) return;
  if (!confirm('Sign out of GitHub on this computer? You will need to sign in again to save files to GitHub.')) { $('#acct-menu').hidden = true; $('#acct-caret').textContent = '▾'; return; }
  await api.ghLogout();
  ghPlanData = null; $('#gh-plan').hidden = true;
  $('#acct-menu').hidden = true;
  if (!$('#gh-modal').hidden) await ghRefresh(); else await refreshAccount();
});
$('#gh-check').addEventListener('click', () => { ghStatus(''); ghShowPlan(); });
$('#gh-open-repo').addEventListener('click', () => { if (ghRepoUrl) api.ghOpen(ghRepoUrl); });
api.onGhProgress((t) => { if (ghBusy) ghStatus(t); });

$('#gh-publish').addEventListener('click', async () => {
  if (ghBusy || !rootDir) return;
  const existing = ghMode() === 'existing';
  const opts = { root: rootDir, mode: ghMode(), message: $('#gh-msg').value, allowExisting: false };
  if (ghPlanData && ghSel.size === 0) return ghStatus('No files are selected. Click the file bar to choose some.', true);
  if (ghPlanData && ghSel.size < ghPlanData.files.length) opts.only = [...ghSel];
  if (existing) {
    const full = $('#gh-pick').value || '';
    const [owner, repo] = full.split('/');
    if (!owner || !repo) return ghStatus('Pick a repository from the list.', true);
    if (!confirm(`Add the files from "${baseName(rootDir)}" to ${full}? Files with the same name will be replaced. Nothing else in it is deleted.`)) return;
    Object.assign(opts, { owner, repo });
  } else {
    const repo = $('#gh-repo').value.trim();
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
      return ghStatus('Repository names can use letters, numbers, dots, dashes and underscores only.', true);
    }
    Object.assign(opts, { repo, isPrivate: $('#gh-private').checked, description: $('#gh-desc').value });
  }
  ghBusy = true;
  $('#gh-publish').disabled = true;
  $('#gh-check').disabled = true;
  $('#gh-close').disabled = true;
  ghStatus('Starting…');
  try {
    let r = await api.ghPublish(opts);
    if (!r.ok && r.code === 'exists') {
      if (!confirm(`"${opts.repo}" already exists on your GitHub. Add these files to it as a new commit? Files with the same name will be replaced; nothing else in it is deleted.`)) {
        return ghStatus('Nothing was uploaded.');
      }
      ghStatus('Starting…');
      r = await api.ghPublish({ ...opts, allowExisting: true });
    }
    if (!r.ok) {
      ghStatus(r.error, true);
      if (r.code === 'auth') { ghBusy = false; await ghRefresh(); ghStatus(r.error, true); }
      return;
    }
    ghRepoUrl = r.value.url;
    if (!ghProj && r.value.owner && r.value.repo) { ghSentDirs[rootDir] = `${r.value.owner}/${r.value.repo}`; persist(); } // remember it, so reopening this folder can offer GitHub saving
    ghStatus(`Done! ${r.value.uploaded} file${r.value.uploaded === 1 ? '' : 's'} uploaded` + (r.value.created ? ' to your new repository.' : ' to the repository.'));
    $('#gh-open-repo').hidden = false;
  } finally {
    ghBusy = false;
    $('#gh-publish').disabled = false;
    $('#gh-check').disabled = false;
    $('#gh-close').disabled = false;
  }
});

// ---------- Closing the window with unsaved files ----------
api.onClosing(async () => {
  const dirty = [...openFiles].filter(([, f]) => f.dirty).map(([p]) => baseName(p));
  if (dirty.length) {
    const choice = await api.askUnsaved(dirty);
    if (choice === 'cancel') return;
    if (choice === 'save') {
      try { await saveAll(); }
      catch (e) { return setStatus('Could not save, so the window stays open: ' + cleanErr(e)); }
    }
  }
  try { await api.saveSession(sessionData()); } catch { /* closing anyway */ }
  api.closeNow();
});

// ---------- Buttons / shortcuts ----------
// View menu: pick what to show. A check mark means "currently shown".
const viewMenu = $('#view-menu');
const closeViewMenu = () => { viewMenu.hidden = true; };
$('#btn-view').addEventListener('click', () => { viewMenu.hidden = !viewMenu.hidden; });
$('#mi-sidebar').addEventListener('click', () => { setSidebarHidden(!sidebarHidden); });
$('#mi-panel').addEventListener('click', () => { setPanelHidden(!panelHidden); });
$('#mi-complete').addEventListener('click', () => { setCompletion(!completionOn); });
$('#mi-autosave').addEventListener('click', () => { setAutoSave(!autoSave); });
$('#mi-wrap').addEventListener('click', () => { wordWrap = !wordWrap; applyView(); persist(); setStatus(wordWrap ? 'Word wrap on' : 'Word wrap off'); });
$('#mi-bigger').addEventListener('click', () => { setFontSize(fontSize + 1); });
$('#mi-smaller').addEventListener('click', () => { setFontSize(fontSize - 1); });
$('#mi-find').addEventListener('click', () => { closeViewMenu(); showSearch(); });
// The menu stays open while you switch things on and off. It closes when you click outside it, click the gear again,
// or choose an item that opens a window of its own.
// Capture phase, so clicking inside the editor or terminal (which swallow events) still closes it.
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#view-menu-wrap')) closeViewMenu();
}, true);
// Hover tips: the grey description shows only while the mouse is over an item.
const menuTip = document.createElement('div');
menuTip.id = 'menu-tip';
menuTip.hidden = true;
document.body.appendChild(menuTip);
const hideMenuTip = () => { menuTip.hidden = true; };
viewMenu.addEventListener('mouseover', (e) => {
  const item = e.target.closest('.menu-item');
  const d = item && item.querySelector('.mi-desc');
  if (!d) { hideMenuTip(); return; }
  menuTip.textContent = d.textContent;
  menuTip.hidden = false;
  const m = viewMenu.getBoundingClientRect(), r = item.getBoundingClientRect();
  const w = menuTip.offsetWidth, h = menuTip.offsetHeight;
  let left = m.right + 8;
  if (left + w > window.innerWidth - 8) left = Math.max(8, m.left - w - 8);
  if (left < m.right && left + w > m.left) left = Math.max(8, Math.min(m.left + 8, window.innerWidth - w - 8)); // no room at the side: show under the item
  let top = r.top;
  if (left >= m.right || left + w <= m.left) top = Math.min(r.top, window.innerHeight - h - 8);
  else top = Math.min(r.bottom + 4, window.innerHeight - h - 8);
  menuTip.style.left = left + 'px';
  menuTip.style.top = Math.max(8, top) + 'px';
});
viewMenu.addEventListener('mouseleave', hideMenuTip);

// Right-clicking in the editor opens Monaco's own menu. Give its two special items a hover description too
// (Cut, Copy and Paste explain themselves).
const EDITOR_MENU_TIPS = {
  'change all occurrences': 'Select every copy of the word under your cursor, so you can rename them all at once by typing.',
  'command palette': 'Search for any editor command by name and run it, like Format Document or Go to Line.',
};
document.addEventListener('mouseover', (e) => {
  const item = e.target.closest && e.target.closest('.monaco-menu .action-item');
  if (!item) return;
  const label = (item.querySelector('.action-label') || item).textContent.trim().replace(/\s+/g, ' ').toLowerCase();
  const tip = EDITOR_MENU_TIPS[label];
  if (!tip) { hideMenuTip(); return; }
  menuTip.textContent = tip;
  menuTip.hidden = false;
  const m = (item.closest('.monaco-menu') || item).getBoundingClientRect(), r = item.getBoundingClientRect();
  const w = menuTip.offsetWidth, h = menuTip.offsetHeight;
  let left = m.right + 8;
  if (left + w > window.innerWidth - 8) left = Math.max(8, m.left - w - 8);
  menuTip.style.left = left + 'px';
  menuTip.style.top = Math.max(8, Math.min(r.top, window.innerHeight - h - 8)) + 'px';
}, true);
document.addEventListener('mouseout', (e) => {
  if (e.target.closest && e.target.closest('.monaco-menu')) hideMenuTip();
}, true);
document.addEventListener('mousedown', hideMenuTip, true);
viewMenu.addEventListener('click', hideMenuTip);
new MutationObserver(() => { if (viewMenu.hidden) hideMenuTip(); }).observe(viewMenu, { attributes: true, attributeFilter: ['hidden'] });
updateToggleButton();
// ---- Find a public project on GitHub (Open Folder drop-down) ----
let pbChosen = null;
function pbStatus(t, bad) { const s = $('#pb-status'); s.textContent = t || ''; s.classList.toggle('bad', !!bad); }
function pbStep(step) { // 'search' or 'name'
  $('#pb-list').hidden = step !== 'search';
  $('#pb-pick').hidden = step !== 'name';
  $('#pb-download').hidden = step !== 'name';
  $('#pb-back').hidden = step !== 'name';
  $('.pb-row').hidden = step !== 'search';
}
function pbOpen() {
  if (!acctSignedIn) return;
  $('#pb-modal').hidden = false;
  pbChosen = null;
  pbStep('search');
  pbStatus('');
  $('#pb-search').focus();
}
function pbClose() { if (pbBusy) return; $('#pb-modal').hidden = true; }
async function pbSearch() {
  const q = $('#pb-search').value.trim();
  if (!q || pbBusy) return;
  pbBusy = true;
  pbStatus('Searching…');
  const list = $('#pb-list');
  list.replaceChildren();
  try {
    const r = await api.pubSearch(q);
    if (!r.ok) { pbStatus(r.error, true); return; }
    if (!r.value.length) { pbStatus('Nothing found. Try other words, or paste owner/name.'); return; }
    pbStatus('');
    for (const x of r.value) {
      const b = document.createElement('button');
      b.className = 'pb-item';
      const n = document.createElement('b'); n.textContent = x.fullName + (x.stars ? `  ★ ${x.stars}` : '');
      const d = document.createElement('small'); d.textContent = x.description || 'No description';
      b.append(n, d);
      b.addEventListener('click', () => { pbChosen = x; $('#pb-name').value = x.name; $('#pb-from').textContent = `From github.com/${x.fullName}. You can rename the folder or leave it as is.`; pbStep('name'); pbStatus(''); $('#pb-name').select(); });
      list.appendChild(b);
    }
  } finally { pbBusy = false; }
}
async function pbDownload() {
  if (!pbChosen || pbBusy) return;
  pbBusy = true;
  pbStatus('Choose where to put it…');
  try {
    const r = await api.pubDownload(pbChosen.owner, pbChosen.name, $('#pb-name').value);
    if (!r.ok) { if (!r.canceled) pbStatus(r.error, true); else pbStatus(''); return; }
    if (ghProj) {
      const left = await api.ghProjectClear(false);
      if (left && left.error) { pbStatus(left.error, true); return; }
      ghProj = null;
    }
    await setRoot(r.value.dest); // a normal folder: nothing is connected to GitHub
    $('#pb-modal').hidden = true;
    setStatus(`Downloaded ${pbChosen.fullName} to ${r.value.dest}`);
  } finally { pbBusy = false; }
}
$('#pb-go').addEventListener('click', pbSearch);
$('#pb-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') pbSearch(); });
$('#pb-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') pbDownload(); });
$('#pb-download').addEventListener('click', pbDownload);
$('#pb-back').addEventListener('click', () => { pbStep('search'); pbStatus(''); });
$('#pb-close').addEventListener('click', pbClose);
$('#pb-modal').addEventListener('click', (e) => { if (e.target.id === 'pb-modal') pbClose(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pb-modal').hidden) pbClose(); });
api.onGhProgress((t) => { if (!$('#pb-modal').hidden && pbBusy) pbStatus(t); });

// Open: a drop-down only while signed in to GitHub; otherwise it just opens a folder from the computer.
const openMenu = $('#open-menu');
function closeOpenMenu() { const m = document.getElementById('open-menu'); if (m) m.hidden = true; }
function recentShown() { return recentFolders.filter((x) => !x.gh || acctSignedIn); }
function renderRecent() {
  const box = $('#open-recent');
  box.replaceChildren();
  const list = recentShown();
  $('#open-recent-wrap').hidden = !list.length;
  for (const x of list) {
    const b = document.createElement('button');
    b.className = 'menu-item';
    const t = document.createElement('span'); t.className = 'mi-text';
    const l = document.createElement('span'); l.className = 'mi-label'; l.textContent = x.name;
    const d = document.createElement('small'); d.className = 'mi-desc'; d.textContent = x.gh && !x.gh.linked ? `${x.gh.owner}/${x.gh.repo} on GitHub` : x.dir;
    t.append(l, d); b.append(t);
    b.addEventListener('click', () => { closeOpenMenu(); hideMenuTip(); openRecent(x); });
    box.appendChild(b);
  }
  $('#open-local').parentElement.querySelectorAll('#open-gh, #open-pub').forEach((el) => { el.hidden = !acctSignedIn; });
}
async function openRecent(x) {
  const fromGithub = !!(x.gh && !x.gh.linked); // a project opened from GitHub: it can be downloaded again if the app's copy is gone
  if (!fromGithub) {
    try { await api.readdir(x.dir); } catch {
      alert(`"${x.name}" is not there anymore.`);
      recentFolders = recentFolders.filter((y) => y !== x);
      persist();
      return;
    }
  }
  if (!(await leaveGhProject())) return;
  if (x.gh) {
    const key = `${x.gh.owner}/${x.gh.repo}`;
    let ok = false;
    try { await api.readdir(x.dir); ok = await api.ghProjectRestore(x.dir, x.gh, ghCopy ? ghLocalDirs[key] : null); } catch { ok = false; }
    if (ok) {
      ghProj = { ...x.gh };
      await setRoot(x.dir, x.name);
    } else if (fromGithub) {
      setStatus(`Downloading ${key} from GitHub…`);
      const r = await api.ghOpenRepo(x.gh.owner, x.gh.repo);
      if (!r.ok) { alert(`Could not open ${key}: ${r.error}`); return; }
      ghProj = r.value.project;
      await setRoot(r.value.root, r.value.name);
      setStatus(`Opened ${key} from GitHub. Changes are saved back to GitHub.`);
    } else { alert(`Could not reopen ${key}.`); return; }
    if (!x.gh.linked) ghSetupCopy().catch(() => {});
    return;
  }
  await setRoot(x.dir);
}
$('#btn-open').addEventListener('click', () => {
  if (!acctSignedIn && !recentShown().length) { openFolder(); return; }
  renderRecent();
  openMenu.hidden = !openMenu.hidden;
});
$('#open-local').addEventListener('click', () => { closeOpenMenu(); hideMenuTip(); openFolder(); });
$('#open-gh').addEventListener('click', () => { closeOpenMenu(); hideMenuTip(); openFromGithub(); });
$('#open-pub').addEventListener('click', () => { closeOpenMenu(); hideMenuTip(); pbOpen(); });
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#open-wrap')) closeOpenMenu(); }, true);
openMenu.addEventListener('mouseover', (e) => {
  const item = e.target.closest('.menu-item');
  const d = item && item.querySelector('.mi-desc');
  if (!d) { hideMenuTip(); return; }
  menuTip.textContent = d.textContent;
  menuTip.hidden = false;
  const m = openMenu.getBoundingClientRect(), r = item.getBoundingClientRect();
  const w = menuTip.offsetWidth, h = menuTip.offsetHeight;
  menuTip.style.left = Math.max(8, Math.min(m.left, window.innerWidth - w - 8)) + 'px';
  menuTip.style.top = Math.min(r.bottom + 4, window.innerHeight - h - 8) + 'px';
});
openMenu.addEventListener('mouseleave', hideMenuTip);

// ---- Open from GitHub ----
let opRepos = null, opBusy = false;
function opStatus(t, bad) { const s = $('#op-status'); s.textContent = t || ''; s.classList.toggle('bad', !!bad); }
function opRender() {
  const list = $('#op-list');
  list.replaceChildren();
  const q = $('#op-search').value.trim().toLowerCase();
  const rows = (opRepos || []).filter((x) => x.fullName.toLowerCase().includes(q));
  if (!rows.length) { const d = document.createElement('div'); d.className = 'op-empty'; d.textContent = opRepos ? 'No repositories match.' : 'Loading your repositories…'; list.appendChild(d); return; }
  for (const x of rows) {
    const b = document.createElement('button');
    b.className = 'op-row';
    const n = document.createElement('span'); n.textContent = x.fullName;
    const p = document.createElement('small'); p.textContent = x.isPrivate ? 'private' : '';
    b.append(n, p);
    b.addEventListener('click', () => openGithubProject(x));
    list.appendChild(b);
  }
}
async function openFromGithub() {
  $('#op-modal').hidden = false;
  $('#op-search').value = '';
  opStatus('');
  opRepos = null;
  opRender();
  $('#op-search').focus();
  const r = await api.ghListRepos();
  if (!r.ok) { opStatus(r.error, true); return; }
  opRepos = r.value;
  opRender();
}
function closeOp() { if (opBusy) return; $('#op-modal').hidden = true; }
async function openGithubProject(x) {
  if (opBusy) return;
  opBusy = true;
  opStatus('Opening ' + x.fullName + '…');
  try {
    const r = await api.ghOpenRepo(x.owner, x.name);
    if (!r.ok) { opStatus(r.error, true); return; }
    ghProj = r.value.project;
    await setRoot(r.value.root, r.value.name);
    $('#op-modal').hidden = true;
    await ghSetupCopy();
    setStatus(`Opened ${r.value.name} from GitHub. Changes are saved back to GitHub.` + (r.value.skipped && r.value.skipped.length ? ` (${r.value.skipped.length} very large file(s) were left out.)` : ''));
  } finally { opBusy = false; }
}
$('#op-search').addEventListener('input', opRender);
$('#op-close').addEventListener('click', closeOp);
$('#op-modal').addEventListener('click', (e) => { if (e.target.id === 'op-modal') closeOp(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#op-modal').hidden) closeOp(); });
api.onGhProgress((t) => { if (!$('#op-modal').hidden) opStatus(t); });
api.onGhSync((p) => {
  if (p.state === 'saving') setStatus('Saving to GitHub…');
  else if (p.state === 'saved') setStatus('Saved to GitHub');
  else if (p.state === 'error') setStatus('Could not save to GitHub: ' + (p.text || 'no connection') + ' (will retry on your next change)');
});

// Makes the second copy match the setting for the open project. Asks for a folder only if none was chosen for it yet.
async function ghSetupCopy() {
  if (!ghProj || ghProj.linked) return;
  const key = `${ghProj.owner}/${ghProj.repo}`;
  if (!ghCopy) { await api.ghLocalSet(null); return; }
  if (ghLocalDirs[key]) {
    const ok = await api.ghLocalSet(ghLocalDirs[key]);
    if (ok && ok.ok) return;
    delete ghLocalDirs[key]; // that folder is gone: ask again
  }
  const r = await api.ghChooseLocal();
  if (r && r.dest) { ghLocalDirs[key] = r.dest; setStatus(`Also saving ${key} to ${r.dest}`); }
  persist();
}
$('#mi-ghsave').addEventListener('click', async () => {
  closeViewMenu();
  ghCopy = !ghCopy;
  updateToggleButton();
  persist();
  setStatus(ghCopy ? 'GitHub projects will also be saved to this computer' : 'GitHub projects are saved to GitHub only');
  await ghSetupCopy(); // nothing happens if no GitHub project is open yet; it runs when one is opened
});
$('#btn-save').addEventListener('click', saveActive);
$('#btn-run').addEventListener('click', runActive);
$('#btn-stop').addEventListener('click', () => api.stop());
$('#btn-clear').addEventListener('click', () => out.replaceChildren());
window.addEventListener('keydown', (e) => {
  if (e.key === 'F5') { e.preventDefault(); runActive(); }
  if (!(e.target.closest && e.target.closest('#editor'))) {
    if (e.key === 'F6') { e.preventDefault(); debugActive(); }
    if (e.key === 'F8') { e.preventDefault(); debugCmd('continue'); }
    if (e.key === 'F10') { e.preventDefault(); debugCmd('next'); }
    if (e.key === 'F11') { e.preventDefault(); debugCmd(e.shiftKey ? 'stepOut' : 'stepIn'); }
  }
  if (e.key === 'Escape') { closeViewMenu(); closeCtx(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveActive(); }
  // Ctrl+B / Ctrl+J mean something to a shell, so leave them alone while typing in the terminal.
  const inTerminal = e.target.closest && e.target.closest('#term');
  if ((e.ctrlKey || e.metaKey) && !inTerminal) {
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); setSidebarHidden(!sidebarHidden); }
    if (k === 'j') { e.preventDefault(); setPanelHidden(!panelHidden); }
    if (e.shiftKey && k === 'f') { e.preventDefault(); showSearch(); }
    if (e.key === '=' || e.key === '+') { e.preventDefault(); setFontSize(fontSize + 1); }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); setFontSize(fontSize - 1); }
    if (e.key === '0') { e.preventDefault(); setFontSize(14); }
  }
});
// Ctrl + mouse wheel over the editor changes the text size.
$('#editor').addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  setFontSize(fontSize + (e.deltaY < 0 ? 1 : -1));
}, { passive: false, capture: true });

// ---------- Colors page (Settings > Colors...) ----------
const CT = ColorTools;
let colorTarget = 'main';                 // which color the pickers are editing
let wheelHsv = { h: 258, s: 0.6, v: 1 };  // wheel position; kept apart so hue survives when it hits black or white
let wheelDrawnV = -1;
const WHEEL = 200, WHEEL_R = 100;

function buildPalette() {
  const grid = $('#pal-grid');
  grid.innerHTML = '';
  const add = (hex) => {
    const b = document.createElement('button');
    b.className = 'cell';
    b.dataset.hex = hex;
    b.title = hex;
    b.style.background = hex;
    b.addEventListener('click', () => setColor(hex, 'palette'));
    grid.appendChild(b);
  };
  const hues = [0, 25, 45, 65, 100, 145, 175, 200, 225, 258, 290, 325];
  for (const l of [0.78, 0.65, 0.52, 0.40]) for (const h of hues) add(CT.hslToHex(h, 0.8, l));
  const gap = document.createElement('div');
  gap.className = 'gap';
  grid.appendChild(gap);
  add(CT.DEFAULTS.main);
  add(CT.DEFAULTS.secondary);
  for (let i = 1; i <= 10; i++) { const v = 255 * (1 - i / 10); add(CT.rgbToHex(v, v, v)); }
}

function drawWheel() {
  const v = wheelHsv.v;
  if (v === wheelDrawnV) return;
  wheelDrawnV = v;
  const ctx = $('#wheel').getContext('2d');
  const img = ctx.createImageData(WHEEL, WHEEL);
  for (let y = 0; y < WHEEL; y++) {
    for (let x = 0; x < WHEEL; x++) {
      const dx = x + 0.5 - WHEEL_R, dy = y + 0.5 - WHEEL_R;
      const r = Math.hypot(dx, dy);
      const i = (y * WHEEL + x) * 4;
      if (r > WHEEL_R) { img.data[i + 3] = 0; continue; }
      const hue = (Math.atan2(-dy, dx) * 180) / Math.PI;
      const c = CT.hsvToRgb(hue, r / WHEEL_R, v);
      img.data[i] = c.r; img.data[i + 1] = c.g; img.data[i + 2] = c.b;
      img.data[i + 3] = r > WHEEL_R - 1 ? Math.round(255 * (WHEEL_R - r)) : 255; // soft edge
    }
  }
  ctx.putImageData(img, 0, 0);
}

function placeWheelDot() {
  const a = (wheelHsv.h * Math.PI) / 180, r = wheelHsv.s * WHEEL_R;
  const dot = $('#wheel-dot');
  dot.style.left = WHEEL_R + r * Math.cos(a) + 'px';
  dot.style.top = WHEEL_R - r * Math.sin(a) + 'px';
}

// Redraws every part of the page from `colors`. `source` is the control the change came from,
// so it isn't overwritten while the person is still typing or dragging in it.
function refreshColorsUI(source) {
  for (const t of ['main', 'secondary']) {
    $('#sw-' + t).style.background = colors[t];
    $('#hx-' + t).textContent = colors[t];
    $('#ct-' + t).classList.toggle('sel', colorTarget === t);
  }
  const hex = colors[colorTarget];
  for (const c of $('#pal-grid').querySelectorAll('.cell')) c.classList.toggle('sel', c.dataset.hex === hex);

  const rgb = CT.hexToRgb(hex);
  if (source !== 'hex') { $('#hex-in').value = hex; $('#hex-in').classList.remove('bad'); $('#hex-note').textContent = ''; }
  if (source !== 'rgb') { $('#rgb-r').value = rgb.r; $('#rgb-g').value = rgb.g; $('#rgb-b').value = rgb.b; }

  if (source !== 'wheel') {
    const hsv = CT.rgbToHsv(rgb.r, rgb.g, rgb.b);
    if (hsv.s > 0 && hsv.v > 0) wheelHsv.h = hsv.h; // grey/black have no hue: keep the old one
    wheelHsv.s = hsv.s; wheelHsv.v = hsv.v;
  }
  drawWheel();
  placeWheelDot();
  $('#wheel-val').value = Math.round(wheelHsv.v * 100);
  $('#wheel-prev').style.background = hex;

  $('#col-warn').textContent = CT.luminance(colors.secondary) < 0.15
    ? 'Heads up: the secondary color is used for highlighted text and the cursor, so very dark colors are hard to see.'
    : '';
}

function setColor(hex, source) {
  colors[colorTarget] = hex;
  applyColors();
  persist();
  refreshColorsUI(source);
}

function setFromWheel() {
  const c = CT.hsvToRgb(wheelHsv.h, wheelHsv.s, wheelHsv.v);
  setColor(CT.rgbToHex(c.r, c.g, c.b), 'wheel');
}

function showColors() {
  colorTarget = 'main';
  refreshColorsUI();
  $('#colors-modal').hidden = false;
}
function closeColors() { $('#colors-modal').hidden = true; if (editor) editor.focus(); }

(function initColorsPage() {
  buildPalette();

  for (const t of ['main', 'secondary']) {
    $('#ct-' + t).addEventListener('click', () => { colorTarget = t; refreshColorsUI(); });
  }
  for (const tab of document.querySelectorAll('.col-tab')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.col-tab')) t.classList.toggle('sel', t === tab);
      for (const p of ['pal', 'wheel', 'hex']) $('#pane-' + p).hidden = p !== tab.dataset.pane;
    });
  }

  // Color wheel: drag anywhere on the circle; the slider sets brightness.
  const wheel = $('#wheel');
  let dragging = false;
  const pick = (e) => {
    const rect = wheel.getBoundingClientRect();
    const dx = (e.clientX - rect.left) * (WHEEL / rect.width) - WHEEL_R;
    const dy = (e.clientY - rect.top) * (WHEEL / rect.height) - WHEEL_R;
    wheelHsv.s = Math.min(1, Math.hypot(dx, dy) / WHEEL_R);
    wheelHsv.h = (((Math.atan2(-dy, dx) * 180) / Math.PI) + 360) % 360;
    if (wheelHsv.v === 0) wheelHsv.v = 0.01; // at 0 brightness every spot is black, so nudge it
    setFromWheel();
  };
  wheel.addEventListener('pointerdown', (e) => { dragging = true; wheel.setPointerCapture(e.pointerId); pick(e); });
  wheel.addEventListener('pointermove', (e) => { if (dragging) pick(e); });
  const stop = () => { dragging = false; };
  wheel.addEventListener('pointerup', stop);
  wheel.addEventListener('pointercancel', stop);
  $('#wheel-val').addEventListener('input', (e) => { wheelHsv.v = Number(e.target.value) / 100; setFromWheel(); });

  // Hex code and RGB numbers
  $('#hex-in').addEventListener('input', (e) => {
    const n = CT.normHex(e.target.value);
    e.target.classList.toggle('bad', !n && e.target.value.trim() !== '');
    $('#hex-note').textContent = n || e.target.value.trim() === '' ? '' : 'Use 3 or 6 hex digits, like #8b5cf6.';
    if (n) setColor(n, 'hex');
  });
  $('#hex-in').addEventListener('blur', () => refreshColorsUI());
  const onRgb = () => {
    const v = ['#rgb-r', '#rgb-g', '#rgb-b'].map((id) => $(id).value);
    if (v.some((x) => x === '' || !/^\d+$/.test(x) || Number(x) > 255)) return;
    setColor(CT.rgbToHex(Number(v[0]), Number(v[1]), Number(v[2])), 'rgb');
  };
  for (const id of ['#rgb-r', '#rgb-g', '#rgb-b']) {
    $(id).addEventListener('input', onRgb);
    $(id).addEventListener('blur', () => refreshColorsUI());
  }

  $('#col-reset').addEventListener('click', () => {
    colors = { ...BZThemes.defaults(theme) }; themeColors[theme] = colors;
    applyColors();
    persist();
    refreshColorsUI();
  });
  $('#col-close').addEventListener('click', closeColors);
  $('#colors-modal').addEventListener('click', (e) => { if (e.target.id === 'colors-modal') closeColors(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#colors-modal').hidden) closeColors(); });
  $('#mi-colors').addEventListener('click', () => { closeViewMenu(); showColors(); });
})();

// ---------- Desktop shortcut ----------
api.onNotice((msg) => setStatus(msg));
$('#mi-shortcut').addEventListener('click', async () => {
  closeViewMenu();
  const r = await api.makeShortcut();
  setStatus(r.message);
});

refreshAccount();