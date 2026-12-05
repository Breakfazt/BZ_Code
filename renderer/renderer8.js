// v2.0, part 1: the left rail, the profile picture menu, the themes and the setup page.
// The buttons here do not duplicate any logic. They press the menu items and buttons that already exist, so every
// setting keeps working the same way wherever it is started from.

// ---------- Left rail ----------
(function () {
  $('#rail-files').addEventListener('click', () => $('#mi-sidebar').click());
  $('#rail-search').addEventListener('click', () => $('#btn-search').click());
  // The Files button is lit while the file list is showing.
  const syncFiles = () => $('#rail-files').classList.toggle('on', !$('#sidebar').classList.contains('collapsed'));
  new MutationObserver(syncFiles).observe($('#sidebar'), { attributes: true, attributeFilter: ['class'] });
  syncFiles();

  // Profile picture menu: opens on click, closes after a choice or a click elsewhere. Only one menu is open at a time.
  const acct = $('#acct-menu');
  $('#acct-btn').addEventListener('click', () => { if (!acct.hidden) closeViewMenu(); }, true);
  $('#btn-view').addEventListener('click', () => { acct.hidden = true; }, true);
  acct.addEventListener('click', (e) => { if (e.target.closest('button') && !e.target.closest('#mi-ghsave')) acct.hidden = true; }); // the check-off item keeps the menu open
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#account')) acct.hidden = true; }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') acct.hidden = true; });
  // The GitHub items that used to hide in other places all work from here.
  $('#acct-open-gh').addEventListener('click', () => $('#open-gh').click());
  $('#acct-open-pub').addEventListener('click', () => $('#open-pub').click());
})();

// ---------- Themes ----------
function setTheme(name, mode) {
  if (!BZThemes.NAMES[name]) return;
  themeColors[theme] = colors;
  theme = name;
  if (mode === 'dark' || mode === 'light') retroMode = mode;
  colors = themeColors[name] || { ...BZThemes.defaults(name) };
  themeColors[name] = colors;
  applyColors();
  persist();
}
// Called at the end of every applyColors(): keeps the Settings items in step with the look in use.
window.bzThemeUI = function () {
  const retro = theme === 'retro';
  const label = BZThemes.NAMES[theme] + (retro ? ' ' + retroMode : '');
  $('#mi-theme .mi-label').textContent = `Theme: ${label}…`;
  $('#mi-colors').disabled = retro;
  $('#mi-colors .mi-desc').textContent = retro
    ? 'Retro has its own fixed colors. Pick Original or Cyberpunk to change colors.'
    : 'Change the main and secondary colors of the whole app.';
  if (window.bzSetupRefresh) window.bzSetupRefresh();
};
window.bzThemeUI();

// ---------- Setup page ----------
const SETUP_VERSION = 2; // shown again only when a later version has a new setup page
(function () {
  let resolveGate;
  window.bzSetupGate = new Promise((r) => { resolveGate = r; }); // the What's new tour waits for this
  let box = null, tab = 0, open = false;
  const TABS = ['Welcome', 'Look', 'Editor', 'Tools', 'GitHub'];

  const el = (tag, attrs, html) => { const e = document.createElement(tag); if (attrs) Object.assign(e, attrs); if (html !== undefined) e.innerHTML = html; return e; };

  function paneWelcome() {
    return `<p>Welcome. This page lets you set up the main things before you start. Nothing here is permanent: every choice can be changed later from <b>⚙ Settings</b> (the gear at the bottom of the left bar), and GitHub is under your <b>profile picture</b> in the same bar.</p>
      <p>Use <b>Next</b> to go through each page, or close this window any time to use the defaults.</p>
      <ul><li><b>Look</b>: Original, Cyberpunk or Retro.</li><li><b>Editor</b>: suggestions, auto save, word wrap and text size.</li><li><b>Tools</b>: languages, the Ubuntu terminal and the optional AI.</li><li><b>GitHub</b>: sign in to save your work online.</li></ul>`;
  }
  function paneLook() {
    const card = (id, name, desc) => `<button class="su-card${theme === id ? ' sel' : ''}" data-theme="${id}"><span class="su-prev su-prev-${id}${id === 'retro' ? ' ' + retroMode : ''}"><i></i><i></i><i></i></span><b>${name}</b><small>${desc}</small></button>`;
    const retro = theme === 'retro';
    return `<div class="su-cards">${card('original', 'Original', 'Purple and white. Rounded and calm.')}${card('cyberpunk', 'Cyberpunk', 'Near-black with glowing neon.')}${card('retro', 'Retro', 'Old-computer look with a menu bar.')}</div>
      <div class="su-row-line" ${retro ? '' : 'hidden'}><span>Retro style:</span>
        <button class="su-seg${retroMode === 'dark' ? ' sel' : ''}" data-retro="dark">Dark (green on black)</button>
        <button class="su-seg${retroMode === 'light' ? ' sel' : ''}" data-retro="light">Light (grey windows)</button></div>
      <div class="su-row-line" ${retro ? 'hidden' : ''}><button id="su-colors">Change colors…</button><small>Pick your own main and secondary color for ${BZThemes.NAMES[theme]}.</small></div>
      <small class="su-note">Retro uses its own fixed colors, and also swaps the left bar for a text menu bar across the top.</small>`;
  }
  function paneEditor() {
    const chk = (k, name, desc, on) => `<label class="su-check"><input type="checkbox" data-k="${k}" ${on ? 'checked' : ''}/><span><b>${name}</b><small>${desc}</small></span></label>`;
    return chk('complete', 'Code suggestions', 'Suggests names and function arguments as you type.', completionOn)
      + chk('autosave', 'Auto save', 'Saves your files about a second after you stop typing.', autoSave)
      + chk('wrap', 'Word wrap', 'Wraps long lines instead of scrolling sideways.', wordWrap)
      + `<div class="su-row-line"><span>Text size:</span><button id="su-smaller">−</button><b id="su-size">${fontSize}</b><button id="su-bigger">+</button></div>`;
  }
  function paneTools() {
    const row = (id, name, desc) => `<div class="su-tool"><span><b>${name}</b><small>${desc}</small></span><button id="${id}">Open…</button></div>`;
    return row('su-langs', 'Languages', 'See which languages are ready to run and install the missing ones.')
      + row('su-ubuntu', 'Ubuntu terminal', 'A real Ubuntu command line inside BZ Code. Nothing is installed unless you choose it.')
      + row('su-ai', 'AI assistant (optional)', 'A small AI that runs only on your computer. Your computer is tested before it is turned on.');
  }
  function paneGithub() {
    const inn = typeof acctSignedIn !== 'undefined' && acctSignedIn;
    return `<p>${inn ? 'You are signed in to GitHub. Your account menu is the <b>profile picture</b> at the bottom of the left bar.' : 'Sign in with GitHub to save your folders to GitHub and open your projects. You can skip this and do it any time from the <b>profile picture</b> at the bottom of the left bar.'}</p>
      ${inn ? '' : '<div class="su-row-line"><button id="su-gh" class="primary">Sign in with GitHub</button></div>'}`;
  }
  const PANES = [paneWelcome, paneLook, paneEditor, paneTools, paneGithub];

  function build() {
    if (box) return;
    box = el('div', { id: 'su-modal', hidden: true });
    box.innerHTML = `<div id="su-box"><div id="su-head"><h3>Set up BZ Code</h3><div class="sub">You can change everything here later in Settings.</div></div>
      <div id="su-tabs"></div><div id="su-pane"></div>
      <div class="tut-actions"><button id="su-skip">Close</button><span class="spacer"></span><button id="su-back">Back</button><button id="su-next" class="primary">Next</button></div></div>`;
    document.body.appendChild(box);
    $('#su-skip').addEventListener('click', finish);
    $('#su-back').addEventListener('click', () => show(tab - 1));
    $('#su-next').addEventListener('click', () => { if (tab >= TABS.length - 1) finish(); else show(tab + 1); });
    $('#su-tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) show(Number(b.dataset.i)); });
    const pane = $('#su-pane');
    pane.addEventListener('click', (e) => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.theme) setTheme(t.dataset.theme);
      else if (t.dataset.retro) setTheme('retro', t.dataset.retro);
      else if (t.id === 'su-colors') $('#mi-colors').click();
      else if (t.id === 'su-bigger') { $('#mi-bigger').click(); render(); }
      else if (t.id === 'su-smaller') { $('#mi-smaller').click(); render(); }
      else if (t.id === 'su-langs') $('#mi-langs').click();
      else if (t.id === 'su-ubuntu') $('#mi-ubuntu').click();
      else if (t.id === 'su-ai') { $('#su-modal').hidden = true; window.bzSuReturn = true; window.bzOpenAiPage && window.bzOpenAiPage('overview'); } // the setup page comes back when you leave the AI page
      else if (t.id === 'su-gh') $('#acct-btn').click();
    });
    pane.addEventListener('change', (e) => {
      const c = e.target.closest('input[data-k]'); if (!c) return;
      const k = c.dataset.k;
      if (k === 'complete' && c.checked !== completionOn) $('#mi-complete').click();
      if (k === 'autosave' && c.checked !== autoSave) $('#mi-autosave').click();
      if (k === 'wrap' && c.checked !== wordWrap) $('#mi-wrap').click();
    });
    document.addEventListener('keydown', (e) => { if (open && e.key === 'Escape' && !anotherModalOpen()) finish(); });
  }
  // Escape should close the window on top (for example Languages), not this one underneath.
  function anotherModalOpen() {
    return [...document.querySelectorAll('[id$="-modal"]')].some((m) => m !== box && !m.hidden);
  }
  function render() {
    if (!box) return;
    $('#su-tabs').innerHTML = TABS.map((t, i) => `<button data-i="${i}" class="${i === tab ? 'sel' : ''}">${t}</button>`).join('');
    $('#su-pane').innerHTML = PANES[tab]();
    $('#su-back').disabled = tab === 0;
    $('#su-next').textContent = tab >= TABS.length - 1 ? 'Finish' : 'Next';
  }
  function show(n) { tab = Math.max(0, Math.min(TABS.length - 1, n)); render(); }
  window.bzSetupRefresh = () => { if (open) render(); if (topen) renderTheme(); };
  function openSetup(n) { build(); open = true; box.hidden = false; show(n || 0); }
  function finish() {
    if (!box) return;
    box.hidden = true; open = false;
    if (setupVersion < SETUP_VERSION) { setupVersion = SETUP_VERSION; persist(); }
    resolveGate();
    if (!tutorialSeen) showTutorialAsk(); // a brand new person gets the welcome tour question next
    if (editor) editor.focus();
  }

  // Called once the saved session has been read. Shows the page the first time ever, and once after updating to a version with a new one.
  window.bzSetupMaybe = function () {
    if (setupVersion >= SETUP_VERSION) { resolveGate(); if (!tutorialSeen) showTutorialAsk(); return; }
    openSetup(0);
  };
  // Settings -> Theme… is its own small page (just the look), not the whole setup page.
  let tbox = null, topen = false;
  function renderTheme() { $('#th-pane').innerHTML = paneLook(); }
  function closeTheme() { if (tbox) tbox.hidden = true; topen = false; if (editor) editor.focus(); }
  function openTheme() {
    if (!tbox) {
      tbox = el('div', { id: 'th-modal', hidden: true });
      tbox.innerHTML = `<div id="th-box"><div id="su-head"><h3>Theme</h3><div class="sub">Pick how BZ Code looks. Changes show right away.</div></div><div id="th-pane" class="su-pane"></div><div class="tut-actions"><span class="spacer"></span><button id="th-done" class="primary">Done</button></div></div>`;
      document.body.appendChild(tbox);
      $('#th-done').addEventListener('click', closeTheme);
      $('#th-pane').addEventListener('click', (e) => {
        const t = e.target.closest('button'); if (!t) return;
        if (t.dataset.theme) setTheme(t.dataset.theme);
        else if (t.dataset.retro) setTheme('retro', t.dataset.retro);
        else if (t.id === 'su-colors') $('#mi-colors').click();
      });
      document.addEventListener('keydown', (e) => { if (topen && e.key === 'Escape' && ![...document.querySelectorAll('[id$="-modal"]')].some((m) => m !== tbox && !m.hidden)) closeTheme(); });
    }
    topen = true; tbox.hidden = false; renderTheme();
  }
  $('#mi-theme').addEventListener('click', () => { closeViewMenu(); openTheme(); });
  $('#mi-setup').addEventListener('click', () => { closeViewMenu(); openSetup(0); });
})();
