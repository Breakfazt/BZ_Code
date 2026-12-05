// The three looks of BZ Code: Original (purple), Cyberpunk (neon on near-black) and Retro (old-computer, dark or light).
// Each look is a full set of CSS colors plus matching editor and terminal colors, in the same shape colors.js uses.
// Original and Cyberpunk keep the Colors page (a main and a secondary color). Retro has fixed colors.
(function (root) {
  const CT = root.ColorTools;
  const CYBER_DEFAULTS = { main: '#ff2bd6', secondary: '#00f0ff' };

  // mixes two hex colors: t = 0 gives a, t = 1 gives b
  const mix = (a, b, t) => {
    const x = CT.hexToRgb(a), y = CT.hexToRgb(b);
    return CT.rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
  };
  const strip = (c) => c.slice(1);

  // Cyberpunk: near-black backgrounds with a faint tint of the secondary color, neon main color and highlights.
  function cyber(mainIn, secIn) {
    const main = CT.normHex(mainIn) || CYBER_DEFAULTS.main;
    const sec = CT.normHex(secIn) || CYBER_DEFAULTS.secondary;
    const bg = mix('#06060c', sec, 0.03), side = mix('#0c0c18', sec, 0.04), bar = mix('#10101f', sec, 0.05);
    const hover = mix('#171730', main, 0.10), select = mix('#171730', main, 0.28);
    const border = mix('#1f2a4a', main, 0.30), deep = mix('#0e0e20', main, 0.06);
    const text = '#e3faff', muted = '#8aa3bc', hi = mix(main, '#ffffff', 0.28);
    return {
      css: {
        '--bg': bg, '--bg-side': side, '--bg-bar': bar, '--bg-hover': hover, '--bg-select': select,
        '--border': border, '--bg-deep': deep, '--dot': mix('#1f2a4a', main, 0.2),
        '--text': text, '--muted': muted, '--purple': main, '--purple-hi': hi, '--lavender': sec,
        '--white': sec, '--on-main': CT.readableOn(main), '--danger': '#ff5c7a', '--warn': '#fcee0a',
      },
      monaco: {
        base: 'vs-dark', comment: '7488a6', keyword: strip(hi), string: 'fcee0a', number: 'ff9a3c', type: strip(sec),
        colors: {
          'editor.background': bg, 'editor.foreground': text,
          'editorLineNumber.foreground': '#4a5a7a', 'editorLineNumber.activeForeground': sec,
          'editorCursor.foreground': sec, 'editor.selectionBackground': mix('#171730', main, 0.4),
          'editor.lineHighlightBackground': mix(bg, main, 0.07), 'editorWidget.background': side,
          'editorSuggestWidget.background': side, 'editorSuggestWidget.selectedBackground': select,
          'editorIndentGuide.background1': deep,
          'editorOverviewRuler.errorForeground': '#ff5c7a', 'editorOverviewRuler.warningForeground': '#fcee0a',
          'editorError.foreground': '#ff5c7a',
        },
      },
      term: { background: bg, foreground: text, cursor: sec, selectionBackground: select },
    };
  }

  // Retro dark: green phosphor on black.
  const RETRO_DARK = {
    css: {
      '--bg': '#050a06', '--bg-side': '#0a0f0a', '--bg-bar': '#0a0f0a', '--bg-hover': '#12331a', '--bg-select': '#12331a',
      '--border': '#1fa047', '--bg-deep': '#0a1a0f', '--dot': '#12331a',
      '--text': '#33ff66', '--muted': '#1fa047', '--purple': '#33ff66', '--purple-hi': '#7dffa0', '--lavender': '#9dffb8',
      '--white': '#9dffb8', '--on-main': '#050a06', '--danger': '#ff6b5a', '--warn': '#ffb000',
    },
    monaco: {
      base: 'vs-dark', comment: '1fa047', keyword: 'ffb000', string: '9dffb8', number: 'ffe066', type: '33ff66',
      colors: {
        'editor.background': '#0a0f0a', 'editor.foreground': '#33ff66',
        'editorLineNumber.foreground': '#1fa047', 'editorLineNumber.activeForeground': '#9dffb8',
        'editorCursor.foreground': '#33ff66', 'editor.selectionBackground': '#12331a',
        'editor.lineHighlightBackground': '#0d1a10', 'editorWidget.background': '#0a0f0a',
        'editorSuggestWidget.background': '#0a0f0a', 'editorSuggestWidget.selectedBackground': '#12331a',
        'editorIndentGuide.background1': '#12331a',
        'editorOverviewRuler.errorForeground': '#ff6b5a', 'editorOverviewRuler.warningForeground': '#ffb000',
        'editorError.foreground': '#ff6b5a',
      },
    },
    term: { background: '#050a06', foreground: '#33ff66', cursor: '#33ff66', selectionBackground: '#12331a' },
  };

  // Retro light: grey bevelled windows, navy title bars, white editor.
  const RETRO_LIGHT = {
    css: {
      '--bg': '#ffffff', '--bg-side': '#c0c0c0', '--bg-bar': '#c0c0c0', '--bg-hover': '#dfdfdf', '--bg-select': '#b0c4de',
      '--border': '#808080', '--bg-deep': '#e4e4e4', '--dot': '#c0c0c0',
      '--text': '#000000', '--muted': '#505050', '--purple': '#000080', '--purple-hi': '#1084d0', '--lavender': '#000080',
      '--white': '#000080', '--on-main': '#ffffff', '--danger': '#a00000', '--warn': '#806000',
    },
    monaco: {
      base: 'vs', comment: '6a6a6a', keyword: '000080', string: '006400', number: '800080', type: '800000',
      colors: {
        'editor.background': '#ffffff', 'editor.foreground': '#000000',
        'editorLineNumber.foreground': '#808080', 'editorLineNumber.activeForeground': '#000080',
        'editorCursor.foreground': '#000080', 'editor.selectionBackground': '#b0c4de',
        'editor.lineHighlightBackground': '#f0f0f0', 'editorWidget.background': '#c0c0c0',
        'editorSuggestWidget.background': '#c0c0c0', 'editorSuggestWidget.selectedBackground': '#b0c4de',
        'editorIndentGuide.background1': '#d8d8d8',
        'editorOverviewRuler.errorForeground': '#a00000', 'editorOverviewRuler.warningForeground': '#806000',
        'editorError.foreground': '#a00000',
      },
    },
    term: {
      background: '#ffffff', foreground: '#000000', cursor: '#000080', selectionBackground: '#b0c4de',
      black: '#000000', red: '#a00000', green: '#006400', yellow: '#806000', blue: '#000080', magenta: '#800080', cyan: '#006080', white: '#808080',
      brightBlack: '#505050', brightRed: '#c00000', brightGreen: '#008000', brightYellow: '#907000', brightBlue: '#0000c0', brightMagenta: '#a000a0', brightCyan: '#0080a0', brightWhite: '#303030',
    },
  };

  // theme: 'original' | 'cyberpunk' | 'retro'; mode only matters for retro; colors = { main, secondary }
  function palette(theme, mode, colors) {
    if (theme === 'retro') return JSON.parse(JSON.stringify(mode === 'light' ? RETRO_LIGHT : RETRO_DARK));
    if (theme === 'cyberpunk') return cyber(colors && colors.main, colors && colors.secondary);
    return CT.derive(colors && colors.main, colors && colors.secondary);
  }
  function defaults(theme) {
    return theme === 'cyberpunk' ? { ...CYBER_DEFAULTS } : { main: CT.DEFAULTS.main, secondary: CT.DEFAULTS.secondary };
  }
  const NAMES = { original: 'Original', cyberpunk: 'Cyberpunk', retro: 'Retro' };

  root.BZThemes = { palette, defaults, NAMES, CYBER_DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.BZThemes;
})(typeof self !== 'undefined' ? self : this);
