// v2.0 part 3: the Terminals page (like Languages): choose the terminal, and connect to servers over SSH.
(function () {
  const box = $('#tm-modal');
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
  const DESC = { cmd: 'The classic Windows command line.', powershell: 'Windows PowerShell, the modern Windows command line.', pwsh: 'The newer PowerShell 7.', gitbash: 'A Linux-style shell that comes with Git for Windows.', default: 'Your computer\'s own shell.' };
  const KNOWN = [['cmd', 'Command Prompt'], ['powershell', 'PowerShell'], ['pwsh', 'PowerShell 7'], ['gitbash', 'Git Bash']];
  const say = (t, bad) => { const m = $('#tm-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; };

  async function draw() {
    const shells = await api.termShells().catch(() => []);
    const have = new Set((shells || []).map((s) => s.id));
    const rows = KNOWN.filter(([id]) => process_isWin() || have.has(id)).concat(shells.filter((s) => !KNOWN.some(([id]) => id === s.id)).map((s) => [s.id, s.name]));
    const list = $('#tm-list'); list.textContent = '';
    await drawUbuntu(list);
    for (const [id, name] of rows) {
      const found = have.has(id);
      const row = el('div', 'tm-row'); const l = el('div', 'tm-l'); l.appendChild(el('b', null, name)); l.appendChild(el('small', null, found ? (DESC[id] || '') : 'Not found on this computer.'));
      const r = el('div', 'tm-r');
      if (found) {
        const isDef = (defaultShell || shells[0].id) === id; r.appendChild(el('span', 'aip-pill' + (isDef ? '' : ' alt'), isDef ? 'Default' : 'Ready'));
        const use = el('button', 'primary', 'Use now'); use.addEventListener('click', () => useShell(id)); r.appendChild(use);
        if (!isDef) { const d = el('button', null, 'Make default'); d.addEventListener('click', () => { defaultShell = id; persist(); draw(); }); r.appendChild(d); }
      } else r.appendChild(el('span', 'aip-pill alt', 'Missing'));
      row.append(l, r); list.appendChild(row);
    }
    const ssh = $('#tm-ssh'); ssh.textContent = '';
    if (!sshServers.length) ssh.appendChild(el('p', 'aip-sub', 'No servers saved yet. Add one below. The password or key is asked by SSH inside the terminal; BZ Code never stores it.'));
    sshServers.forEach((s, i) => {
      const row = el('div', 'tm-row'); const l = el('div', 'tm-l'); l.appendChild(el('b', null, s.name)); l.appendChild(el('small', null, `${s.host}  port ${s.port}`));
      const r = el('div', 'tm-r'); const c = el('button', 'primary', 'Connect'); c.addEventListener('click', () => connect(s));
      const x = el('button', null, 'Remove'); x.addEventListener('click', () => { sshServers.splice(i, 1); persist(); draw(); });
      r.append(c, x); row.append(l, r); ssh.appendChild(row);
    });
  }
  async function drawUbuntu(list) {
    let info; try { info = await api.ubuntuStatus(); } catch { info = { available: false, reason: 'Could not check for Ubuntu.' }; }
    const row = el('div', 'tm-row'); const l = el('div', 'tm-l'); l.appendChild(el('b', null, 'Ubuntu (WSL)'));
    const mode = typeof ubuntuMode !== 'undefined' ? ubuntuMode : 'off';
    l.appendChild(el('small', null, !info.available ? (info.reason || 'Not installed yet.') : mode === 'replace' ? 'In use: it replaces the normal terminal.' : mode === 'add' ? 'In use: it has its own Ubuntu tab.' : 'A real Ubuntu command line. Ready to use.'));
    const r = el('div', 'tm-r');
    const go = (m) => { ubuntuMode = m; applyUbuntuMode(); persist(); box.hidden = true; if (m === 'replace') { showPanel('terminal'); setTimeout(() => restartTerm(terminals.main), 150); } else if (m === 'add') showPanel('ubuntu'); else showPanel('terminal'); };
    if (!info.available) { r.appendChild(el('span', 'aip-pill alt', 'Not installed')); const b = el('button', 'primary', 'Set up Ubuntu…'); b.addEventListener('click', () => { box.hidden = true; $('#mi-ubuntu').click(); }); r.appendChild(b); }
    else {
      r.appendChild(el('span', 'aip-pill' + (mode === 'off' ? ' alt' : ''), mode === 'off' ? 'Ready' : 'In use'));
      if (mode !== 'replace') { const b = el('button', 'primary', 'Use as terminal'); b.addEventListener('click', () => go('replace')); r.appendChild(b); }
      if (mode !== 'add') { const b = el('button', null, 'Own tab'); b.addEventListener('click', () => go('add')); r.appendChild(b); }
      if (mode !== 'off') { const b = el('button', null, 'Turn off'); b.addEventListener('click', () => { go('off'); }); r.appendChild(b); }
    }
    row.append(l, r); list.appendChild(row);
  }
  const process_isWin = () => /Win/i.test(navigator.platform || navigator.userAgent);

  function showTerminalTab() { const b = document.querySelector('.ptab[data-view="terminal"]'); if (b) b.click(); if (typeof panelHidden !== 'undefined' && panelHidden) setPanelHidden(false); }
  async function useShell(id) {
    terminals.main.override = null;
    if (typeof ubuntuMode !== 'undefined' && ubuntuMode === 'replace') { ubuntuMode = 'off'; applyUbuntuMode(); persist(); } // choosing a normal terminal brings it back
    const sel = $('#term-shell'); if (!sel.options.length) { try { const sh = await api.termShells(); for (const s of sh) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; sel.appendChild(o); } } catch { /* ignore */ } }
    sel.value = id; box.hidden = true; showTerminalTab();
    setTimeout(() => restartTerm(terminals.main), 150);
  }
  async function connect(s) {
    say('Checking that SSH is installed…');
    let ok = true; try { ok = await api.termSshAvailable(); } catch { /* assume yes */ }
    if (!ok) { say('SSH was not found on this computer. On Windows 10/11 turn on "OpenSSH Client" under Settings, Apps, Optional features.', true); return; }
    say('');
    terminals.main.override = { host: s.host, port: s.port }; box.hidden = true; showTerminalTab();
    setTimeout(() => { if (!terminals.main.term) return; restartTerm(terminals.main); }, 200);
  }
  $('#tm-add').addEventListener('click', () => {
    const name = $('#tm-name').value.trim().slice(0, 40), host = $('#tm-host').value.trim(), port = parseInt($('#tm-port').value, 10) || 22;
    if (!name || !host) return say('Give the server a name and an address (user@host).', true);
    if (!/^([A-Za-z0-9._-]{1,64}@)?[A-Za-z0-9.-]{1,253}$/.test(host) || host.startsWith('-')) return say('That address does not look right. Use user@host.', true);
    if (sshServers.length >= 20) return say('That is the most servers you can save.', true);
    sshServers.push({ name, host, port }); persist(); say(''); $('#tm-name').value = ''; $('#tm-host').value = ''; $('#tm-port').value = ''; draw();
  });
  $('#mi-terms').addEventListener('click', () => { closeViewMenu(); say(''); box.hidden = false; draw(); });
  $('#tm-close').addEventListener('click', () => { box.hidden = true; });
  box.addEventListener('mousedown', (e) => { if (e.target === box) box.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) box.hidden = true; });
})();
