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
    '2.0.2': [
      { title: 'Copy and paste in every terminal', body: `<ul>
        <li><b>Paste</b> now works in all terminals, including Ubuntu: press <kbd>Ctrl</kbd>+<kbd>V</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> or <kbd>Shift</kbd>+<kbd>Insert</kbd>, or <b>right-click</b> with nothing selected.</li>
        <li><b>Copy</b> with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd>, or select text and press <kbd>Ctrl</kbd>+<kbd>C</kbd> or right-click. With nothing selected, <kbd>Ctrl</kbd>+<kbd>C</kbd> still stops the running program.</li></ul>` },
    ],
    '2.0.1': [
      { title: 'Python now comes with tkinter', body: `<ul>
        <li>Programs that open a window (turtle, <i>graphics.py</i>, tkinter) failed with <i>No module named tkinter</i> on the Python BZ Code used to install. It now installs the <b>full Python</b> from python.org, with <b>tkinter</b>, <b>pip</b> and IDLE.</li>
        <li>Already installed Python from BZ Code? Open <b>⚙ Settings → Languages… → Install toolchains…</b>. Python shows as not ready until you reinstall it, and the new one replaces the old one.</li>
        <li>If a program still fails on tkinter, the <b>Output</b> panel now tells you how to fix it.</li></ul>` },
    ],
    '2.0.0': [
      { title: 'A new look and a new left bar', body: `<ul>
        <li>The file list, editor and left bar now sit as separate panels, and the <b>left bar</b> holds your main buttons: Files, Search, your profile picture and the <b>⚙ Settings</b> gear.</li>
        <li>Menus open out to the side of the bar. Everything you used before is still there, just tidier.</li></ul>` },
      { title: 'GitHub is under your profile picture', body: `<ul>
        <li>Click your <b>profile picture</b> at the bottom of the left bar. Sign in or out, save to a new or existing repository, open a GitHub project, find a public project and the <b>Save GitHub Projects to computer</b> setting are all in that menu.</li>
        <li>The GitHub items are no longer in Settings.</li></ul>` },
      { title: 'Three themes', body: `<ul>
        <li>Open <b>⚙ Settings → Theme…</b> to pick <b>Original</b>, <b>Cyberpunk</b> or <b>Retro</b>.</li>
        <li>Original and Cyberpunk keep the <b>Colors</b> page. <b>Retro</b> has a dark (green) and a light (grey) version with fixed colors, and swaps the left bar for a text menu bar across the top.</li></ul>` },
      { title: 'Setup page', body: `<ul>
        <li>The first time you open BZ Code, and once after an update with a new setup page, a <b>Setup page</b> lets you set the look, editor options, tools and GitHub before you start.</li>
        <li>You can change everything later. Reopen it from <b>⚙ Settings → Setup page…</b>.</li>
        <li><b>Code suggestions</b> stays in Settings. It is not an AI feature, so it works with or without the AI.</li></ul>` },
      { title: 'The AI page and chat', body: `<ul>
        <li>The sparkle button on the left bar opens the new <b>AI page</b>. All AI settings moved there out of Settings.</li>
        <li>Chat with an AI right in BZ Code. You can connect your own <b>Claude, ChatGPT, Gemini</b> or other provider account with a key, even without the local AI. The key is encrypted and kept on this computer.</li>
        <li>The chat panel next to your code starts closed. Turn it on in the AI page, <b>Overview</b> tab.</li></ul>` },
      { title: 'Servers and MCP tools', body: `<ul>
        <li>The new <b>Servers</b> button on the left bar opens the Servers page: <b>Web servers</b> (serve a folder, or run a command like <i>npm run dev</i>) with a log for each one.</li>
        <li><b>MCP servers</b> give the AI extra abilities, like reading your project files or looking at your GitHub repos. Four are built in; you can add others from a command.</li>
        <li>MCP is <b>locked until you connect a cloud AI account</b>, because tools only work with those. Then turn on <b>Let the AI use this</b> in the AI page, <b>Tools (MCP)</b> tab. The AI asks before it changes files.</li></ul>` },
      { title: 'Emoji, profiles and the monitor', body: `<ul>
        <li><b>Emoji:</b> <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd> or the 😀 in the bottom bar opens a picker. In the editor, type <b>:rocket:</b> style names to get suggestions.</li>
        <li><b>Profiles:</b> the new button above your GitHub account switches profiles; <b>⚙ Settings → Profiles…</b> saves your whole setup (folder, files, layout, theme, terminal, AI and servers) and switches between setups.</li>
        <li><b>Resource monitor:</b> click CPU, RAM or Disk in the bottom bar. <b>Terminal history:</b> <kbd>↑</kbd> and <kbd>↓</kbd> keep your last 200 commands in Command Prompt and Git Bash.</li></ul>` },
      { title: 'Virtual machines', body: `<ul>
    <li>The <b>cube button</b> on the left bar opens <b>Virtual machines</b>: a whole computer (Linux or Windows) running safely in a window on yours.</li>
    <li>BZ Code installs <b>VirtualBox</b> for you the first time (Windows asks for permission once).</li>
    <li><b>Operating system files</b> downloads Ubuntu, Debian or Linux Mint for you. For Windows, Microsoft's download page opens and you pick the ISO you get.</li>
    <li><b>Create a VM</b>, press <b>Start</b> and choose <b>Show window</b> (VirtualBox's own window) or <b>Run hidden</b> (status only, right here).</li>
    <li>Open <b>Snapshots and folders</b> on a VM to save and restore its state or share a folder from your PC.</li></ul>` },
      { title: 'Terminals and resizing', body: `<ul>
        <li><b>⚙ Settings → Terminals…</b> lists the terminals on your computer (Command Prompt, PowerShell, Git Bash…), lets you pick a default, and saves servers you connect to over SSH.</li>
        <li>Drag the edge of the file list or the chat panel to resize it. Drag it all the way in to close it. The Output panel works the same way.</li></ul>` },
    ],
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
      if (window.bzSetupGate) await window.bzSetupGate; // the setup page, when there is one, comes first
      if (getSeen() !== version && WHATS_NEW[version]) open(); else setSeen(version);
    } catch { /* never get in the way of starting */ }
  }, 1800);
})();
