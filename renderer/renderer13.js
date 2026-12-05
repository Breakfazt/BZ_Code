// v2.0 part 4: workspace profiles. A profile is a saved copy of your setup (folder, open files, layout, look, terminal,
// AI chat settings, and which servers and tools are on). Switching saves it as the session and restarts the window, so
// everything loads through the same path as a normal start.
(function () {
  const box = $('#pf-modal');
  const KEYS = ['rootDir', 'active', 'files', 'sidebarHidden', 'panelHidden', 'completion', 'colors', 'cyberColors', 'theme', 'retroMode', 'fontSize', 'wordWrap', 'autoSave', 'ubuntuMode', 'aiCompletion', 'aiRecs', 'aiChatPanel', 'aiChatSrc', 'sidebarW', 'chatW', 'defaultShell'];
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
  const say = (t, bad) => { const m = $('#pf-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; };
  const MAX = 10;
  const dirty = () => [...openFiles.values()].some((f) => f.dirty);
  const pick = () => { const d = sessionData(), o = {}; for (const k of KEYS) if (d[k] !== undefined) o[k] = d[k]; return o; };
  const snap = async () => { try { return await api.srvSnapshot(); } catch { return { running: [], ai: {}, ask: {} }; } };
  const folderName = (p) => (p ? String(p).split(/[\\/]/).filter(Boolean).pop() : 'no folder');

  function draw() {
    const list = $('#pf-list'); list.textContent = '';
    if (!profiles.length) list.appendChild(el('p', 'aip-sub', 'No profiles yet. Set things up the way you like, then save them below.'));
    for (const p of [...profiles].sort((a, b) => b.updated - a.updated)) {
      const row = el('div', 'pf-row'); const l = el('div', 'tm-l'); l.appendChild(el('b', null, p.name));
      const d = p.data || {}; const n = Array.isArray(d.files) ? d.files.length : 0;
      l.appendChild(el('small', null, `${folderName(d.rootDir)}, ${n} open file${n === 1 ? '' : 's'}, ${d.theme || 'original'} theme. Saved ${new Date(p.updated).toLocaleDateString([], { month: 'short', day: 'numeric' })}`));
      const r = el('div', 'tm-r');
      const sw = el('button', 'primary', 'Switch'); sw.addEventListener('click', () => switchTo(p));
      const up = el('button', null, 'Update'); up.title = 'Replace this profile with your current setup'; up.addEventListener('click', async () => { if (!confirm(`Replace "${p.name}" with your current setup?`)) return; p.data = pick(); p.servers = await snap(); p.updated = Date.now(); persist(); say(`Updated "${p.name}".`); draw(); });
      const rm = el('button', null, 'Delete'); rm.addEventListener('click', () => { if (!confirm(`Delete the profile "${p.name}"?`)) return; profiles.splice(profiles.indexOf(p), 1); persist(); draw(); });
      r.append(sw, up, rm); row.append(l, r); list.appendChild(row);
    }
  }
  async function switchTo(p) {
    if (dirty()) { const m = 'Save your open files first (Ctrl+S). Switching restarts the window and would lose unsaved changes.'; if (box.hidden) alert(m); else say(m, true); return; }
    say('Switching…');
    try { const r = await api.srvApply(p.servers || {}); if (r && r.failed && r.failed.length) alert('Some servers did not start:\n' + r.failed.join('\n')); } catch { /* servers are optional */ }
    const merged = { ...sessionData(), ...p.data, profiles };
    p.updated = Date.now(); merged.profiles = profiles;
    await api.saveSession(merged);
    location.reload();
  }
  // rail button: a small menu that only switches between saved profiles
  const pm = $('#prof-menu'), pb = $('#rail-prof');
  function drawMenu() {
    pm.textContent = ''; pm.appendChild(el('div', 'pm-h', 'Switch profile'));
    if (!profiles.length) pm.appendChild(el('div', 'pm-empty', 'No profiles yet. Make one in Settings → Profiles…'));
    for (const p of [...profiles].sort((a, b) => b.updated - a.updated)) {
      const b = el('button', 'pm-item', p.name); b.title = 'Switch to ' + p.name;
      b.addEventListener('click', () => { pm.hidden = true; pb.classList.remove('on'); switchTo(p); });
      pm.appendChild(b);
    }
  }
  pb.addEventListener('click', (e) => { e.stopPropagation(); if (pm.hidden) { drawMenu(); pm.hidden = false; pb.classList.add('on'); } else { pm.hidden = true; pb.classList.remove('on'); } });
  document.addEventListener('mousedown', (e) => { if (!pm.hidden && !e.target.closest('#prof-menu') && !e.target.closest('#rail-prof')) { pm.hidden = true; pb.classList.remove('on'); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pm.hidden) { pm.hidden = true; pb.classList.remove('on'); } });
  $('#pf-save').addEventListener('click', async () => {
    const name = $('#pf-name').value.trim().slice(0, 40);
    if (!name) return say('Give the profile a name.', true);
    if (profiles.some((p) => p.name.toLowerCase() === name.toLowerCase())) return say('A profile with that name already exists. Use Update on it, or pick another name.', true);
    if (profiles.length >= MAX) return say(`You can keep ${MAX} profiles. Delete one first.`, true);
    profiles.push({ id: 'p' + Date.now().toString(36), name, updated: Date.now(), data: pick(), servers: await snap() });
    $('#pf-name').value = ''; persist(); say(`Saved "${name}".`); draw();
  });
  $('#pf-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#pf-save').click(); e.stopPropagation(); });
  $('#mi-profiles').addEventListener('click', () => { closeViewMenu(); say(''); box.hidden = false; draw(); });
  $('#pf-close').addEventListener('click', () => { box.hidden = true; });
  box.addEventListener('mousedown', (e) => { if (e.target === box) box.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) box.hidden = true; });
})();
