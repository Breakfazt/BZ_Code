// ---------- AI assistant menu (Settings > AI > AI assistant...) and its two settings ----------
// Nothing is downloaded or started until you press Install. Reading the small "is it installed" note at start is the only thing done early.
(function () {
  const box = $('#ai-modal');
  let st = null;          // answer of api.aiStatus()
  let working = false;
  let spinTimer = null;
  let haveUpdate = false; // a newer AI was found
  const say = (t, bad) => { const r = $('#ai-result'); r.textContent = t || ''; r.classList.toggle('bad', !!bad); };

  function render() {
    $('#ai-state').textContent = !st ? 'Checking…'
      : st.ready ? `Installed: the ${st.name} AI. ${{ great: 'It runs very smoothly on your computer.', ok: 'It runs well on your computer.', barely: 'It runs slowly on your computer.' }[st.verdict] || ''}`
      : st.canInstall ? 'Not installed.' : st.reason;
    $('#ai-install').hidden = !st || st.ready || !st.canInstall || working;
    $('#ai-uninstall').hidden = !st || !st.ready || working;
    $('#ai-better').hidden = !st || !st.canTryBetter || working;
    $('#ai-update').hidden = !st || !st.ready || working || haveUpdate;
    $('#ai-doupdate').hidden = !st || !st.ready || working || !haveUpdate;
    $('#ai-stop').hidden = !working;
    $('#ai-close').disabled = working;
    $('#ai-work').hidden = !working;
    if (!working) { $('#ai-ask').hidden = true; setSpin(false); }
  }

  async function refresh() {
    try { st = await api.aiStatus(); } catch { st = { ready: false, canInstall: false, reason: 'Could not check the AI assistant.' }; }
    if (!st.ready) { aiCompletion = false; aiRecs = false; }
    if (window.bzAiLayout) window.bzAiLayout(!!st.ready);
    updateToggleButton();
    if (editor) applyCompletionSetting();
    render();
  }

  function setSpin(on) {
    clearTimeout(spinTimer);
    if (!on) { $('#ai-spin').hidden = true; return; }
    // the little animation only appears when a step is taking a moment
    spinTimer = setTimeout(() => { $('#ai-spin').hidden = false; }, 600);
  }

  api.onAiProgress((p) => {
    if (p.stage === 'done') {
      working = false;
      say(p.text, !p.ok);
      refresh();
      return;
    }
    working = true;
    if (p.stage === 'ask') {
      setSpin(false);
      $('#ai-ask').hidden = false;
      $('#ai-q').textContent = p.text;
      const a = $('#ai-answers');
      a.textContent = '';
      for (const b of p.buttons) {
        const el = document.createElement('button');
        el.textContent = b.label;
        el.addEventListener('click', () => { $('#ai-ask').hidden = true; api.aiAnswer(b.id); });
        a.appendChild(el);
      }
      render();
      $('#ai-work').hidden = true; // the question replaces the progress line
      return;
    }
    $('#ai-ask').hidden = true;
    $('#ai-text').textContent = p.text;
    const hasBar = typeof p.pct === 'number';
    $('#ai-bar').hidden = !hasBar;
    if (hasBar) $('#ai-fill').style.width = p.pct + '%';
    setSpin(!!p.busy);
    render();
  });

  function open(note) {
    haveUpdate = false;
    say(note || '', !!note);
    $('#ai-learn-text').hidden = true;
    $('#ai-learn').textContent = 'Learn more';
    box.hidden = false;
    refresh();
  }
  function close() { if (!working) box.hidden = true; }

  async function start(fn) {
    working = true; say(''); $('#ai-text').textContent = 'Starting…'; $('#ai-bar').hidden = true; render();
    try { await fn(); } catch (e) { working = false; say('Something went wrong: ' + e.message, true); refresh(); }
  }

  $('#mi-ai').addEventListener('click', () => { closeViewMenu(); open(); });
  $('#ai-learn').addEventListener('click', () => {
    const t = $('#ai-learn-text');
    t.hidden = !t.hidden;
    $('#ai-learn').textContent = t.hidden ? 'Learn more' : 'Hide info';
  });
  // "Learn more" shows where the AI comes from, with a link that opens the project page in the browser.
  { const p = $('#ai-learn-text').lastElementChild, a = document.createElement('a');
    a.href = '#'; a.textContent = 'github.com/Breakfazt/BZ_AI';
    a.addEventListener('click', (e) => { e.preventDefault(); api.ghOpen('https://github.com/Breakfazt/BZ_AI'); });
    p.append(' Project page: ', a); }
  $('#ai-install').addEventListener('click', () => start(() => api.aiInstall()));
  $('#ai-better').addEventListener('click', () => start(() => api.aiTryBetter()));
  $('#ai-update').addEventListener('click', async () => {
    say('Checking for a newer AI…');
    const r = await api.aiCheckUpdate();
    haveUpdate = !!r.newer;
    say(r.text, !r.ok);
    render();
  });
  $('#ai-doupdate').addEventListener('click', () => { haveUpdate = false; start(() => api.aiUpdate()); });
  $('#ai-stop').addEventListener('click', () => { $('#ai-text').textContent = 'Stopping…'; api.aiCancel(); });
  $('#ai-uninstall').addEventListener('click', async () => {
    if (!confirm('Remove the AI assistant and delete its files? You can install it again later.')) return;
    const r = await api.aiUninstall();
    aiCompletion = false; aiRecs = false; persist(); updateToggleButton(); if (editor) applyCompletionSetting();
    say(r.text, !r.ok);
    refresh();
  });
  $('#ai-close').addEventListener('click', close);
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });

  // The two settings are independent. They only turn on when the AI is installed and was tested on this computer.
  async function toggle(which) {
    await refresh();
    if (!st || !st.ready) return open('Install the AI assistant first. Your computer is tested before it can be turned on.');
    if (which === 'complete') aiCompletion = !aiCompletion; else aiRecs = !aiRecs;
    updateToggleButton();
    if (editor) applyCompletionSetting();
    setStatus(which === 'complete' ? (aiCompletion ? 'AI code completion on' : 'AI code completion off') : (aiRecs ? 'AI code recommendations on' : 'AI code recommendations off'));
    persist();
  }
  $('#mi-ai-complete').addEventListener('click', () => { closeViewMenu(); toggle('complete'); });
  $('#mi-ai-recs').addEventListener('click', () => { closeViewMenu(); toggle('recs'); });

  // At start: if the AI is not there (removed, or never installed) the two settings are forced off.
  setTimeout(refresh, 1500);
})();

// ---------- One "AI" drop-down in Settings that holds the three AI items ----------
// The items keep their own ids and click handlers; this only groups them under one heading that opens and closes.
(function () {
  const items = ['mi-ai', 'mi-ai-complete', 'mi-ai-recs'].map((id) => $('#' + id));
  const menu = $('#view-menu');
  const head = document.createElement('button');
  head.className = 'menu-item';
  head.id = 'mi-ai-group';
  head.innerHTML = '<span class="chk">▸</span><span class="mi-text"><span class="mi-label">AI</span><small class="mi-desc">The optional AI assistant that runs on your computer. Once it is installed, its code completion and code recommendations settings show here too, together with Code suggestions.</small></span>';
  const sub = document.createElement('div');
  sub.id = 'ai-sub';
  sub.hidden = true;
  items[0].parentNode.insertBefore(head, items[0]);
  items[0].parentNode.insertBefore(sub, items[0]);
  for (const it of items) sub.appendChild(it);
  // Until the AI is installed only "AI assistant…" shows here, and Code suggestions stays in the main list.
  // Once it is installed, the two AI settings appear and Code suggestions moves in next to them.
  const complete = $('#mi-complete');
  const home = complete.nextSibling; // where Code suggestions lives until then
  const abilities = [$('#mi-ai-complete'), $('#mi-ai-recs')];
  window.bzAiLayout = (ready) => {
    for (const b of abilities) b.hidden = !ready;
    if (ready) sub.insertBefore(complete, abilities[0]);
    else if (complete.parentNode !== home.parentNode) home.parentNode.insertBefore(complete, home);
  };
  window.bzAiLayout(false);
  const set = (open) => { sub.hidden = !open; head.querySelector('.chk').textContent = open ? '▾' : '▸'; };
  head.addEventListener('click', () => set(sub.hidden));
  new MutationObserver(() => { if (menu.hidden) set(false); }).observe(menu, { attributes: true, attributeFilter: ['hidden'] }); // starts folded each time
})();
