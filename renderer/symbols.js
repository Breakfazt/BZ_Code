// Reads source code and works out what is defined in it: functions (with their parameters),
// classes (with their methods, fields and base classes), variables and other names. It uses
// simple patterns rather than a real parser, so it works for many languages at once.
// Loaded as a plain script in the editor window (global SymbolTools) and required by the main
// process when it indexes a project folder.
(function (root) {
  'use strict';

  // Words that appear everywhere and aren't worth suggesting (the editor already knows keywords).
  const STOP = new Set((
    'and,not,for,while,else,elif,return,import,from,def,class,true,false,none,null,self,this,var,let,const,' +
    'new,void,int,char,float,double,long,static,public,private,protected,final,try,catch,finally,throw,throws,' +
    'with,pass,break,continue,switch,case,default,function,async,await,yield,lambda,string,bool,boolean,' +
    'struct,enum,type,impl,use,mod,pub,fn,mut,package,extends,implements,interface,namespace,using,include,' +
    'define,typedef,sizeof,then,end,done,fun,val,undefined,typeof,instanceof,delete,extern,inline,volatile,' +
    'register,goto,union,template,typename,virtual,override,operator,friend,explicit,constexpr,nullptr,' +
    'except,raise,global,nonlocal,del,the,div,span,href,src'
  ).split(','));

  const IDENT = /[A-Za-z_$][A-Za-z0-9_$]{2,}/g;
  const RANK = { word: 0, variable: 1, function: 2, class: 3 };
  const SELF = new Set(['self', 'this', 'cls']);

  // Names that look like calls or declarations but are really keywords.
  const NOT_FN = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'else', 'elif', 'do', 'sizeof', 'typeof', 'delete',
    'throw', 'case', 'using', 'print', 'echo', 'assert', 'super', 'def', 'function', 'await', 'yield', 'raise',
    'lambda', 'with', 'in', 'not', 'and', 'or', 'fn', 'func', 'fun',
  ]);
  const NOT_FIELD = new Set([
    'public', 'private', 'protected', 'default', 'case', 'return', 'static', 'final', 'abstract', 'async',
    'override', 'virtual', 'inline', 'readonly', 'export', 'const', 'let', 'var', 'val', 'mut', 'get', 'set',
    'fn', 'func', 'function', 'def', 'if', 'else', 'for', 'while', 'switch', 'new', 'throw', 'delete', 'using',
    'typedef', 'break', 'continue', 'do', 'try', 'catch', 'finally', 'class', 'struct', 'enum', 'interface',
    'extends', 'implements', 'import', 'package', 'namespace', 'template', 'typename', 'void', 'int', 'bool',
    'char', 'float', 'double', 'long', 'short', 'string', 'String', 'object', 'unsigned', 'signed', 'auto',
  ]);

  // ---------- Parameters ----------
  // Splits "a, b: Dict[str, int], c=3" on the commas that are not inside brackets.
  function splitParams(s) {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of s) {
      if ('([{<'.includes(ch)) depth++;
      else if (')]}>'.includes(ch)) depth--;
      if (ch === ',' && depth <= 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  }

  // "int count = 3" -> count,  "name: str" -> name,  "std::string s" -> s.
  // first=true is for languages that write the name first and the type after ("a int", as in Go).
  function paramName(p, first) {
    const q = p
      .replace(/=.*$/s, '')
      .replace(/(?<!:):(?!:).*$/s, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/[*&]+/g, ' ')
      .trim();
    const ids = q.match(/[A-Za-z_$][\w$]*/g);
    if (!ids) return '';
    return first ? ids[0] : ids[ids.length - 1];
  }

  function paramNames(sig, first) {
    return splitParams(sig || '')
      .filter((p) => !/^(\*|\.\.\.)/.test(p)) // *args, **kwargs, ...rest
      .map((p) => paramName(p, first))
      .filter((n) => n && !SELF.has(n) && n !== 'void');
  }

  // The parameter list as it is shown to the user, without self/this.
  function displaySig(sig) {
    return splitParams(sig || '').filter((p) => !SELF.has(paramName(p, false))).join(', ');
  }

  // ---------- Definitions ----------
  const C_MODS = '(?:(?:public|private|protected|static|final|abstract|async|override|virtual|inline|extern|export|unsafe|const|constexpr|synchronized)[ \\t]+)*';
  const C_NOT = '(?!(?:return|else|new|delete|throw|case|goto|using|typedef|print|echo|await|yield|raise|assert|del|import|from|elif|if|for|while|switch)\\b)';
  const FN_RES = [
    { re: /\b(def|function|fn|func|fun|sub)[ \t]+([A-Za-z_$][\w$]*)[ \t]*(?:<[^>\n]*>)?[ \t]*\(([^)\n]*)\)/g, name: 2, sig: 3, kw: 1 },
    { re: /\bfunc[ \t]*\([^)\n]*\)[ \t]*([A-Za-z_$][\w$]*)[ \t]*\(([^)\n]*)\)/g, name: 1, sig: 2, go: true },
    { re: /\b(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*(?:async[ \t]*)?\(([^)\n]*)\)[ \t]*(?::[^=\n]+)?=>/g, name: 1, sig: 2 },
    {
      re: new RegExp(
        '^[ \\t]*' + C_MODS + C_NOT +
        '[A-Za-z_][\\w:<>,\\[\\]*&.]*[ \\t]+\\**&?([A-Za-z_$][\\w$]*)[ \\t]*\\(([^)\\n"\'`]*)\\)[ \\t]*(?:const[ \\t]*)?(?:\\{|;|$)',
        'gm'
      ),
      name: 1,
      sig: 2,
    },
  ];
  const OTHER_DEFS = [
    [/\b(?:class|struct|interface|enum|trait|impl|object|namespace|module|record)[ \t]+([A-Za-z_$][\w$]*)/g, 'class'],
    [/\btype[ \t]+([A-Za-z_$][\w$]*)[ \t]*(?:=|struct|interface)/g, 'class'],
    [/\b(?:const|let|var|val|static|final)[ \t]+([A-Za-z_$][\w$]*)/g, 'variable'],
    [/^[ \t]*([A-Za-z_$][\w$]*)[ \t]*=(?!=)/gm, 'variable'],
  ];

  // Returns a Map of name -> { kind, sig, pn, count, first, last }.
  //   kind  'class' | 'function' | 'variable' | 'word'
  //   sig   the parameter text for functions ('' = takes nothing, null = not a function / unknown)
  //   pn    parameter names, comma separated
  //   count how often the name appears; first / last are the line numbers of the first and last use
  function extractSymbols(text, limit) {
    const max = limit || 3000;
    const out = new Map();

    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const lineAt = (off) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= off) lo = mid; else hi = mid - 1;
      }
      return lo + 1;
    };

    const fresh = () => ({ kind: 'word', sig: null, pn: '', count: 0, first: 0, last: 0 });
    const define = (name, kind, sig, nameFirst) => {
      if (name.length < 3 || STOP.has(name.toLowerCase())) return;
      let e = out.get(name);
      if (!e) { if (out.size >= max) return; e = fresh(); out.set(name, e); }
      if (RANK[kind] > RANK[e.kind]) e.kind = kind;
      if (sig !== undefined && e.sig === null) { e.sig = sig.trim(); e.pn = paramNames(sig, nameFirst).join(','); }
    };

    let m;
    for (const f of FN_RES) {                 // definitions first, so they win when the list is capped
      f.re.lastIndex = 0;
      while ((m = f.re.exec(text))) define(m[f.name], 'function', m[f.sig], f.go || m[f.kw] === 'func');
    }
    for (const [re, kind] of OTHER_DEFS) {
      re.lastIndex = 0;
      while ((m = re.exec(text))) define(m[1], kind);
    }

    IDENT.lastIndex = 0;
    while ((m = IDENT.exec(text))) {
      const name = m[0];
      let e = out.get(name);
      if (!e) {
        if (out.size >= max || STOP.has(name.toLowerCase())) continue;
        e = fresh();
        out.set(name, e);
      }
      e.count++;
      const ln = lineAt(m.index);
      if (!e.first) e.first = ln;
      e.last = ln;
    }
    return out;
  }

  // ---------- Classes ----------
  function skipString(s, i) {
    const q = s[i];
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === q || s[j] === '\n') return j;
    }
    return s.length;
  }

  // Finds the { ... } that belongs to a class header. Returns [bodyStart, bodyEnd] or null.
  function braceBody(text, hdrStart) {
    const open = text.indexOf('{', hdrStart);
    if (open < 0) return null;
    const gap = text.slice(hdrStart, open);
    if (gap.indexOf(';') >= 0 || gap.split('\n').length > 4) return null; // forward declaration, not a body
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      const n = text[i + 1];
      if (c === '/' && n === '/') { const j = text.indexOf('\n', i); if (j < 0) break; i = j; continue; }
      if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); if (j < 0) break; i = j + 1; continue; }
      if (c === '"' || c === "'" || c === '`') { i = skipString(text, i); continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return [open + 1, i]; }
    }
    return [open + 1, text.length];
  }

  // The statements written directly in a class body (not inside method bodies).
  function topLevelStatements(body) {
    const stmts = [];
    let buf = '';
    let depth = 0;
    let paren = 0;
    let inInit = false; // inside a C++ constructor's ": a(a), b(b)" list, where commas don't end a statement
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      const n = body[i + 1];
      if (c === '/' && n === '/') { const j = body.indexOf('\n', i); i = j < 0 ? body.length : j; continue; }
      if (c === '/' && n === '*') { const j = body.indexOf('*/', i + 2); i = j < 0 ? body.length : j + 1; continue; }
      if (c === '"' || c === "'" || c === '`') { i = skipString(body, i); if (depth === 0) buf += ' '; continue; }
      if (c === '(') paren++;
      else if (c === ')') paren--;
      if (c === '{') { if (depth === 0 && paren <= 0) { stmts.push(buf); buf = ''; inInit = false; } depth++; continue; }
      if (c === '}') { depth--; if (depth === 0) buf = ''; continue; }
      if (depth > 0) continue;
      if (c === ':' && n !== ':' && body[i - 1] !== ':' && paren <= 0 && /\)\s*(?:const\s*|noexcept\s*)?$/.test(buf)) inInit = true;
      if (c === ';' && paren <= 0) { stmts.push(buf); buf = ''; inInit = false; continue; }
      if (c === ',' && paren <= 0 && !inInit) { stmts.push(buf); buf = ''; continue; }
      buf += c;
    }
    if (buf.trim()) stmts.push(buf);
    return stmts;
  }

  // One statement from a class body -> a method, a field, or nothing.
  function parseMember(raw, className) {
    const s = raw
      .replace(/@\w+(?:\([^)]*\))?\s*/g, '')            // annotations
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(?:(?:public|private|protected|default)\s*:\s*)+/, ''); // C++ access labels
    if (!s) return null;
    const eq = s.indexOf('=');

    // "fn new(...)", "def run(...)": whatever follows the keyword is the name, even if it looks like a keyword.
    let m = /^(?:(?:pub|async|unsafe|const|extern|static|public|private|protected|export|default)\s+)*(?:fn|func|function|def)\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(s);
    if (m) return { name: m[1], kind: 'method', sig: m[2].trim(), ctor: m[1] === className || m[1] === 'constructor' };

    m = /([A-Za-z_$~][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/.exec(s);
    if (m && !NOT_FN.has(m[1]) && (eq === -1 || eq > m.index)) {
      const name = m[1].replace(/^~/, '');
      return { name, kind: 'method', sig: m[2].trim(), ctor: name === className || name === 'constructor' };
    }
    m = /^(?:[\w$]+\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?\(([^)]*)\)\s*(?::[^=>]+)?=>/.exec(s) ||
        /^(?:[\w$]+\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\s*\(([^)]*)\)/.exec(s);
    if (m) return { name: m[1], kind: 'method', sig: m[2].trim(), ctor: false };

    const before = eq === -1 ? s : s.slice(0, eq);
    if (before.indexOf('(') >= 0) return null; // a declaration we couldn't read, not a field
    const head = before.replace(/(?<!:):(?!:).*$/s, '').trim();
    const fm = /([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\])?\s*$/.exec(head);
    if (fm && !NOT_FIELD.has(fm[1])) return { name: fm[1], kind: 'field', ctor: false };
    return null;
  }

  const CLASS_HDR = /^[ \t]*(?:(?:export|public|private|protected|static|final|abstract|sealed|partial|data|open|default|pub|internal)[ \t]+)*(class|struct|interface|trait|impl|object|record)(?:<[^>\n]*>)?[ \t]+([A-Za-z_$][\w$]*)([^\n]*)$/gm;
  const indentOf = (l) => l.length - l.trimStart().length;

  // Lines of a Python-style def whose parameters may continue over several lines.
  function joinDef(lines, i) {
    let s = lines[i].trim();
    for (let k = i + 1; k < lines.length && k < i + 8 && s.indexOf(')') < 0; k++) s += ' ' + lines[k].trim();
    return s;
  }

  // Returns [{ name, bases, ctor, members: Map(name -> {kind, sig, pn}), start, end }].
  function extractClasses(text) {
    const classes = [];
    const lines = text.split('\n');
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const lineAt = (off) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= off) lo = mid; else hi = mid - 1;
      }
      return lo + 1;
    };
    const addMember = (cls, name, info) => { if (!cls.members.has(name)) cls.members.set(name, info); };

    CLASS_HDR.lastIndex = 0;
    let h;
    while ((h = CLASS_HDR.exec(text))) {
      const kw = h[1];
      let name = h[2];
      const rest = h[3];
      if (kw === 'impl') { const f = /\bfor\s+([A-Za-z_$][\w$]*)/.exec(rest); if (f) name = f[1]; }
      const startLine = lineAt(h.index);
      // Base classes are the names in the header, before any opening brace.
      const cls = { name, bases: rest.split('{')[0].match(/[A-Za-z_$][\w$]*/g) || [], ctor: null, members: new Map(), start: startLine, end: startLine };

      const pyStyle = /:\s*(#.*)?$/.test(rest) && !/[{;]/.test(rest);
      if (pyStyle) {
        const hdrIndent = indentOf(lines[startLine - 1]);
        let bodyIndent = -1;
        for (let i = startLine; i < lines.length; i++) {
          const ln = lines[i];
          if (!ln.trim()) continue;
          const ind = indentOf(ln);
          if (ind <= hdrIndent) break;
          cls.end = i + 1;
          if (bodyIndent < 0) bodyIndent = ind;
          if (ind === bodyIndent) {
            const t = ln.trim();
            const dm = /^(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)[ \t]*\(([^)]*)\)?/.exec(t.indexOf(')') < 0 ? joinDef(lines, i) : t);
            if (dm) {
              const sig = dm[2].trim();
              const info = { kind: 'method', sig, pn: paramNames(sig, false).join(',') };
              if (dm[1] === '__init__') cls.ctor = { sig, pn: info.pn }; else addMember(cls, dm[1], info);
            } else {
              const fm = /^([A-Za-z_]\w*)[ \t]*(?::[^=]+)?=(?!=)/.exec(t);
              if (fm) addMember(cls, fm[1], { kind: 'field', sig: null, pn: '' });
            }
          }
          const re = /\bself\.([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)/g;
          let sm;
          while ((sm = re.exec(ln))) addMember(cls, sm[1], { kind: 'field', sig: null, pn: '' });
        }
      } else {
        const range = braceBody(text, h.index);
        if (!range) continue;
        const body = text.slice(range[0], range[1]);
        cls.end = lineAt(range[1]);
        for (const stmt of topLevelStatements(body)) {
          const mem = parseMember(stmt, name);
          if (!mem) continue;
          if (mem.kind === 'method') {
            const info = { kind: 'method', sig: mem.sig, pn: paramNames(mem.sig, false).join(',') };
            if (mem.ctor) { if (!cls.ctor) cls.ctor = { sig: info.sig, pn: info.pn }; } else addMember(cls, mem.name, info);
          } else {
            addMember(cls, mem.name, { kind: 'field', sig: null, pn: '' });
          }
        }
        const re = /\b(?:this|self)\s*(?:\.|->)\s*([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=(?!=)/g;
        let fm;
        while ((fm = re.exec(body))) addMember(cls, fm[1], { kind: 'field', sig: null, pn: '' });
      }
      classes.push(cls);
    }
    return classes;
  }

  const tools = { extractSymbols, extractClasses, splitParams, paramNames, displaySig };
  if (typeof module !== 'undefined' && module.exports) module.exports = tools;
  else root.SymbolTools = tools;
})(typeof self !== 'undefined' ? self : this);
