// Finds error locations in what a program printed: Python tracebacks, gcc/clang/javac messages,
// Go, Rust, TypeScript, and Node / Java stack traces. Loaded as a plain script (global ErrorTools)
// and also usable from Node for tests.
(function (root) {
  'use strict';

  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const isWin = /^[A-Za-z]:[\\/]/;
  // A path token: optional drive letter, then anything without spaces/colons/parens.
  const P = '((?:[A-Za-z]:)?[^\\s:()"\']+?)';

  // Returns { groups: [{ message, severity, items: [{file, line, col}], innerIsLast }] }
  // The "primary" location of a group is items[innerIsLast ? items.length - 1 : 0].
  function parseErrors(raw) {
    const lines = strip(raw).replace(/\r/g, '').split('\n');
    const groups = [];
    let m;

    // ---- Python traceback: File "x", line N ... final "SomeError: msg"
    for (let i = 0; i < lines.length; i++) {
      if (!/^Traceback \(most recent call last\):/.test(lines[i])) continue;
      const items = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        if ((m = /^\s+File "([^"]+)", line (\d+)/.exec(lines[j]))) { items.push({ file: m[1], line: +m[2], col: 0 }); continue; }
        if (/^\s/.test(lines[j]) || !lines[j].trim()) continue;
        break;
      }
      const message = (lines[j] || '').trim() || 'Error';
      if (items.length) groups.push({ message, severity: 'error', items, innerIsLast: true });
      i = j;
    }
    // Python syntax errors print a lone File frame before the message.
    for (let i = 0; i < lines.length; i++) {
      if (!(m = /^\s*File "([^"]+)", line (\d+)\s*$/.exec(lines[i]))) continue;
      if (groups.some((g) => g.items.some((it) => it.file === m[1] && it.line === +m[2]))) continue;
      let msg = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        if (/^\w*(Error|Exception)\b/.test(lines[j])) { msg = lines[j].trim(); break; }
      }
      if (msg) groups.push({ message: msg, severity: 'error', items: [{ file: m[1], line: +m[2], col: 0 }], innerIsLast: true });
    }

    // ---- file:line[:col]: error|warning: message   (gcc, clang, javac, go vet, many others)
    const gcc = new RegExp('^' + P + ':(\\d+)(?::(\\d+))?:\\s*(?:fatal )?(error|warning)\\b:?\\s*(.*)$');
    // ---- Go compiler: file.go:L:C: message
    const go = new RegExp('^' + P + '\\.go:(\\d+):(\\d+):\\s*(.+)$');
    // ---- tsc: file(L,C): error TS1234: message
    const tsc = new RegExp('^' + P + '\\((\\d+),(\\d+)\\):\\s*(error|warning)\\s+(.*)$');
    for (const ln of lines) {
      if ((m = tsc.exec(ln))) groups.push({ message: m[5], severity: m[4] === 'warning' ? 'warning' : 'error', items: [{ file: m[1], line: +m[2], col: +m[3] }], innerIsLast: false });
      else if ((m = gcc.exec(ln))) groups.push({ message: m[5] || m[4], severity: m[4] === 'warning' ? 'warning' : 'error', items: [{ file: m[1], line: +m[2], col: +(m[3] || 0) }], innerIsLast: false });
      else if ((m = go.exec(ln)) && !/^\s/.test(ln)) groups.push({ message: m[4], severity: 'error', items: [{ file: m[1] + '.go', line: +m[2], col: +m[3] }], innerIsLast: false });
    }

    // ---- Rust: "error[E0425]: message" followed by "  --> file:L:C"
    for (let i = 0; i < lines.length; i++) {
      if (!(m = /^(error|warning)(?:\[\w+\])?:\s*(.*)$/.exec(lines[i]))) continue;
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const a = new RegExp('^\\s*-->\\s*' + P + ':(\\d+):(\\d+)').exec(lines[j]);
        if (a) { groups.push({ message: m[2], severity: m[1], items: [{ file: a[1], line: +a[2], col: +a[3] }], innerIsLast: false }); break; }
      }
    }
    // Rust panic: thread 'main' panicked at src/main.rs:4:5:  (message on the next line in newer versions)
    for (let i = 0; i < lines.length; i++) {
      if (!(m = new RegExp("panicked at (?:" + P + ":(\\d+):(\\d+)|'[^']*', " + P + ":(\\d+):(\\d+))").exec(lines[i]))) continue;
      const file = m[1] || m[4];
      const line = +(m[2] || m[5]);
      const col = +(m[3] || m[6]);
      const msg = lines[i + 1] && lines[i + 1].trim() && !/^note:/.test(lines[i + 1]) ? lines[i + 1].trim() : 'panic';
      groups.push({ message: msg, severity: 'error', items: [{ file, line, col }], innerIsLast: false });
    }

    // ---- Node: stack frames "at fn (file:L:C)" or "at file:L:C", innermost first
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*at\s/.test(lines[i]) || (i > 0 && /^\s*at\s/.test(lines[i - 1]))) continue;
      const items = [];
      let j = i;
      for (; j < lines.length && /^\s*at\s/.test(lines[j]); j++) {
        const f = new RegExp('\\(?(?:file:///)?' + P + ':(\\d+):(\\d+)\\)?\\s*$').exec(lines[j]);
        if (f && !/node:|node_modules/.test(lines[j])) items.push({ file: f[1], line: +f[2], col: +f[3] });
        else if ((m = new RegExp('\\(' + P + '\\.(?:java|kt|scala):(\\d+)\\)\\s*$').exec(lines[j]))) {
          const jm = /\(([^():]+\.(?:java|kt|scala)):(\d+)\)\s*$/.exec(lines[j]);
          if (jm) items.push({ file: jm[1], line: +jm[2], col: 0 });
        }
      }
      let message = '';
      for (let k = i - 1; k >= Math.max(0, i - 8) && !message; k--) {
        if (/(Error|Exception)\b/.test(lines[k]) && !/^\s*at\s/.test(lines[k])) message = lines[k].trim();
      }
      if (items.length && message) groups.push({ message, severity: 'error', items, innerIsLast: false });
      i = j - 1;
    }

    // De-duplicate identical locations (gcc and Rust patterns can overlap).
    const seen = new Set();
    const result = groups.filter((g) => {
      const it = g.items[g.innerIsLast ? g.items.length - 1 : 0];
      const key = it.file + ':' + it.line + ':' + g.message;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { groups: result };
  }

  const tools = { parseErrors };
  if (typeof module !== 'undefined' && module.exports) module.exports = tools;
  else root.ErrorTools = tools;
})(typeof self !== 'undefined' ? self : this);
