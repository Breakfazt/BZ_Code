// Color maths and theme building for the "Colors" settings page.
// Works in the app (global ColorTools) and in Node tests (module.exports).
(function (root) {
  const DEFAULTS = { main: '#8b5cf6', secondary: '#ffffff' };

  // The original purple-and-white look, exactly as shipped. Used whenever both colors are the defaults.
  const ORIGINAL = {
    css: {
      '--bg': '#1a1326', '--bg-side': '#221933', '--bg-bar': '#2d1f45', '--bg-hover': '#35254f',
      '--bg-select': '#46327a', '--border': '#3b2a5c', '--bg-deep': '#2f2247', '--dot': '#3a2b5c',
      '--text': '#e9e4f5', '--muted': '#a99cc8',
      '--purple': '#8b5cf6', '--purple-hi': '#a78bfa', '--lavender': '#c4b5fd',
      '--white': '#ffffff', '--on-main': '#ffffff',
    },
    monaco: {
      comment: '7d6e9c', keyword: 'c4a7ff',
      colors: {
        'editor.background': '#1a1326', 'editor.foreground': '#e9e4f5',
        'editorLineNumber.foreground': '#6b5a8f', 'editorLineNumber.activeForeground': '#ffffff',
        'editorCursor.foreground': '#ffffff', 'editor.selectionBackground': '#4c3584',
        'editor.lineHighlightBackground': '#241a38', 'editorWidget.background': '#221933',
        'editorSuggestWidget.background': '#221933', 'editorSuggestWidget.selectedBackground': '#46327a',
        'editorIndentGuide.background1': '#2f2247',
        'editorOverviewRuler.errorForeground': '#ff4d6d', 'editorOverviewRuler.warningForeground': '#f5d98a',
        'editorError.foreground': '#ff4d6d',
      },
    },
    term: { background: '#1a1326', foreground: '#e9e4f5', cursor: '#ffffff', selectionBackground: '#46327a' },
  };

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  // Accepts "#abc", "abc", "#aabbcc", "aabbcc" (any case). Returns "#rrggbb" or null.
  function normHex(s) {
    if (typeof s !== 'string') return null;
    let h = s.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return '#' + h.toLowerCase();
  }

  function hexToRgb(hex) {
    const h = normHex(hex);
    if (!h) return null;
    return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
  }

  function rgbToHex(r, g, b) {
    const x = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + x(r) + x(g) + x(b);
  }

  // h 0-360, s and l 0-1
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h, s, l };
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
  }

  // h 0-360, s and v 0-1 (used by the color wheel)
  function hsvToRgb(h, s, v) {
    h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); v = clamp(v, 0, 1);
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d !== 0) {
      if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (mx === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h, s: mx === 0 ? 0 : d / mx, v: mx };
  }

  // Relative luminance 0-1 (WCAG)
  function luminance(hex) {
    const c = hexToRgb(hex);
    if (!c) return 0;
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }

  const readableOn = (hex) => (luminance(hex) > 0.4 ? '#14101f' : '#ffffff');

  function isDefault(main, secondary) {
    return normHex(main) === DEFAULTS.main && normHex(secondary) === DEFAULTS.secondary;
  }

  // Builds the whole palette from the two colors the user picks.
  //   main      -> backgrounds, borders, buttons, accents
  //   secondary -> highlights: active tab/file marker, titles, cursor, active line number
  function derive(mainIn, secondaryIn) {
    const main = normHex(mainIn) || DEFAULTS.main;
    const secondary = normHex(secondaryIn) || DEFAULTS.secondary;
    if (main === DEFAULTS.main && secondary === DEFAULTS.secondary) return JSON.parse(JSON.stringify(ORIGINAL));

    const m = hexToRgb(main);
    const { h, s, l } = rgbToHsl(m.r, m.g, m.b);
    const k = Math.min(1, s / 0.6);           // grey mains give grey backgrounds
    const hsl = (sat, light) => hslToHex(h, sat * k, light);

    const bg = hsl(0.33, 0.11), side = hsl(0.33, 0.15), bar = hsl(0.38, 0.20), hover = hsl(0.37, 0.24);
    const select = hsl(0.42, 0.34), border = hsl(0.37, 0.27), deep = hsl(0.36, 0.21), dot = hsl(0.37, 0.26);
    const text = hsl(0.5, 0.93), muted = hsl(0.3, 0.72);
    const hi = hslToHex(h, s, l < 0.7 ? Math.min(0.85, l + 0.1) : l - 0.1);
    const lav = hslToHex(h, Math.min(0.97, s), 0.85);

    const css = {
      '--bg': bg, '--bg-side': side, '--bg-bar': bar, '--bg-hover': hover, '--bg-select': select,
      '--border': border, '--bg-deep': deep, '--dot': dot, '--text': text, '--muted': muted,
      '--purple': main, '--purple-hi': hi, '--lavender': lav,
      '--white': secondary, '--on-main': readableOn(main),
    };
    const strip = (c) => c.slice(1);
    return {
      css,
      monaco: {
        comment: strip(hsl(0.2, 0.51)), keyword: strip(hslToHex(h, Math.min(1, s), 0.82)),
        colors: {
          'editor.background': bg, 'editor.foreground': text,
          'editorLineNumber.foreground': hsl(0.22, 0.45), 'editorLineNumber.activeForeground': secondary,
          'editorCursor.foreground': secondary, 'editor.selectionBackground': hsl(0.43, 0.35),
          'editor.lineHighlightBackground': hsl(0.33, 0.14), 'editorWidget.background': side,
          'editorSuggestWidget.background': side, 'editorSuggestWidget.selectedBackground': select,
          'editorIndentGuide.background1': deep,
          'editorOverviewRuler.errorForeground': '#ff4d6d', 'editorOverviewRuler.warningForeground': '#f5d98a',
          'editorError.foreground': '#ff4d6d',
        },
      },
      term: { background: bg, foreground: text, cursor: secondary, selectionBackground: select },
    };
  }

  const api = {
    DEFAULTS, ORIGINAL, normHex, hexToRgb, rgbToHex, rgbToHsl, hslToHex, hsvToRgb, rgbToHsv,
    luminance, readableOn, isDefault, derive,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ColorTools = api;
})(typeof self !== 'undefined' ? self : this);
