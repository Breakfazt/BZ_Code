// v2.0 part 3: the Servers page (web servers, MCP servers, logs), the AI page's Tools (MCP) tab, and the question
// the AI asks before it changes something.
(function () {
  const page = $('#srv-page'), main = $('#main');
  let data = { web: [], mcp: [], available: [], root: '' };
  let tab = 'web', selWeb = null, selMcp = null, selAll = null;
  let editWeb = null, editMcp = null;   // the server being edited (null = adding a new one)
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
  const btn = (txt, cls, fn) => { const b = el('button', cls, txt); b.addEventListener('click', fn); return b; };
  const icon = () => { const d = el('div', 'srv-ic'); d.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>'; return d; };

  // keep the folder the Files tool may use up to date (it follows the folder you open)
  let lastRoot = null;
  setInterval(() => { const r = typeof rootDir === 'string' ? rootDir : ''; if (r !== lastRoot) { lastRoot = r; api.srvRoot(r || ''); } }, 1000);

  async function refresh() {
    try { const r = await api.srvList(); if (r && Array.isArray(r.web)) data = r; } catch { /* keep */ }
    draw(); if (window.bzToolsRefresh && !$('#ai-page').hidden) window.bzToolsRefresh();
  }
  const logOf = async (id, box, head, name) => {
    if (!id) { box.textContent = 'Pick a server and press Log to see what it says.'; head.textContent = 'Log'; return; }
    const lines = await api.srvLog(id); head.textContent = 'LOG: ' + name; box.textContent = (lines && lines.length ? lines.join('\n') : 'Nothing yet.'); box.scrollTop = box.scrollHeight;
  };

  function card(s, kind) {
    const c = el('div', 'srv-card');
    c.appendChild(icon());
    const m = el('div', 'srv-main');
    const t = el('div', 'srv-title'); t.appendChild(el('b', null, s.name)); t.appendChild(el('span', 'aip-pill alt', kind === 'mcp' ? 'MCP' : (s.kind === 'static' ? 'Folder' : 'Command')));
    const st = el('span', 'srv-st' + (s.running ? ' run' : ''), s.running ? '● Running' : '● Stopped'); t.appendChild(st);
    m.appendChild(t);
    if (kind === 'mcp') { m.appendChild(el('div', 'srv-d', s.desc)); m.appendChild(el('div', 'srv-a', s.access || '')); }
    else m.appendChild(el('div', 'srv-d', s.kind === 'static' ? `Serves ${s.dir} on port ${s.port}` : `Runs: ${s.cmd}${s.dir ? '  in ' + s.dir : ''}`));
    c.appendChild(m);
    const r = el('div', 'srv-btns');
    r.appendChild(btn(s.running ? 'Stop' : 'Start', s.running ? '' : 'primary', async () => {
      const res = s.running ? await api.srvStop(s.id) : await api.srvStart(s.id);
      if (res && res.ok === false) alert(res.error); refresh();
    }));
    r.appendChild(btn('Log', '', () => { if (kind === 'mcp') selMcp = s; else selWeb = s; draw(); }));
    if (kind === 'web' && s.kind === 'static' && s.running) r.appendChild(btn('Open', '', () => api.srvOpen(`http://127.0.0.1:${s.port}/`)));
    if (!(kind === 'mcp' && s.builtin)) r.appendChild(btn('Edit', '', () => {
      if (s.running) { alert('Stop the server first, then edit it.'); return; }
      if (kind === 'web') { editWeb = s; $('#sw-title').textContent = 'Edit web server'; $('#sw-add').textContent = 'Save changes'; $('#sw-cancel').hidden = false; $('#sw-name').value = s.name; $('#sw-kind').value = s.kind; $('#sw-kind').dispatchEvent(new Event('change')); $('#sw-dir').value = s.dir || ''; $('#sw-cmd').value = s.cmd || ''; $('#sw-port').value = s.port || ''; $('#srv-webform').scrollIntoView({ block: 'nearest' }); }
      else { editMcp = s; $('#mf-title').textContent = 'Edit MCP server'; $('#mf-add').textContent = 'Save changes'; $('#mcp-form').hidden = false; $('#mf-name').value = s.name; $('#mf-cmd').value = (s.access || '').replace(/^Runs: /, ''); }
    }));
    if (!(kind === 'mcp' && s.builtin && (s.id === 'files' || s.id === 'github'))) r.appendChild(btn('Remove', '', async () => {
      if (!confirm(`Remove "${s.name}"?`)) return;
      if (kind === 'mcp') await api.srvMcpRemove(s.id); else await api.srvWebRemove(s.id);
      refresh();
    }));
    c.appendChild(r);
    return c;
  }

  const LOCK_TEXT = 'MCP is locked. To use it you need a cloud AI account connected first (Claude, ChatGPT, Gemini or another provider), because tools only work with those. The local AI cannot use tools. Open the AI page, go to Accounts, and connect one with a key.';
  function lockBanner(host) {
    let b = host.querySelector(':scope > .srv-lock');
    if (!data.locked) { if (b) b.remove(); return; }
    if (!b) { b = el('div', 'srv-lock'); b.appendChild(el('b', null, '🔒 Connect a cloud AI first')); b.appendChild(el('p', null, LOCK_TEXT)); b.appendChild(btn('Go to Accounts', 'primary', () => { if (window.bzAiTab) window.bzAiTab('accounts'); })); host.prepend(b); }
  }
  function draw() {
    lockBanner(document.querySelector('#srvp-body > section[data-p="mcp"]'));
    const web = $('#srv-web'); web.textContent = '';
    if (!data.web.length) web.appendChild(el('p', 'aip-sub', 'No web servers yet. Add one below.'));
    for (const s of data.web) web.appendChild(card(s, 'web'));
    const mcp = $('#srv-mcp'); mcp.textContent = '';
    for (const s of data.mcp) mcp.appendChild(card(s, 'mcp'));
    for (const b of mcp.querySelectorAll('.srv-btns .primary')) if (data.locked) { b.disabled = true; b.title = 'Locked until a cloud AI account is connected'; }
    const av = $('#srv-avail'); av.textContent = '';
    for (const a of data.available) {
      const c = el('div', 'srv-card'); c.appendChild(icon());
      const m = el('div', 'srv-main'); const t = el('div', 'srv-title'); t.appendChild(el('b', null, a.name)); t.appendChild(el('span', 'aip-pill alt', 'Built in')); m.appendChild(t); m.appendChild(el('div', 'srv-d', a.desc)); c.appendChild(m);
      const r = el('div', 'srv-btns'); const ab = btn('Add', 'primary', async () => { const x = await api.srvInstall(a.id); if (x && x.ok === false) alert(x.error); refresh(); }); ab.disabled = !!data.locked; r.appendChild(ab); c.appendChild(r); av.appendChild(c);
    }
    if (!data.available.length) av.appendChild(el('p', 'aip-sub', 'All the built-in servers are added.'));
    logOf(selWeb && selWeb.id, $('#srv-logbox-web'), $('#srv-logh-web'), selWeb && selWeb.name);
    logOf(selMcp && selMcp.id, $('#srv-logbox-mcp'), $('#srv-logh-mcp'), selMcp && selMcp.name);
    const sel = $('#srv-logsel'); const all = [...data.mcp, ...data.web];
    sel.textContent = ''; for (const s of all) { const o = el('option', null, s.name); o.value = s.id; if (selAll === s.id) o.selected = true; sel.appendChild(o); }
    if (!selAll && all[0]) selAll = all[0].id;
    logOf(selAll, $('#srv-logbox-all'), el('span'), '');
  }
  api.onSrvLog((p) => {
    const add = (box, id) => { if (id === p.id) { box.textContent += (box.textContent && box.textContent !== 'Nothing yet.' ? '\n' : '') + p.line; box.scrollTop = box.scrollHeight; } };
    add($('#srv-logbox-web'), selWeb && selWeb.id); add($('#srv-logbox-mcp'), selMcp && selMcp.id); add($('#srv-logbox-all'), selAll);
  });
  api.onSrvChanged(refresh);
  $('#srv-logsel').addEventListener('change', (e) => { selAll = e.target.value; logOf(selAll, $('#srv-logbox-all'), el('span'), ''); });

  // add forms
  $('#sw-kind').addEventListener('change', (e) => { const c = e.target.value === 'command'; $('#sw-cmd').hidden = !c; $('#sw-port').hidden = c; });
  $('#sw-add').addEventListener('click', async () => {
    const o = { name: $('#sw-name').value, kind: $('#sw-kind').value, dir: $('#sw-dir').value.trim(), cmd: $('#sw-cmd').value, port: $('#sw-port').value };
    const r = editWeb ? await api.srvWebUpdate(editWeb.id, o) : await api.srvWebAdd(o);
    $('#sw-msg').textContent = r && r.ok ? '' : (r && r.error) || 'Could not add it.'; $('#sw-msg').className = 'aip-msg bad';
    if (r && r.ok) { resetWeb(); refresh(); }
  });
  function resetWeb() { editWeb = null; $('#sw-title').textContent = 'Add a web server'; $('#sw-add').textContent = 'Add'; $('#sw-cancel').hidden = true; for (const i of ['#sw-name', '#sw-cmd', '#sw-dir', '#sw-port']) $(i).value = ''; }
  $('#sw-cancel').addEventListener('click', () => { resetWeb(); $('#sw-msg').textContent = ''; });
  $('#mcp-addcmd').addEventListener('click', () => { if (data.locked) return alert(LOCK_TEXT); $('#mcp-form').hidden = !$('#mcp-form').hidden; });
  function resetMcp() { editMcp = null; $('#mf-title').textContent = 'Add from a command'; $('#mf-add').textContent = 'Add'; $('#mf-name').value = ''; $('#mf-cmd').value = ''; $('#mcp-form').hidden = true; }
  $('#mf-cancel').addEventListener('click', resetMcp);
  $('#mf-add').addEventListener('click', async () => {
    const o = { name: $('#mf-name').value, command: $('#mf-cmd').value };
    const r = editMcp ? await api.srvMcpUpdate(editMcp.id, o) : await api.srvMcpAdd(o);
    $('#mf-msg').textContent = r && r.ok ? '' : (r && r.error) || 'Could not add it.'; $('#mf-msg').className = 'aip-msg bad';
    if (r && r.ok) { resetMcp(); refresh(); }
  });
  $('#mcp-browse').addEventListener('click', () => api.ghOpen('https://github.com/modelcontextprotocol/servers'));

  // ---------- the page ----------
  function showTab(t) {
    tab = t;
    for (const b of document.querySelectorAll('#srvp-tabs button')) b.classList.toggle('on', b.dataset.t === t);
    for (const s of document.querySelectorAll('#srvp-body > section')) s.hidden = s.dataset.p !== t;
    refresh();
  }
  const isOpen = () => !page.hidden;
  function open(t) {
    if (window.bzCloseAiPage) window.bzCloseAiPage();
    if (window.bzCloseVmPage) window.bzCloseVmPage();
    page.hidden = false; main.classList.add('ai-open');
    $('#rail-srv').classList.add('on'); $('#rail-files').classList.remove('on'); $('#rail-ai').classList.remove('on');
    if (window.bzAiSync) window.bzAiSync();
    showTab(t || tab);
  }
  function close() {
    if (!isOpen()) return;
    page.hidden = true; main.classList.remove('ai-open'); $('#rail-srv').classList.remove('on');
    $('#rail-files').classList.toggle('on', !$('#sidebar').classList.contains('collapsed'));
    if (window.bzAiSync) window.bzAiSync();
    if (editor) editor.layout();
  }
  window.bzCloseSrvPage = close; window.bzOpenSrvPage = open;
  $('#rail-srv').addEventListener('click', () => { if (isOpen()) close(); else open(); });
  $('#rail-files').addEventListener('click', (e) => { if (isOpen()) { e.stopImmediatePropagation(); close(); } }, true);
  $('#rail-search').addEventListener('click', () => { if (isOpen()) close(); }, true);
  $('#srvp-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) showTab(b.dataset.t); });

  // ---------- AI page: Tools (MCP) ----------
  window.bzToolsRefresh = async () => {
    try { const r = await api.srvList(); if (r && Array.isArray(r.mcp)) data = r; } catch { /* keep */ }
    const box = $('#aip-tools'); box.textContent = '';
    if (data.locked) { const b = el('div', 'srv-lock'); b.appendChild(el('b', null, '🔒 Connect a cloud AI first')); b.appendChild(el('p', null, LOCK_TEXT)); b.appendChild(btn('Go to Accounts', 'primary', () => { if (window.bzAiTab) window.bzAiTab('accounts'); })); box.appendChild(b); }
    for (const s of data.mcp) {
      const c = el('div', 'aip-card');
      const top = el('div', 'aip-line'); top.style.borderTop = 'none';
      const l = el('div', 'aip-l'); const h = el('b', null, s.name); l.appendChild(h);
      const pill = el('span', 'aip-pill' + (s.running ? '' : ' alt'), s.running ? 'Running' : 'Stopped'); pill.style.marginTop = '4px'; pill.style.alignSelf = 'flex-start'; l.appendChild(pill);
      const sw = el('label', 'aip-sw'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!s.ai; cb.disabled = !s.running; sw.appendChild(cb); sw.appendChild(document.createElement('i'));
      if (data.locked) cb.disabled = true;
      cb.addEventListener('change', async () => { await api.srvSetAi(s.id, cb.checked); });
      const r = el('div', 'aip-r'); r.appendChild(el('small', null, s.running ? 'Let the AI use this' : 'Start it in the Servers page first')); r.appendChild(sw);
      top.append(l, r); c.appendChild(top);
      c.appendChild(el('p', 'aip-sub srv-a', s.access || ''));
      c.appendChild(el('p', 'aip-sub', 'Tools it gives the AI: ' + (s.tools.length ? s.tools.map((t) => t.name).join(', ') : 'shown once it is running')));
      const row = el('div', 'aip-row'); const lab = el('label'); const ask = document.createElement('input'); ask.type = 'checkbox'; ask.checked = !!s.ask; lab.appendChild(ask); lab.append(' Ask me before it changes files');
      ask.addEventListener('change', async () => { await api.srvSetAsk(s.id, ask.checked); });
      row.appendChild(lab); row.appendChild(btn('Manage in Servers page →', '', () => open('mcp'))); c.appendChild(row);
      box.appendChild(c);
    }
  };

  // the AI asks before it changes something (the answer has to come from you)
  api.onMcpApprove((p) => {
    const ok = confirm(`The AI wants to use "${p.tool}" from ${p.server}. It will change something on this computer.\n\n${p.args}\n\nAllow it?`);
    api.mcpAnswer(p.id, ok);
  });
  setTimeout(refresh, 2000);
})();
