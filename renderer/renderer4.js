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

// ---------- "What's new" tour (shows once after each update; Settings > What's new... replays it) ----------
// Add one entry for every release (newest last). The main Tutorial tour in renderer2.js is kept up to date separately.
(function () {
  const WHATS_NEW = {
    '1.9.0': [
      { title: 'Optional AI assistant', body: `<ul>
        <li>Open <b>⚙ Settings → AI</b>, choose <b>AI assistant…</b> and press <b>Install</b>. It is not installed unless you choose it. Your computer is tested first, and you are told which size fits it.</li>
        <li>It runs only on your computer. Your code is never sent anywhere.</li></ul>` },
      { title: 'AI code completion and recommendations', body: `<ul>
        <li>Two separate settings in the same <b>AI</b> drop-down, both off until you turn them on:</li>
        <li><b>AI code completion</b> shows grey text after your cursor. Press <kbd>Tab</kbd> to take it.</li>
        <li><b>AI code recommendations</b> adds an idea to the suggestion list as you type.</li>
        <li>Until the AI is installed, only <b>AI assistant…</b> shows. After you install it, <b>Code suggestions</b> moves into the <b>AI</b> drop-down too, next to the two AI settings.</li>
        <li>The AI is updated on its own, apart from BZ Code. Use <b>Check for AI updates</b> in the same menu.</li></ul>` },
      { title: "What's new tour", body: `<ul>
        <li>After every update, a short tour like this one shows what changed.</li>
        <li>Replay it any time from <b>⚙ Settings → What's new…</b>. The main <b>Tutorial…</b> tour is kept up to date too.</li></ul>` },
    ],
  };
  const SEEN_KEY = 'bz-whatsnew-seen';
  const getSeen = () => { try { return localStorage.getItem(SEEN_KEY) || ''; } catch { return ''; } };
  const setSeen = (v) => { try { localStorage.setItem(SEEN_KEY, v); } catch { /* not saved: it may show again next time */ } };
  let version = '', list = [], step = 0, box = null;

  const part = (tag, id, cls) => { const e = document.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; return e; };
  function build() {
    if (box) return;
    box = part('div', 'wn-modal'); box.hidden = true;
    const inner = part('div', 'wn-box');
    const act = part('div', null, 'tut-actions');
    const close = part('button', 'wn-close'); close.textContent = 'Close';
    const gap = part('span', null, 'spacer');
    const back = part('button', 'wn-back'); back.textContent = 'Back';
    const next = part('button', 'wn-next', 'primary'); next.textContent = 'Next';
    act.append(close, gap, back, next);
    inner.append(part('div', 'wn-step'), part('h3', 'wn-title'), part('div', 'wn-body'), part('div', 'wn-dots'), act);
    box.appendChild(inner);
    document.body.appendChild(box);
    close.addEventListener('click', finish);
    back.addEventListener('click', () => render(step - 1));
    next.addEventListener('click', () => { if (step >= list.length - 1) finish(); else render(step + 1); });
    document.addEventListener('keydown', (e) => {
      if (box.hidden) return;
      if (e.key === 'Escape') finish();
      else if (e.key === 'ArrowRight') next.click();
      else if (e.key === 'ArrowLeft') back.click();
    });
  }
  function render(n) {
    step = Math.max(0, Math.min(list.length - 1, n));
    const st = list[step];
    $('#wn-step').textContent = `What's new in v${version} · Step ${step + 1} of ${list.length}`;
    $('#wn-title').textContent = st.title;
    $('#wn-body').innerHTML = st.body; // fixed text written above, not user input
    $('#wn-dots').replaceChildren(...list.map((_, i) => { const d = document.createElement('i'); if (i === step) d.className = 'on'; return d; }));
    $('#wn-back').disabled = step === 0;
    $('#wn-next').textContent = step === list.length - 1 ? 'Done' : 'Next';
  }
  function finish() { box.hidden = true; setSeen(version); if (editor) editor.focus(); }

  async function open() {
    if (!version) version = await api.appVersion().catch(() => '');
    list = WHATS_NEW[version] || [];
    if (!list.length) { startTutorial(); return; } // nothing written for this version (for example a test build)
    build();
    render(0);
    box.hidden = false;
  }
  $('#mi-whatsnew').addEventListener('click', () => { closeViewMenu(); open(); });

  // After an update, show what changed once. People who have never seen the welcome tour (brand new) are skipped.
  setTimeout(async () => {
    try {
      const s = await sessionPromise;
      version = await api.appVersion();
      if (!version) return;
      if (!(s && s.tutorialSeen === true)) { setSeen(version); return; }
      if (getSeen() !== version && WHATS_NEW[version]) open(); else setSeen(version);
    } catch { /* never get in the way of starting */ }
  }, 1800);
})();
