// v2.0 part 3: drag handles on the file list and the AI chat panel. Same idea as the Output panel:
// drag to resize, and drag all the way in to close it.
(function () {
  const side = $('#sidebar'), chat = $('#chat-panel');
  function apply() {
    if (!side.classList.contains('collapsed')) side.style.width = sidebarW + 'px'; else side.style.width = '';
    chat.style.width = chatW + 'px';
  }
  window.bzApplyWidths = apply;
  new MutationObserver(apply).observe(side, { attributes: true, attributeFilter: ['class'] });
  apply();

  function drag(handle, el, dirIn, get, set, min, max, closeBelow, close) {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const x0 = e.clientX, w0 = el.offsetWidth;
      let toEnd = false;
      el.style.transition = 'none';
      document.body.style.cursor = 'ew-resize';
      const move = (ev) => {
        const raw = w0 + dirIn * (ev.clientX - x0);
        toEnd = raw < closeBelow;
        set(Math.max(min, Math.min(max, raw)));
        el.style.width = get() + 'px';
        el.style.opacity = toEnd ? '.4' : '';
      };
      const up = () => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        el.style.transition = ''; el.style.opacity = ''; document.body.style.cursor = '';
        if (toEnd) { set(w0); close(); }
        persist(); window.dispatchEvent(new Event('resize'));
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
  }
  // file list: its handle is on its right edge, so dragging right makes it wider
  drag($('#sidebar-resizer'), side, 1, () => sidebarW, (v) => { sidebarW = v; }, 140, 600, 90, () => setSidebarHidden(true));
  // chat panel: its handle is on its left edge, so dragging left makes it wider
  drag($('#chat-resizer'), chat, -1, () => chatW, (v) => { chatW = v; }, 240, 700, 150, () => { aiChatPanel = false; if (window.bzAiSync) window.bzAiSync(); persist(); });
})();
