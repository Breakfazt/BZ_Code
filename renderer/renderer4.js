// ---------- Update available (checked once each time BZ Code starts) ----------
(function () {
  const box = $('#up-modal');
  let busy = false;
  const status = (t, bad) => { const s = $('#up-status'); s.textContent = t || ''; s.classList.toggle('bad', !!bad); };
  // Shows the "What's new" part of the release description as plain text.
  const prettyNotes = (md) => {
    const m = /^#{1,3}\s*what'?s new\s*$([\s\S]*?)(?=^#{1,3}\s|\s*$(?![\s\S]))/im.exec(md);
    return (m ? m[1] : md).replace(/^\s*[-*]\s+/gm, '• ').replace(/[*`]/g, '').trim();
  };
  const close = () => { if (!busy) box.hidden = true; };

  function show(u) {
    $('#up-sub').textContent = `You have ${u.current}. The newest version is ${u.version}.`;
    $('#up-notes').textContent = prettyNotes(u.notes || '');
    status(u.canInstall ? 'BZ Code will close and open again by itself when the update is installed. Your files are saved first.' : 'This copy cannot update itself. Open the download page to get the new version.');
    $('#up-go').hidden = !u.canInstall;
    $('#up-page').hidden = u.canInstall;
    box.hidden = false;
  }

  $('#up-later').addEventListener('click', close);
  $('#up-page').addEventListener('click', () => api.updateOpenPage());
  $('#up-go').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('#up-go').disabled = true; $('#up-later').disabled = true;
    try {
      status('Saving your files…');
      try { await saveAll(); } catch (e) { status('Could not save, so the update was not started: ' + cleanErr(e), true); busy = false; return; }
      status('Starting…');
      const r = await api.updateInstall();
      if (r && r.error) { status(r.error, true); busy = false; $('#up-page').hidden = false; return; }
      status('Restarting…'); // the window closes by itself now
    } finally {
      $('#up-go').disabled = false; $('#up-later').disabled = false;
    }
  });
  api.onUpdateProgress((t) => { if (!box.hidden) status(t); });
  box.addEventListener('click', (e) => { if (e.target.id === 'up-modal') close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });

  // Give the window a moment to settle (and the welcome tour to appear) before asking.
  setTimeout(async () => {
    let u = null;
    try { u = await api.updateCheck(); } catch { /* offline: say nothing */ }
    if (u) show(u);
  }, 2500);
})();
