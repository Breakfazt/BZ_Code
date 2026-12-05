// v2.0 part 5: the Virtual machines page. VirtualBox does the work; this page installs it, downloads Linux ISO files,
// and creates, starts, stops and deletes VMs, with snapshots, shared folders and live status.
(function () {
  const page = $('#vm-page'), main = $('#main');
  let data = { installed: false, vms: [], isos: [], distros: [], totalGB: 8, cores: 4 };
  let tab = 'vms', openVm = null, extra = { snaps: [], shares: [] }, sig = '', busy = false, timer = null;
  const prog = {};                    // progress lines: 'install' and each distro id
  const hiddenStarts = new Set();     // VMs started hidden from this page
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
  const btn = (txt, cls, fn) => { const b = el('button', cls, txt); b.addEventListener('click', fn); return b; };
  const call = (n, a) => api.vm(n, a);
  const gb = (mb) => (mb >= 1024 ? (mb / 1024).toFixed(mb % 1024 ? 1 : 0) + ' GB' : mb + ' MB');
  const size = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB');
  const msg = (host, text, bad) => { let m = host.querySelector('.aip-msg'); if (!m) { m = el('p', 'aip-msg'); host.appendChild(m); } m.textContent = text || ''; m.className = 'aip-msg' + (bad ? ' bad' : ''); };
  const STATE = { running: 'Running', starting: 'Starting…', poweroff: 'Stopped', saved: 'Saved', aborted: 'Stopped (crashed)', paused: 'Paused', stopping: 'Stopping…', unknown: 'Unknown' };

  async function refresh(force) {
    let r; try { r = await call('status'); } catch { return; }
    if (!r || typeof r !== 'object') return;
    const s = JSON.stringify([r.installed, r.version, r.vms, r.isos, prog, tab, openVm, extra]);
    data = r;
    const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('#vm-page') && /INPUT|SELECT/.test(document.activeElement.tagName);
    if (s === sig && !force) return;
    if (typing && !force) return;
    sig = s; draw();
  }
  async function loadExtra() {
    if (!openVm) { extra = { snaps: [], shares: [] }; return; }
    const [a, b] = await Promise.all([call('snaps', { id: openVm }), call('shares', { id: openVm })]);
    extra = { snaps: (a && a.list) || [], current: a && a.current, shares: (b && b.list) || [] };
  }

  // ---------- My VMs ----------
  function drawSetup() {
    const box = $('#vm-setup'); box.textContent = '';
    if (!data.installed) {
      const c = el('div', 'aip-card');
      c.appendChild(el('h3', null, 'VirtualBox is needed first'));
      c.appendChild(el('p', 'aip-sub', 'VirtualBox is the free program that actually runs virtual machines. BZ Code can download and install it for you. It is about 100 MB, and Windows will ask for permission once.'));
      const row = el('div', 'aip-row');
      if (data.windows) row.appendChild(btn('Install VirtualBox', 'primary', install));
      row.appendChild(btn('Get it from virtualbox.org', '', () => call('openPage', 'virtualbox')));
      c.appendChild(row);
      const p = prog.install; if (p) { const pr = el('div', 'vm-prog'); pr.appendChild(el('span', null, p.text)); if (p.pct != null) { const b = el('div', 'mon-bar'); const i = el('i'); i.style.width = p.pct + '%'; b.appendChild(i); pr.appendChild(b); } c.appendChild(pr); }
      box.appendChild(c); return;
    }
    if (data.broken) {
      const c = el('div', 'aip-card');
      c.appendChild(el('h3', null, 'VirtualBox needs a quick fix'));
      c.appendChild(el('p', 'aip-sub', data.error));
      c.appendChild(el('p', 'aip-sub', 'This usually means the install was not fully finished. Press Fix it (Windows asks for permission once). If it still says this, restart your PC, then press Reinstall VirtualBox.'));
      const row = el('div', 'aip-row');
      row.appendChild(btn('Fix it', 'primary', async () => { const r = await call('repair'); if (r && r.ok) refresh(true); else alert((r && r.error) || 'Could not fix it.'); }));
      row.appendChild(btn('Reinstall VirtualBox', '', async () => { prog.install = { text: 'Starting…', pct: null }; draw(); const r = await call('reinstall'); delete prog.install; if (r && r.ok) { if (r.reboot) alert('Windows asks for a restart. Please restart your computer, then open BZ Code again.'); } else alert((r && r.error) || 'Could not reinstall.'); refresh(true); }));
      row.appendChild(btn('Open VirtualBox Manager', '', async () => { const r = await call('openManager'); if (r && r.ok === false) alert(r.error); }));
      c.appendChild(row);
      const p = prog.install; if (p) { const pr = el('div', 'vm-prog'); pr.appendChild(el('span', null, p.text)); if (p.pct != null) { const b = el('div', 'mon-bar'); const i = el('i'); i.style.width = p.pct + '%'; b.appendChild(i); pr.appendChild(b); } c.appendChild(pr); }
      box.appendChild(c); return;
    }
    const row = el('div', 'vm-top');
    row.appendChild(el('span', 'aip-pill', 'VirtualBox ' + (data.version || '')));
    row.appendChild(el('span', 'aip-sub', `This PC: ${data.cores} CPU cores, ${data.totalGB} GB memory`));
    row.appendChild(btn('Open VirtualBox Manager', '', async () => { const r = await call('openManager'); if (r && r.ok === false) alert(r.error); }));
    row.appendChild(btn('Create a VM', 'primary', () => showTab('new')));
    box.appendChild(row);
    if (data.error) box.appendChild(el('p', 'aip-msg bad', data.error));
  }
  async function install() {
    prog.install = { text: 'Starting…', pct: null }; draw();
    const r = await call('install'); delete prog.install;
    if (r && r.ok) { if (r.reboot) alert('VirtualBox is installed. Windows asks for a restart before VMs can run. Please restart your computer.'); } else alert((r && r.error) || 'Could not install VirtualBox.');
    refresh(true);
  }
  function vmCard(v) {
    const c = el('div', 'srv-card vm-card');
    const m = el('div', 'srv-main');
    const t = el('div', 'srv-title'); t.appendChild(el('b', null, v.name));
    t.appendChild(el('span', 'srv-st' + (v.running ? ' run' : ''), '● ' + (STATE[v.state] || v.state)));
    m.appendChild(t);
    m.appendChild(el('div', 'srv-d', `${v.os || 'Unknown system'}, ${gb(v.ramMB)} memory, ${v.cpus} CPU${v.cpus === 1 ? '' : 's'}`));
    if (v.running) {
      const l = v.live;
      const hid = hiddenStarts.has(v.id);
      m.appendChild(el('div', 'srv-a', (hid ? 'Running hidden. ' : '') + (l && (l.cpu != null || l.ramMB != null) ? `Using ${l.cpu != null ? l.cpu + '% CPU' : ''}${l.cpu != null && l.ramMB != null ? ' and ' : ''}${l.ramMB != null ? gb(l.ramMB) + ' of its memory' : ''} right now.` : 'Live numbers appear in a few seconds.')));
    }
    c.appendChild(m);
    const r = el('div', 'srv-btns');
    if (!v.running) {
      const sel = el('select', 'vm-mode'); sel.innerHTML = '<option value="window">Show window</option><option value="hidden">Run hidden</option>'; sel.title = 'Show window opens VirtualBox\'s own window for this VM. Run hidden keeps it in the background; BZ Code shows its status here.';
      r.appendChild(sel);
      r.appendChild(btn('Start', 'primary', () => act(v, 'start', { id: v.id, mode: sel.value }, () => { if (sel.value === 'hidden') hiddenStarts.add(v.id); else hiddenStarts.delete(v.id); })));
    } else {
      r.appendChild(btn('Shut down', '', () => act(v, 'stop', { id: v.id, how: 'acpi' })));
      r.appendChild(btn('Force off', '', () => { if (confirm(`Force "${v.name}" off? It is like pulling the plug, so unsaved work inside the VM is lost.`)) act(v, 'stop', { id: v.id, how: 'off' }); }));
    }
    r.appendChild(btn(openVm === v.id ? 'Hide details' : 'Snapshots and folders', '', async () => { openVm = openVm === v.id ? null : v.id; await loadExtra(); draw(); }));
    r.appendChild(btn('Delete', '', () => { if (confirm(`Delete "${v.name}" and its virtual disk? This cannot be undone.`)) act(v, 'delete', { id: v.id }, () => { if (openVm === v.id) openVm = null; }); }));
    c.appendChild(r);
    if (openVm === v.id) c.appendChild(details(v));
    return c;
  }
  async function act(v, name, arg, after) {
    if (busy) return; busy = true;
    const r = await call(name, arg); busy = false;
    if (r && r.ok === false) alert(r.error || 'That did not work.'); else if (after) after();
    await loadExtra(); refresh(true);
  }
  function details(v) {
    const d = el('div', 'vm-det');
    // snapshots
    d.appendChild(el('div', 'srv-h', 'Snapshots'));
    d.appendChild(el('p', 'aip-sub', 'A snapshot saves the VM exactly as it is now. You can go back to it later. Going back needs the VM to be stopped.'));
    if (!extra.snaps.length) d.appendChild(el('p', 'aip-sub', 'No snapshots yet.'));
    for (const n of extra.snaps) {
      const row = el('div', 'vm-row'); row.appendChild(el('span', null, n + (n === extra.current ? '  (latest)' : '')));
      row.appendChild(btn('Go back to this', '', () => { if (confirm(`Go back to "${n}"? Changes made since then are lost.`)) act(v, 'snapRestore', { id: v.id, name: n }); }));
      row.appendChild(btn('Delete', '', () => act(v, 'snapDelete', { id: v.id, name: n })));
      d.appendChild(row);
    }
    const sr = el('div', 'vm-row'); const sn = el('input'); sn.type = 'text'; sn.placeholder = 'Snapshot name'; sr.appendChild(sn);
    sr.appendChild(btn('Take snapshot', 'primary', async () => { if (busy) return; sr.lastChild.textContent = 'Saving…'; await act(v, 'snapTake', { id: v.id, name: sn.value }); }));
    d.appendChild(sr);
    // shared folders
    d.appendChild(el('div', 'srv-h', 'Shared folders'));
    d.appendChild(el('p', 'aip-sub', 'Share a folder from this PC with the VM. Inside the VM it needs the VirtualBox Guest Additions (Help tab explains how).'));
    if (!extra.shares.length) d.appendChild(el('p', 'aip-sub', 'No shared folders.'));
    for (const s of extra.shares) {
      const row = el('div', 'vm-row'); row.appendChild(el('span', null, `${s.name}  →  ${s.path}`));
      row.appendChild(btn('Remove', '', () => act(v, 'shareRemove', { id: v.id, name: s.name })));
      d.appendChild(row);
    }
    const fr = el('div', 'vm-row'); const fn = el('input'); fn.type = 'text'; fn.placeholder = 'Share name'; let fp = '';
    const pick = btn('Choose folder…', '', async () => { const p = await call('pickFolder'); if (p) { fp = p; pick.textContent = p.length > 30 ? '…' + p.slice(-28) : p; if (!fn.value) fn.value = p.split(/[\\/]/).filter(Boolean).pop().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30); } });
    fr.append(fn, pick, btn('Share it', 'primary', () => { if (!fp) return alert('Choose a folder first.'); act(v, 'shareAdd', { id: v.id, name: fn.value, path: fp }); }));
    d.appendChild(fr);
    return d;
  }
  function drawList() {
    const box = $('#vm-list'); box.textContent = '';
    if (!data.installed || data.broken) return;
    if (!data.vms.length) { const c = el('div', 'aip-card'); c.appendChild(el('h3', null, 'No virtual machines yet')); c.appendChild(el('p', 'aip-sub', 'A virtual machine is a whole computer running inside a window on yours. Create one to try Linux or Windows safely.')); box.appendChild(c); return; }
    box.appendChild(el('div', 'srv-h', 'Your virtual machines'));
    for (const v of data.vms) box.appendChild(vmCard(v));
  }

  // ---------- Create ----------
  const OSES = [['ubuntu', 'Ubuntu / Linux Mint (Linux)'], ['debian', 'Debian (Linux)'], ['otherlinux', 'Other Linux'], ['windows11', 'Windows 11'], ['windows10', 'Windows 10']];
  function drawNew() {
    const box = $('#vm-newbox'); box.textContent = '';
    if (!data.installed || data.broken) { const c = el('div', 'aip-card'); c.appendChild(el('p', null, data.broken ? 'VirtualBox needs a quick fix first. Open the My VMs tab.' : 'Install VirtualBox on the My VMs tab first.')); box.appendChild(c); return; }
    const c = el('div', 'aip-card'); c.appendChild(el('h3', null, 'Create a virtual machine'));
    const name = el('input'); name.type = 'text'; name.placeholder = 'Name, for example Ubuntu test';
    const os = el('select'); for (const [v, l] of OSES) { const o = el('option', null, l); o.value = v; os.appendChild(o); }
    const iso = el('select'); let custom = '';
    const fillIso = () => {
      iso.textContent = '';
      for (const f of data.isos) { const o = el('option', null, `${f.name} (${size(f.size)})`); o.value = data.isoDir + (data.isoDir.includes('\\') ? '\\' : '/') + f.name; iso.appendChild(o); }
      if (custom) { const o = el('option', null, 'My file: ' + custom.split(/[\\/]/).pop()); o.value = custom; iso.appendChild(o); iso.value = custom; }
      if (!data.isos.length && !custom) { const p = el('option', null, 'No file chosen yet. Use the buttons below.'); p.value = ''; iso.appendChild(p); }
    };
    fillIso();
    const isoRow = el('div', 'vm-row');
    isoRow.appendChild(btn('Choose an ISO file from this PC…', '', async () => { const p = await call('pickIso'); if (p) { custom = p; fillIso(); } }));
    isoRow.appendChild(btn('Download a Linux ISO…', '', () => showTab('isos')));
    const sugRam = Math.min(4096, Math.max(2048, Math.floor((data.totalGB * 1024) / 4 / 512) * 512));
    const ram = el('input'); ram.type = 'text'; ram.value = String(sugRam);
    const cpu = el('input'); cpu.type = 'text'; cpu.value = String(Math.max(1, Math.min(4, Math.floor(data.cores / 2))));
    const disk = el('input'); disk.type = 'text'; disk.value = '30';
    const lab = (t, w) => { const l = el('label'); l.append(t + ' ', w); return l; };
    const note = el('p', 'aip-sub');
    const setNote = () => { note.textContent = /^windows11/.test(os.value) ? 'Windows 11 needs at least 4 GB of memory, 2 CPUs and 64 GB of disk. BZ Code turns on the TPM and secure start it asks for.' : /^windows/.test(os.value) ? 'Windows 10 works well with 4 GB of memory and 50 GB of disk.' : 'Linux is happy with 2 GB of memory and 25 GB of disk.'; if (os.value === 'windows11') { ram.value = String(Math.max(4096, sugRam)); disk.value = '64'; cpu.value = String(Math.max(2, Math.min(4, Math.floor(data.cores / 2)))); } else if (os.value === 'windows10') { ram.value = String(Math.max(4096, sugRam)); disk.value = '50'; } };
    os.addEventListener('change', setNote); setNote();
    c.append(name, lab('System:', os), lab('Installer ISO:', iso), isoRow, lab('Memory (MB):', ram), lab('CPUs:', cpu), lab('Disk size (GB):', disk), note);
    c.appendChild(el('p', 'aip-sub', `Your PC has ${data.totalGB} GB of memory and ${data.cores} CPU cores. The VM only uses them while it runs. The disk file grows as you use it. Need an ISO? Open the "Operating system files" tab.`));
    const row = el('div', 'aip-row'); const go = btn('Create', 'primary', async () => {
      if (!iso.value) return msg(c, 'Choose an ISO file first, or download a Linux one.', true);
      go.disabled = true; msg(c, 'Creating the VM… this takes a few seconds.');
      const r = await call('create', { name: name.value, os: os.value, iso: iso.value, ramMB: Number(ram.value), cpus: Number(cpu.value), diskGB: Number(disk.value) });
      go.disabled = false;
      if (r && r.ok) { showTab('vms'); await refresh(true); } else msg(c, (r && r.error) || 'Could not create the VM.', true);
    });
    row.appendChild(go); c.appendChild(row); c.appendChild(el('p', 'aip-msg')); box.appendChild(c);
  }

  // ---------- Operating system files ----------
  async function getIso(d) {
    prog[d.id] = { text: 'Starting…', pct: null }; draw();
    const r = await call('isoGet', d.id); delete prog[d.id];
    if (r && r.ok === false) alert(r.error);
    refresh(true);
  }
  const LINKS = { ubuntu: 'ubuntu', 'ubuntu-server': 'ubuntu', debian: 'debian', mint: 'mint' };
  function drawIsos() {
    const box = $('#vm-isos'); box.textContent = '';
    box.appendChild(el('div', 'srv-h', 'Linux systems BZ Code can download'));
    for (const d of data.distros) {
      const c = el('div', 'srv-card'); const m = el('div', 'srv-main'); m.appendChild(el('div', 'srv-title', d.name)); m.appendChild(el('div', 'srv-d', d.about));
      const p = prog[d.id]; if (p) { m.appendChild(el('div', 'srv-a', p.text)); if (p.pct != null) { const b = el('div', 'mon-bar'); const i = el('i'); i.style.width = p.pct + '%'; b.appendChild(i); m.appendChild(b); } }
      c.appendChild(m); const r = el('div', 'srv-btns');
      if (p) r.appendChild(btn('Cancel', '', () => call('isoCancel'))); else r.appendChild(btn('Download', 'primary', () => getIso(d)));
      if (LINKS[d.id]) r.appendChild(btn('Get it yourself', '', () => call('openPage', LINKS[d.id])));
      c.appendChild(r); box.appendChild(c);
    }
    box.appendChild(el('div', 'srv-h', 'Windows'));
    const w = el('div', 'srv-card'); const wm = el('div', 'srv-main'); wm.appendChild(el('div', 'srv-title', 'Windows 11 and Windows 10')); wm.appendChild(el('div', 'srv-d', 'Microsoft does not allow other programs to download Windows for you. Download the ISO from Microsoft\'s page (free to download; you need your own license to keep using it), then pick it when you create the VM.'));
    w.appendChild(wm); const wr = el('div', 'srv-btns'); wr.appendChild(btn('Windows 11 page', '', () => call('openPage', 'windows11'))); wr.appendChild(btn('Windows 10 page', '', () => call('openPage', 'windows10'))); w.appendChild(wr); box.appendChild(w);
    box.appendChild(el('div', 'srv-h', 'Downloaded files'));
    if (!data.isos.length) box.appendChild(el('p', 'aip-sub', 'Nothing downloaded yet.'));
    for (const f of data.isos) {
      const c = el('div', 'vm-row'); c.appendChild(el('span', null, `${f.name}  (${size(f.size)})`));
      c.appendChild(btn('Delete', '', async () => { if (!confirm(`Delete ${f.name}? VMs already installed from it keep working.`)) return; await call('isoDelete', f.name); refresh(true); }));
      box.appendChild(c);
    }
  }

  function drawHelp() {
    const h = $('#vm-help'); h.textContent = '';
    h.appendChild(el('h3', null, 'How virtual machines work here'));
    const li = [
      'VirtualBox runs the VMs. BZ Code installs it, then drives it for you.',
      'Create a VM, press Start, and the installer from your ISO runs inside the VM, like installing on a new computer.',
      'Show window opens VirtualBox\'s own window for the VM. A VM screen cannot be placed inside BZ Code itself. Run hidden keeps the VM in the background, and this page shows its status.',
      'To change a hidden VM into a window one, shut it down and start it again with Show window.',
      'Shared folders need VirtualBox Guest Additions inside the VM. In Ubuntu or Debian: sudo apt install virtualbox-guest-utils, then sudo adduser $USER vboxsf, then restart the VM. The folder appears under /media.',
      'If a VM will not start, turn on virtualization in your PC\'s BIOS. If Windows features such as Hyper-V or WSL are on, VMs still run but more slowly.',
      'Your VMs and disks are stored in BZ Code\'s data folder. Delete removes the VM and its disk. Your ISO files stay until you delete them.',
    ];
    const ul = el('ul'); for (const t of li) ul.appendChild(el('li', null, t)); h.appendChild(ul);
  }

  function draw() {
    if (page.hidden) return;
    if (tab === 'vms') { drawSetup(); drawList(); }
    else if (tab === 'new') drawNew();
    else if (tab === 'isos') drawIsos();
    else drawHelp();
  }
  api.onVmProgress((p) => { prog[p.kind === 'install' ? 'install' : p.id] = { text: p.text, pct: p.pct }; if (!page.hidden) { sig = ''; if (!(document.activeElement && /INPUT|SELECT/.test(document.activeElement.tagName))) draw(); } });

  function showTab(t) {
    tab = t;
    for (const b of document.querySelectorAll('#vmp-tabs button')) b.classList.toggle('on', b.dataset.t === t);
    for (const s of document.querySelectorAll('#vmp-body > section')) s.hidden = s.dataset.p !== t;
    refresh(true);
  }
  const isOpen = () => !page.hidden;
  function open(t) {
    if (window.bzCloseAiPage) window.bzCloseAiPage();
    if (window.bzCloseSrvPage) window.bzCloseSrvPage();
    page.hidden = false; main.classList.add('ai-open');
    for (const id of ['#rail-ai', '#rail-srv', '#rail-files']) $(id).classList.remove('on');
    $('#rail-vm').classList.add('on');
    if (window.bzAiSync) window.bzAiSync();
    showTab(t || tab);
    clearInterval(timer); timer = setInterval(() => { if (isOpen()) refresh(); }, 3000);
  }
  function close() {
    if (!isOpen()) return;
    page.hidden = true; main.classList.remove('ai-open'); $('#rail-vm').classList.remove('on'); clearInterval(timer);
    $('#rail-files').classList.toggle('on', !$('#sidebar').classList.contains('collapsed'));
    if (window.bzAiSync) window.bzAiSync();
    if (editor) editor.layout();
  }
  window.bzOpenVmPage = open; window.bzCloseVmPage = close;
  $('#rail-vm').addEventListener('click', () => { if (isOpen()) close(); else open(); });
  $('#rail-files').addEventListener('click', (e) => { if (isOpen()) { e.stopImmediatePropagation(); close(); } }, true);
  $('#rail-search').addEventListener('click', () => { if (isOpen()) close(); }, true);
  $('#vmp-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-t]'); if (b) showTab(b.dataset.t); });
})();
