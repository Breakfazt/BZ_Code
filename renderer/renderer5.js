// ---------- Ubuntu terminal menu (Settings > Ubuntu terminal...) ----------
// Nothing about Ubuntu is looked up, installed or started until this menu is opened and a choice is made.
(function () {
  const box = $('#ub-modal');
  let info = null;
  let busy = false;
  const say = (t, bad) => { const s = $('#ub-status'); s.textContent = t || ''; s.classList.toggle('bad', !!bad); };
  const NOW = { off: 'Right now: the normal terminal only.', replace: 'Right now: Ubuntu replaces the terminal.', add: 'Right now: Ubuntu is a second terminal.' };

  function render() {
    const ok = !!(info && info.available);
    $('#ub-state').textContent = !info ? 'Checking for Ubuntu…' : ok ? `Ubuntu is ready (${info.distro}).` : info.reason;
    $('#ub-now').textContent = NOW[ubuntuMode];
    $('#ub-replace').disabled = !ok || busy;
    $('#ub-add').disabled = !ok || busy;
    $('#ub-install').hidden = !(info && info.canInstall);
    $('#ub-check').hidden = !info || ok || !info.canInstall;
    $('#ub-off').hidden = ubuntuMode === 'off';
    $('#ub-off').textContent = ubuntuMode === 'replace' ? 'Bring back the normal terminal' : 'Remove the Ubuntu tab';
    $('#ub-updates').hidden = !ok;
    $('#ub-updates').disabled = busy;
    $('#ub-uninstall').hidden = !ok;
    $('#ub-uninstall').disabled = busy;
  }

  async function check() {
    info = null; busy = true; render();
    try { info = await api.ubuntuStatus(); } catch { info = { available: false, canInstall: false, reason: 'Could not check for Ubuntu.' }; }
    busy = false; render();
  }

  function open() { say(''); $('#ub-learn-text').hidden = true; $('#ub-learn').textContent = 'Learn more'; box.hidden = false; check(); }
  function close() { box.hidden = true; if (editor) editor.focus(); }

  function choose(mode) {
    ubuntuMode = mode;
    applyUbuntuMode();
    persist();
    close();
    if (mode === 'replace') { showPanel('terminal'); setStatus('The terminal now runs Ubuntu.'); }
    else if (mode === 'add') { showPanel('ubuntu'); setStatus('Added an Ubuntu terminal next to the normal one.'); }
    else {
      // Leave an Ubuntu tab that no longer exists.
      if (document.querySelector('.ptab.active') && document.querySelector('.ptab.active').dataset.view === 'ubuntu') showPanel('terminal');
      setStatus('Back to the normal terminal.');
    }
  }

  $('#mi-ubuntu').addEventListener('click', () => { closeViewMenu(); open(); });
  $('#ub-replace').addEventListener('click', () => choose('replace'));
  $('#ub-add').addEventListener('click', () => choose('add'));
  $('#ub-off').addEventListener('click', () => choose('off'));
  $('#ub-check').addEventListener('click', check);
  $('#ub-install').addEventListener('click', async () => {
    const r = await api.ubuntuInstall();
    say(r && r.error ? r.error : 'A window opened to install Ubuntu. Windows may ask for permission, and may need a restart when it finishes. Then press Check again.', !!(r && r.error));
  });
  $('#ub-uninstall').addEventListener('click', async () => {
    if (busy || !info || !info.available) return;
    if (!confirm(`Uninstall ${info.distro}?\n\nThis permanently deletes Ubuntu and everything saved inside it: its files, its installed programs and its settings. It cannot be undone.\n\nYour Windows files and your BZ Code projects are not touched.`)) return;
    busy = true; render(); say('Removing Ubuntu…');
    if (ubuntuMode !== 'off') { ubuntuMode = 'off'; applyUbuntuMode(); persist(); } // the terminals using it are closed first
    const r = await api.ubuntuUninstall();
    busy = false;
    if (r && r.error) { say(r.error, true); await check(); return; }
    await check();
    say('Ubuntu was removed. The terminal is back to normal.');
    setStatus('Ubuntu was removed.');
  });
  $('#ub-learn').addEventListener('click', () => {
    const t = $('#ub-learn-text');
    t.hidden = !t.hidden;
    $('#ub-learn').textContent = t.hidden ? 'Learn more' : 'Hide info';
  });
  $('#ub-close').addEventListener('click', close);
  box.addEventListener('click', (e) => { if (e.target.id === 'ub-modal') close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });

  // ----- Updates for the packages inside Ubuntu -----
  const uu = $('#uu-modal');
  let uuBusy = false;
  const uuSay = (t, bad) => { const e = $('#uu-status'); e.textContent = t || ''; e.classList.toggle('bad', !!bad); };
  function showUpdates(r) {
    const more = r.count > r.names.length ? `\n…and ${r.count - r.names.length} more` : '';
    $('#uu-sub').textContent = `${r.count} package${r.count === 1 ? '' : 's'} in Ubuntu can be updated.`;
    $('#uu-list').textContent = r.names.join('\n') + more;
    uuSay('Updating runs in the background. You can keep working, and BZ Code will tell you when it is done.');
    $('#uu-go').hidden = false;
    $('#uu-go').disabled = false;
    $('#uu-later').textContent = 'Not now';
    uu.hidden = false;
  }
  async function checkUbuntuUpdates(manual) {
    if (uuBusy) return;
    if (manual) { say('Checking Ubuntu for updates… this can take a few seconds.'); busy = true; render(); }
    let r;
    try { r = await api.ubuntuCheckUpdates(); } catch { r = { error: 'Could not check Ubuntu for updates.' }; }
    if (manual) { busy = false; render(); }
    if (!r || r.error) { if (manual) say(r ? r.error : '', true); return; } // checking by itself stays quiet when it fails
    if (r.count > 0) { if (manual) say(''); showUpdates(r); }
    else if (manual) say(`${r.distro} is up to date.`);
  }
  $('#ub-updates').addEventListener('click', () => checkUbuntuUpdates(true));
  $('#uu-later').addEventListener('click', () => { if (!uuBusy) uu.hidden = true; });
  $('#uu-go').addEventListener('click', async () => {
    if (uuBusy) return;
    uuBusy = true;
    $('#uu-go').disabled = true; $('#uu-later').disabled = true;
    uuSay('Starting…');
    const r = await api.ubuntuUpdate();
    uuBusy = false;
    $('#uu-later').disabled = false;
    $('#uu-later').textContent = 'Close';
    if (r && r.error) { uuSay(r.error, true); $('#uu-go').disabled = false; return; }
    $('#uu-go').hidden = true;
    uuSay('Ubuntu is up to date.');
    setStatus('Ubuntu was updated.');
  });
  api.onUbuntuProgress((t) => { if (uuBusy) uuSay(t); });
  uu.addEventListener('click', (e) => { if (e.target.id === 'uu-modal' && !uuBusy) uu.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !uu.hidden && !uuBusy) uu.hidden = true; });

  // Once each time BZ Code starts, but only when Ubuntu is actually in use (it is started in the background to look).
  setTimeout(() => { if (ubuntuMode !== 'off') checkUbuntuUpdates(false); }, 9000);
})();
