// ---------- v2.0 part 2: the AI page (rail AI button), the chat, and cloud AI accounts ----------
// The AI page holds every AI setting: the local AI (install, update, remove), cloud accounts, the chat, and the two AI abilities.
// Nothing is downloaded or started until you ask. Reading the small "is it installed" note at start is the only thing done early.
(function () {
  const page = $('#ai-page'), main = $('#main');
  let st = null;            // answer of api.aiStatus()
  let accounts = [];        // cloud accounts (keys stay in the main process; only the last 4 characters come here)
  let canStore = true;
  let working = false, spinTimer = null, haveUpdate = false;
  let tab = 'overview';
  const say = (t, bad) => { const r = $('#ai-result'); r.textContent = t || ''; r.classList.toggle('bad', !!bad); };
  const connected = () => accounts.filter((a) => a.connected);
  const basename = (p) => String(p || '').split(/[\\/]/).pop();

  // ===== local AI install / update / remove (same steps as before, now on the page) =====
  function render() {
    $('#ai-state').textContent = !st ? 'Checking…'
      : st.ready ? `Installed: the ${st.name} AI. ${{ great: 'It runs very smoothly on your computer.', ok: 'It runs well on your computer.', barely: 'It runs slowly on your computer.' }[st.verdict] || ''}`
      : st.canInstall ? 'Not installed.' : st.reason;
    const t = st && st.ready ? st.tier : null;
    $('#ai-install').hidden = !st || st.ready || !st.canInstall || working;
    $('#ai-uninstall').hidden = !st || !st.ready || working;
    for (const k of ['standard', 'better', 'lite']) $('#pill-' + k).hidden = t !== k;
    $('#ai-uninstall').parentNode.insertBefore($('#ai-uninstall'), null);
    // Better: "Check my PC" tests and offers the Better size once the Standard AI works; before that it points at Install
    $('#ai-better').hidden = !!(t === 'better') || working;
    $('#ai-better').classList.toggle('primary', !!(st && st.canTryBetter));
    // the Uninstall button sits in whichever row is installed
    const row = t ? ($('#pill-' + t).parentNode) : $('#ai-install').parentNode;
    if (t) row.appendChild($('#ai-uninstall'));
    else $('#ai-install').parentNode.appendChild($('#ai-uninstall'));
    $('#ai-update').hidden = !st || !st.ready || working || haveUpdate;
    $('#ai-doupdate').hidden = !st || !st.ready || working || !haveUpdate;
    $('#ai-stop').hidden = !working;
    $('#ai-work').hidden = !working;
    if (!working) { $('#ai-ask').hidden = true; setSpin(false); }
    sync();
  }
  async function refresh() {
    try { st = await api.aiStatus(); } catch { st = { ready: false, canInstall: false, reason: 'Could not check the AI assistant.' }; }
    if (!st.ready) { aiCompletion = false; aiRecs = false; }
    updateToggleButton();
    if (editor) applyCompletionSetting();
    render();
  }
  function setSpin(on) {
    clearTimeout(spinTimer);
    if (!on) { $('#ai-spin').hidden = true; return; }
    spinTimer = setTimeout(() => { $('#ai-spin').hidden = false; }, 600);
  }
  api.onAiProgress((p) => {
    if (p.stage === 'done') { working = false; say(p.text, !p.ok); refresh(); return; }
    working = true;
    if (p.stage === 'ask') {
      setSpin(false);
      $('#ai-ask').hidden = false;
      $('#ai-q').textContent = p.text;
      const a = $('#ai-answers'); a.textContent = '';
      for (const b of p.buttons) {
        const el = document.createElement('button');
        el.textContent = b.label;
        el.addEventListener('click', () => { $('#ai-ask').hidden = true; api.aiAnswer(b.id); });
        a.appendChild(el);
      }
      render();
      $('#ai-work').hidden = true;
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
  async function start(fn) {
    working = true; say(''); $('#ai-text').textContent = 'Starting…'; $('#ai-bar').hidden = true; render();
    try { await fn(); } catch (e) { working = false; say('Something went wrong: ' + e.message, true); refresh(); }
  }
  const projPage = () => api.ghOpen('https://github.com/Breakfazt/BZ_AI');
  $('#ai-install').addEventListener('click', () => start(() => api.aiInstall()));
  $('#ai-better').addEventListener('click', () => {
    if (st && st.canTryBetter) return start(() => api.aiTryBetter());
    if (st && st.canTryBetterAnyway) {
      if (!confirm(st.betterReason + '\n\nTry the Better AI anyway? This downloads several GB and tests it. Standard stays until you accept the result.')) return;
      return start(() => api.aiTryBetter());
    }
    say((st && st.betterReason) || 'Install the local AI first.', false); // tells you why instead of doing nothing
  });
  $('#ai-update').addEventListener('click', async () => {
    say('Checking for a newer AI…');
    const r = await api.aiCheckUpdate();
    haveUpdate = !!r.newer; say(r.text, !r.ok); render();
  });
  $('#ai-doupdate').addEventListener('click', () => { haveUpdate = false; start(() => api.aiUpdate()); });
  $('#ai-stop').addEventListener('click', () => { $('#ai-text').textContent = 'Stopping…'; api.aiCancel(); });
  $('#ai-uninstall').addEventListener('click', async () => {
    if (!confirm('Remove the local AI and delete its files? You can install it again later.')) return;
    const r = await api.aiUninstall();
    aiCompletion = false; aiRecs = false; persist(); updateToggleButton(); if (editor) applyCompletionSetting();
    say(r.text, !r.ok); refresh();
  });
  $('#ai-proj').addEventListener('click', (e) => { e.preventDefault(); projPage(); });
  $('#aip-proj2').addEventListener('click', projPage);

  // ===== abilities (need the local AI) =====
  async function toggleAbility(which) {
    await refresh();
    if (!st || !st.ready) { showTab('overview'); say('Install the local AI first. Your computer is tested before it can be turned on.', true); return; }
    if (which === 'complete') aiCompletion = !aiCompletion; else aiRecs = !aiRecs;
    updateToggleButton();
    if (editor) applyCompletionSetting();
    setStatus(which === 'complete' ? (aiCompletion ? 'AI code completion on' : 'AI code completion off') : (aiRecs ? 'AI code recommendations on' : 'AI code recommendations off'));
    persist();
  }
  for (const el of document.querySelectorAll('.ab-complete')) el.addEventListener('click', (e) => { e.preventDefault(); toggleAbility('complete'); });
  for (const el of document.querySelectorAll('.ab-recs')) el.addEventListener('click', (e) => { e.preventDefault(); toggleAbility('recs'); });

  // ===== cloud accounts =====
  async function loadAccounts() {
    try { const r = await api.chatAccounts(); accounts = r.accounts || []; canStore = r.canStore !== false; } catch { accounts = []; }
    renderAccounts(); sync();
  }
  function renderAccounts() {
    $('#aip-warn').hidden = canStore;
    const box = $('#aip-accs');
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // never wipe a key being typed
    box.textContent = '';
    for (const a of accounts) {
      const c = document.createElement('div'); c.className = 'aip-card';
      const h = document.createElement('h3'); h.textContent = a.name; c.appendChild(h);
      const s = document.createElement('p'); s.className = 'aip-status';
      s.textContent = a.connected ? `Connected (key ending ${a.last4})` : 'Not connected';
      c.appendChild(s);
      if (a.connected && a.models.length) {
        const sel = document.createElement('select');
        for (const m of a.models) { const o = document.createElement('option'); o.value = m; o.textContent = m; if (m === a.model) o.selected = true; sel.appendChild(o); }
        sel.addEventListener('change', async () => { const r = await api.chatSetModel(a.id, sel.value); accounts = r.accounts; sync(); });
        const l = document.createElement('label'); l.textContent = 'Model: '; l.appendChild(sel); c.appendChild(l);
      }
      let base = null;
      if (a.needsBase) {
        base = document.createElement('input'); base.type = 'text'; base.placeholder = 'Provider address, for example https://api.example.com/v1'; base.value = a.base || ''; c.appendChild(base);
      }
      const key = document.createElement('input'); key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false;
      key.placeholder = a.connected ? 'Paste a new key to replace it' : 'Paste your key here'; c.appendChild(key);
      const msg = document.createElement('p'); msg.className = 'aip-msg';
      const row = document.createElement('div'); row.className = 'aip-row';
      const go = document.createElement('button'); go.className = 'primary'; go.textContent = a.connected ? 'Replace key' : 'Connect'; go.disabled = !canStore;
      go.addEventListener('click', async () => {
        go.disabled = true; msg.className = 'aip-msg'; msg.textContent = 'Checking the key…';
        const r = await api.chatSaveKey({ provider: a.id, key: key.value, base: base ? base.value : '' });
        key.value = '';
        if (r.ok) { accounts = r.accounts; renderAccounts(); sync(); } else { go.disabled = !canStore; msg.className = 'aip-msg bad'; msg.textContent = r.error; }
      });
      row.appendChild(go);
      if (a.hasKeyPage) { const g = document.createElement('button'); g.textContent = 'Get a key'; g.addEventListener('click', () => api.chatOpenKeyPage(a.id)); row.appendChild(g); }
      if (a.connected) { const rm = document.createElement('button'); rm.textContent = 'Remove'; rm.addEventListener('click', async () => { const r = await api.chatRemoveKey(a.id); accounts = r.accounts; renderAccounts(); sync(); }); row.appendChild(rm); }
      c.appendChild(row); c.appendChild(msg);
      box.appendChild(c);
    }
  }

  // ===== the chat (one conversation, shown in the panel and in the Chat tab) =====
  const msgs = [];          // { role, content, error? }
  let curChat = null;       // the saved chat being shown (made on the first message)
  const MAX_CHATS = 10;
  // closed warning stays closed for good (saved with the session)
  // Saves the chat. Ten chats are kept; making an eleventh removes the one that was touched (opened or written in) longest ago.
  function saveChat() {
    const keep = msgs.filter((m) => !m.error).map((m) => ({ role: m.role, content: m.content })).slice(-40);
    if (!keep.length) return;
    if (!curChat) {
      const first = keep.find((m) => m.role === 'user');
      curChat = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: ((first && first.content) || 'Chat').replace(/\s+/g, ' ').slice(0, 40), updated: Date.now(), msgs: keep };
      aiChats.push(curChat);
    }
    curChat.msgs = keep; curChat.updated = Date.now();
    while (aiChats.length > MAX_CHATS) {
      let oldest = null; for (const c of aiChats) if (c !== curChat && (!oldest || c.updated < oldest.updated)) oldest = c;
      if (!oldest) break; aiChats.splice(aiChats.indexOf(oldest), 1);
    }
    persist();
  }
  function newChat() { if (sending) return; msgs.length = 0; curChat = null; drawAll(); }
  function openChat(id) {
    const c = aiChats.find((x) => x.id === id); if (!c || sending) return;
    msgs.length = 0; for (const m of c.msgs) msgs.push({ role: m.role, content: m.content });
    curChat = c; c.updated = Date.now(); persist(); drawAll();
  }
  function deleteChat(id) {
    const i = aiChats.findIndex((x) => x.id === id); if (i < 0) return;
    if (aiChats[i] === curChat) { curChat = null; msgs.length = 0; }
    aiChats.splice(i, 1); persist(); drawAll();
  }
  let sending = false;
  const views = [];         // { root, log, srcSel, modelSel, ctx, input, send }
  function sources() {
    const out = [];
    if (st && st.ready) out.push({ id: 'local', label: `Local AI (${st.name})` });
    for (const a of connected()) out.push({ id: a.id, label: a.name });
    return out;
  }
  const curSrc = () => { const s = sources(); return (s.find((x) => x.id === aiChatSrc) || s[0] || {}).id || ''; };

  function renderText(el, text) {
    // plain text with fenced code blocks; everything is set as text, never as markup
    const parts = String(text).split('```');
    parts.forEach((part, i) => {
      if (i % 2 === 0) { if (part.trim()) { const p = document.createElement('div'); p.className = 'cm-text'; p.textContent = part.replace(/^\n+|\n+$/g, ''); el.appendChild(p); } return; }
      const code = part.replace(/^[^\n]*\n/, '').replace(/\n$/, '');
      const wrap = document.createElement('div'); wrap.className = 'cm-code';
      const pre = document.createElement('pre'); pre.textContent = code;
      const cp = document.createElement('button'); cp.textContent = 'Copy';
      cp.addEventListener('click', () => { navigator.clipboard.writeText(code).then(() => { cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1200); }).catch(() => {}); });
      const ins = document.createElement('button'); ins.textContent = 'Insert'; ins.className = 'cm-ins'; ins.title = 'Put this code into the open file, at your cursor';
      ins.addEventListener('click', () => {
        if (!editor || !active) { setStatus('Open a file first, then press Insert.'); return; }
        editor.executeEdits('ai-chat', [{ range: editor.getSelection(), text: code, forceMoveMarkers: true }]);
        setStatus('Inserted the code into ' + basename(active)); ins.textContent = 'Inserted'; setTimeout(() => { ins.textContent = 'Insert'; }, 1500);
      });
      wrap.append(ins, cp, pre); el.appendChild(wrap);
    });
  }
  function drawChat(v) {
    const log = v.log; log.textContent = '';
    if (!sources().length) {
      const e = document.createElement('div'); e.className = 'cm-empty';
      e.innerHTML = '<p><b>No AI is connected yet.</b></p><p>Connect a cloud account (Claude, ChatGPT, Gemini or another provider), or install the local AI.</p>';
      const b1 = document.createElement('button'); b1.className = 'primary'; b1.textContent = 'Add a cloud AI account'; b1.addEventListener('click', () => open('accounts'));
      const b2 = document.createElement('button'); b2.textContent = 'Get the Better AI'; b2.addEventListener('click', () => open('help'));
      e.append(b1, b2); log.appendChild(e);
    } else if (!msgs.length) {
      const e = document.createElement('div'); e.className = 'cm-empty'; e.textContent = 'Ask anything about your code.'; log.appendChild(e);
    }
    for (const m of msgs) {
      const d = document.createElement('div'); d.className = 'cm ' + (m.role === 'user' ? 'me' : 'ai') + (m.error ? ' bad' : '');
      renderText(d, m.content);
      if (m.used && m.used.length) { const u = document.createElement('div'); u.className = 'cm-used'; u.textContent = 'Used tools: ' + [...new Set(m.used)].join(', '); d.appendChild(u); }
      log.appendChild(d);
    }
    if (sending) { const d = document.createElement('div'); d.className = 'cm ai wait'; d.textContent = 'Thinking…'; log.appendChild(d); }
    log.scrollTop = log.scrollHeight;
    const none = !sources().length;
    v.input.disabled = none; v.send.disabled = none || sending;
  }
  function fillSources(v) {
    const list = sources(), cur = curSrc();
    v.srcSel.textContent = '';
    for (const s of list) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.label; if (s.id === cur) o.selected = true; v.srcSel.appendChild(o); }
    v.srcSel.hidden = !list.length;
    const acc = accounts.find((a) => a.id === cur);
    v.modelSel.textContent = '';
    if (acc && acc.models.length) { for (const m of acc.models) { const o = document.createElement('option'); o.value = m; o.textContent = m; if (m === acc.model) o.selected = true; v.modelSel.appendChild(o); } }
    v.modelSel.hidden = !(acc && acc.models.length);
    v.root.querySelector('.ch-note').hidden = cur !== 'local' || aiLocalWarnClosed;
  }
  async function send(v) {
    const text = v.input.value.trim();
    if (!text || sending) return;
    const src = curSrc(); if (!src) return;
    v.input.value = ''; msgs.push({ role: 'user', content: text }); saveChat(); sending = true; drawAll();
    let context = null;
    if (v.ctx.checked && editor && active) context = { name: basename(active), text: editor.getValue() };
    const history = msgs.filter((m) => !m.error).map((m) => ({ role: m.role, content: m.content }));
    let r;
    try {
      r = src === 'local' ? await api.aiChat({ messages: history, context }) : await api.chatSend({ provider: src, messages: history, context, useTools: true });
    } catch (e) { r = { ok: false, error: e.message }; }
    sending = false;
    msgs.push(r && r.ok ? { role: 'assistant', content: r.text, used: r.used || [] } : { role: 'assistant', content: (r && r.error) || 'The AI did not answer.', error: true });
    saveChat();
    drawAll();
  }
  function mkChat(root) {
    root.innerHTML = '<div class="ch-top"><div class="ch-r1"><select class="ch-src"></select><select class="ch-model"></select></div><div class="ch-r2"><label class="ch-ctx"><input type="checkbox"> Include open file</label><span class="ch-btns"><button class="ch-hist-btn" title="Your saved chats">History</button><button class="ch-clear" title="Start a new chat">New chat</button></span></div></div><div class="ch-note" hidden><span>The local AI cannot use tools or read your project files. It only sees the open file when "Include open file" is ticked, and it can make up answers. Pick a cloud account above to use tools.</span><button class="ch-note-x" title="Close this warning" aria-label="Close this warning">✕</button></div><div class="ch-hist" hidden></div><div class="ch-log"></div><div class="ch-in"><textarea rows="2" placeholder="Ask the AI… (Enter to send, Shift+Enter for a new line)"></textarea><button class="primary ch-send">Send</button></div>';
    const v = { root, log: root.querySelector('.ch-log'), srcSel: root.querySelector('.ch-src'), modelSel: root.querySelector('.ch-model'), ctx: root.querySelector('.ch-ctx input'), input: root.querySelector('textarea'), send: root.querySelector('.ch-send') };
    v.srcSel.addEventListener('change', () => { aiChatSrc = v.srcSel.value; persist(); drawAll(); });
    v.modelSel.addEventListener('change', async () => { const r = await api.chatSetModel(curSrc(), v.modelSel.value); accounts = r.accounts; drawAll(); renderAccounts(); });
    root.querySelector('.ch-note-x').addEventListener('click', () => { aiLocalWarnClosed = true; persist(); drawAll(); });
    v.hist = root.querySelector('.ch-hist');
    v.root.querySelector('.ch-clear').addEventListener('click', () => { newChat(); v.hist.hidden = true; });
    v.root.querySelector('.ch-hist-btn').addEventListener('click', () => { v.hist.hidden = !v.hist.hidden; drawHist(v); });
    v.send.addEventListener('click', () => send(v));
    v.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(v); } e.stopPropagation(); });
    views.push(v); return v;
  }
  function drawHist(v) {
    const h = v.hist; if (!h) return; h.textContent = '';
    const note = document.createElement('div'); note.className = 'hist-note';
    note.textContent = `Saved chats: ${aiChats.length} of ${MAX_CHATS}. A new chat after ${MAX_CHATS} removes the one you have not touched the longest.`; h.appendChild(note);
    if (!aiChats.length) { const e = document.createElement('div'); e.className = 'hist-empty'; e.textContent = 'Nothing saved yet. Chats save by themselves as you write.'; h.appendChild(e); }
    for (const c of [...aiChats].sort((a, b) => b.updated - a.updated)) {
      const row = document.createElement('div'); row.className = 'hist-row' + (c === curChat ? ' on' : '');
      const t = document.createElement('button'); t.className = 'hist-open';
      const when = new Date(c.updated); t.textContent = c.title; t.title = when.toLocaleString();
      const d = document.createElement('small'); d.textContent = when.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); t.appendChild(d);
      t.addEventListener('click', () => { openChat(c.id); for (const x of views) x.hist.hidden = true; });
      const x = document.createElement('button'); x.className = 'hist-del'; x.textContent = '✕'; x.title = 'Delete this chat'; x.addEventListener('click', () => deleteChat(c.id));
      row.append(t, x); h.appendChild(row);
    }
  }
  function drawAll() { for (const v of views) { fillSources(v); drawChat(v); if (v.hist && !v.hist.hidden) drawHist(v); } }
  mkChat($('#aip-chat')); mkChat($('#cp-chat'));

  // ===== the page itself =====
  function sync() {
    $('#aip-panel').checked = !!aiChatPanel;
    const ready = !!(st && st.ready);
    for (const el of document.querySelectorAll('.ab-complete')) { el.checked = !!aiCompletion; el.disabled = !ready; }
    for (const el of document.querySelectorAll('.ab-recs')) { el.checked = !!aiRecs; el.disabled = !ready; }
    for (const el of document.querySelectorAll('.ab-note')) el.textContent = ready ? 'Both start off. Turn on the ones you want.' : 'Install the local AI first. The two abilities stay off until then.';
    drawCloud();
    drawAll();
    $('#chat-panel').hidden = !aiChatPanel || main.classList.contains('ai-open'); // only beside your files, not on the AI or Servers pages
    window.dispatchEvent(new Event('resize'));
  }
  function drawCloud() {
    const box = $('#aip-cloud'); box.textContent = '';
    for (const a of accounts) {
      const line = document.createElement('div'); line.className = 'aip-line';
      const l = document.createElement('div'); l.className = 'aip-l';
      l.innerHTML = '<b></b><small></small>'; l.firstChild.textContent = a.name;
      l.lastChild.textContent = a.connected ? 'Connected with an API key' : (a.needsBase ? 'Any AI with an API key' : '');
      const r = document.createElement('div'); r.className = 'aip-r';
      if (a.connected) { const pl = document.createElement('span'); pl.className = 'aip-pill'; pl.textContent = 'Connected'; r.appendChild(pl); }
      const b = document.createElement('button'); b.textContent = a.connected ? 'Manage' : (a.needsBase ? 'Add account' : 'Use a key'); if (!a.connected) b.className = 'primary';
      b.addEventListener('click', () => showTab('accounts')); r.appendChild(b);
      line.append(l, r); box.appendChild(line);
    }
    // the pills at the top of the page
    const c = connected();
    $('#aip-pills').textContent = '';
    if (st && st.ready) { const p = document.createElement('span'); p.className = 'aip-pill'; p.textContent = `Local AI: ${st.name} installed`; $('#aip-pills').appendChild(p); }
    for (const a of c) { const p = document.createElement('span'); p.className = 'aip-pill alt'; p.textContent = `${a.name} connected`; $('#aip-pills').appendChild(p); }
  }
  window.bzAiSync = sync;
  const isOpen = () => !page.hidden;
  function showTab(t) {
    tab = t;
    for (const b of document.querySelectorAll('#aip-tabs button')) b.classList.toggle('on', b.dataset.t === t);
    for (const s of document.querySelectorAll('#aip-body > section')) s.hidden = s.dataset.p !== t;
    if (t === 'accounts') loadAccounts();
    if (t === 'tools' && window.bzToolsRefresh) window.bzToolsRefresh();
    if (t === 'chat') { drawAll(); setTimeout(() => $('#aip-chat textarea').focus(), 50); }
  }
  function open(t) {
    if (window.bzCloseSrvPage) window.bzCloseSrvPage();
    if (window.bzCloseVmPage) window.bzCloseVmPage();
    page.hidden = false; main.classList.add('ai-open');
    $('#rail-ai').classList.add('on'); $('#rail-files').classList.remove('on');
    hidePop(); showTab(t || tab); refresh(); loadAccounts(); sync();
  }
  function close() {
    if (!isOpen()) return;
    page.hidden = true; main.classList.remove('ai-open');
    $('#rail-ai').classList.remove('on');
    if (window.bzSuReturn) { window.bzSuReturn = false; $('#su-modal').hidden = false; }
    $('#rail-files').classList.toggle('on', !$('#sidebar').classList.contains('collapsed'));
    sync();
    if (editor) editor.layout();
  }
  window.bzOpenAiPage = open; window.bzCloseAiPage = close; window.bzAiTab = (t) => { if (!isOpen()) open(t); else showTab(t); };
  $('#rail-ai').addEventListener('click', () => { if (isOpen()) close(); else open(); });
  // Files / Search return to the editor first (the file list is not toggled by that same click)
  $('#rail-files').addEventListener('click', (e) => { if (isOpen()) { e.stopImmediatePropagation(); close(); } }, true);
  $('#rail-search').addEventListener('click', () => { if (isOpen()) close(); }, true);
  $('#aip-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) showTab(b.dataset.t); });
  $('#aip-goover').addEventListener('click', () => showTab('overview'));
  $('#aip-panel').addEventListener('change', (e) => { aiChatPanel = e.target.checked; persist(); sync(); });
  $('#cp-close').addEventListener('click', () => { aiChatPanel = false; persist(); sync(); });
  $('#cp-full').addEventListener('click', () => open('chat'));

  // The small pop-up that points at the rail AI button (shown once, because the chat starts closed)
  function hidePop() { const p = $('#ai-pop'); if (!p.hidden) { p.hidden = true; aiPopSeen = true; persist(); } }
  $('#ai-pop-ok').addEventListener('click', hidePop);
  window.bzAiPopMaybe = async () => {
    try { await sessionPromise; } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 600));
    if (aiPopSeen || aiChatPanel) return;
    try { if (window.bzSetupGate) await Promise.race([window.bzSetupGate, new Promise((r) => setTimeout(r, 6000))]); } catch { /* ignore */ }
    for (let i = 0; i < 40 && document.querySelector('[id$="-modal"]:not([hidden])'); i++) await new Promise((r) => setTimeout(r, 1500));
    if (aiPopSeen || aiChatPanel || isOpen()) return;
    const b = $('#rail-ai').getBoundingClientRect(), p = $('#ai-pop'), retro = document.documentElement.dataset.theme === 'retro';
    p.style.left = (retro ? b.left : b.right + 10) + 'px'; p.style.top = (retro ? b.bottom + 8 : b.top) + 'px';
    p.hidden = false;
  };

  setTimeout(() => { refresh(); loadAccounts(); if (window.bzAiPopMaybe) window.bzAiPopMaybe(); }, 1500);
})();

// ---------- the bar at the bottom: language of the open file, then CPU, RAM, Disk and the text encoding ----------
(function () {
  const lang = () => {
    try { const m = editor && editor.getModel(); if (!m || !active) return ''; const id = m.getLanguageId(); const l = monaco.languages.getLanguages().find((x) => x.id === id); return (l && l.aliases && l.aliases[0]) || id; } catch { return ''; }
  };
  // the language only shows while you are looking at your files, not on the AI page
  const paintLang = () => { const t = $('#main').classList.contains('ai-open') ? '' : lang(); if ($('#sb-lang').textContent !== t) $('#sb-lang').textContent = t; };
  api.appVersion().then((v) => { if (v) $('#sb-ver').textContent = 'v' + v; }).catch(() => {});
  async function stats() {
    try {
      const r = await api.sysStats(); if (!r || typeof r.cpu !== 'number') return;
      if (window.bzMonPush) window.bzMonPush(r);
      $('#sb-cpu').textContent = `CPU ${r.cpu}%`; $('#sb-ram').textContent = `RAM ${r.ramGB.toFixed(1)} GB`; $('#sb-disk').textContent = r.disk == null ? 'Disk –' : `Disk ${r.disk}%`;
    } catch { /* leave the last numbers */ }
  }
  setInterval(paintLang, 1000); setInterval(stats, 3000); setTimeout(stats, 1200);
})();
