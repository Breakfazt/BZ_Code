// Debug sessions for BZ Code. Pure Node (no Electron) so it can be tested on its own.
// Python: runs debug/dbg_py.py (Python's own bdb debugger) and talks to it over a local socket.
// JavaScript: runs `node --inspect-brk` and talks to Node's built-in inspector over a WebSocket.
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const { fileURLToPath, pathToFileURL } = require('url');

// ---------- A tiny WebSocket client (so no extra package is needed) ----------
function wsConnect(host, port, urlPath) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host, port, path: urlPath,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    });
    req.on('error', reject);
    req.on('response', () => reject(new Error('The debugger did not accept the connection.')));
    req.on('upgrade', (_res, socket, head) => {
      const handlers = { message: [], close: [] };
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      let partial = null;
      const parse = () => {
        for (;;) {
          if (buf.length < 2) return;
          const fin = (buf[0] & 0x80) !== 0;
          const op = buf[0] & 0x0f;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 8) { socket.end(); return; }
          if (op === 9) { sendFrame(10, payload); continue; }
          if (op === 1 || op === 2 || op === 0) {
            partial = op === 0 && partial ? Buffer.concat([partial, payload]) : Buffer.from(payload);
            if (fin) { const t = partial.toString('utf8'); partial = null; handlers.message.forEach((h) => h(t)); }
          }
        }
      };
      const sendFrame = (op, payload) => {
        const mask = crypto.randomBytes(4);
        let header;
        if (payload.length < 126) header = Buffer.from([0x80 | op, 0x80 | payload.length]);
        else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | op; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2); }
        else { header = Buffer.alloc(10); header[0] = 0x80 | op; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
        const masked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
        socket.write(Buffer.concat([header, mask, masked]));
      };
      socket.on('data', (d) => { buf = Buffer.concat([buf, d]); parse(); });
      socket.on('close', () => handlers.close.forEach((h) => h()));
      socket.on('error', () => {});
      parse();
      resolve({
        send: (text) => sendFrame(1, Buffer.from(text, 'utf8')),
        onMessage: (h) => handlers.message.push(h),
        onClose: (h) => handlers.close.push(h),
        close: () => { try { socket.destroy(); } catch { /* already closed */ } },
      });
    });
    req.end();
  });
}

// ---------- Helpers ----------
const q = (s) => `"${s}"`;
const isUserUrl = (u) => typeof u === 'string' && u.startsWith('file://') && !/[\\/]node_modules[\\/]/.test(decodeURIComponent(u));
const shortText = (s, n = 160) => {
  s = String(s).replace(/[\r\n]+/g, ' ');
  return s.length > n ? s.slice(0, n - 3) + '...' : s;
};

function fmtRemote(v) {
  if (!v) return 'undefined';
  if (v.type === 'string') return JSON.stringify(shortText(v.value));
  if (v.type === 'undefined') return 'undefined';
  if (v.subtype === 'null') return 'null';
  if (v.type === 'object' || v.type === 'function') {
    const pr = v.preview;
    if (pr && Array.isArray(pr.properties) && v.type === 'object') {
      const items = pr.properties.slice(0, 8).map((p) => {
        const val = p.type === 'string' ? JSON.stringify(p.value) : p.value;
        return pr.subtype === 'array' ? val : `${p.name}: ${val}`;
      });
      if (pr.overflow || pr.properties.length > 8) items.push('…');
      const body = items.join(', ');
      if (pr.subtype === 'array') return shortText(`${pr.description.replace(/\(\d+\)$/, '')}(${pr.properties.length}${pr.overflow ? '+' : ''}) [${body}]`);
      return shortText(pr.description && pr.description !== 'Object' ? `${pr.description} {${body}}` : `{${body}}`);
    }
    return shortText(v.description || v.className || v.type);
  }
  if (v.unserializableValue) return v.unserializableValue;
  return shortText(v.value);
}

// ---------- Helper programs that talk JSON over a local socket (Python and Java/Kotlin) ----------
function startSocketAdapter(o, makeCmd) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    let conn = null;
    let proc = null;
    let ended = false;
    const exit = (code) => { if (!ended) { ended = true; try { server.close(); } catch { /* closed */ } o.onExit(code); } };
    const write = (m) => { if (conn && !conn.destroyed) conn.write(JSON.stringify(m) + '\n'); };

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const cmd = makeCmd(port);
      o.onOut('info', `> debugging ${path.basename(o.file)}\n`);
      proc = spawn(cmd, { cwd: o.cwd, shell: true, detached: !o.isWin, env: o.env });
      proc.stdout.on('data', (d) => o.onOut('out', d.toString()));
      proc.stderr.on('data', (d) => o.onOut('err', d.toString()));
      proc.on('error', (e) => o.onOut('err', `Failed to start: ${e.message}\n`));
      proc.on('close', (code) => exit(code));
      if (o.onProc) o.onProc(proc);
      resolve({
        proc,
        cmd: (name) => write({ cmd: name }),
        setBreakpoints: (file, lines) => write({ cmd: 'breakpoints', file, lines }),
        stop: () => { /* the caller kills the process */ },
      });
    });
    server.on('connection', (c) => {
      conn = c;
      c.on('error', () => {});
      let buf = '';
      c.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          let m; try { m = JSON.parse(line); } catch { continue; }
          if (m.event === 'ready') {
            for (const [f, lines] of Object.entries(o.breakpoints || {})) write({ cmd: 'breakpoints', file: f, lines });
            write({ cmd: 'go' });
          } else if (m.event === 'terminated') {
            // the process 'close' event reports the exit
          } else {
            o.emit(m);
          }
        }
      });
    });
  });
}

// ---------- JavaScript (Node inspector) ----------
function startNode(o) {
  return new Promise((resolve, reject) => {
    const cmd = `${o.node} --inspect-brk=0 ${q(o.file)}`;
    o.onOut('info', `> debugging ${path.basename(o.file)}\n`);
    const proc = spawn(cmd, { cwd: o.cwd, shell: true, detached: !o.isWin, env: o.env });
    if (o.onProc) o.onProc(proc);
    let ws = null;
    let nextId = 1;
    const waiting = new Map();
    const bpIds = new Map(); // file -> breakpoint ids
    const scripts = new Map(); // script id -> url
    let connecting = false;
    let stderrBuf = '';
    let settled = false;

    const call = (method, params = {}) => new Promise((res, rej) => {
      if (!ws) return rej(new Error('Not connected'));
      const id = nextId++;
      waiting.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const quiet = async (method, params) => { try { return await call(method, params); } catch { return null; } };

    async function setBps(file, lines) {
      for (const id of bpIds.get(file) || []) await quiet('Debugger.removeBreakpoint', { breakpointId: id });
      const ids = [];
      const url = pathToFileURL(file).href;
      for (const n of lines) {
        const r = await quiet('Debugger.setBreakpointByUrl', { lineNumber: Number(n) - 1, url });
        if (r && r.breakpointId) ids.push(r.breakpointId);
      }
      bpIds.set(file, ids);
    }

    async function onPaused(p) {
      if (p.reason === 'Break on start') { await quiet('Debugger.resume'); return; }
      const frames = [];
      const variables = {};
      for (const cf of p.callFrames) {
        const url = cf.url || scripts.get(cf.location.scriptId) || '';
        if (!isUserUrl(url) || frames.length >= 12) continue;
        const id = frames.length;
        let file;
        try { file = fileURLToPath(url); } catch { continue; }
        frames.push({ id, name: cf.functionName || '(main)', file, line: cf.location.lineNumber + 1 });
        const vars = [];
        for (const sc of cf.scopeChain) {
          if (!['local', 'block', 'module', 'script', 'catch'].includes(sc.type) || !sc.object.objectId) continue;
          const r = await quiet('Runtime.getProperties', { objectId: sc.object.objectId, ownProperties: true, generatePreview: true });
          for (const pr of (r && r.result) || []) {
            const v = pr.value;
            if (!v || v.type === 'function' || pr.name === 'arguments' || pr.name.startsWith('__')) continue;
            if (!['exports', 'module', 'require'].includes(pr.name) && !vars.some((x) => x.name === pr.name)) vars.push({ name: pr.name, value: fmtRemote(v), type: v.subtype || v.type });
            if (vars.length >= 80) break;
          }
        }
        variables[id] = vars;
      }
      if (!frames.length) { await quiet('Debugger.stepOver'); return; } // paused somewhere that is not your code
      const hit = p.hitBreakpoints && p.hitBreakpoints.length;
      o.emit({ event: 'stopped', reason: hit ? 'breakpoint' : 'step', frames, variables });
    }

    async function connect(port, id) {
      try {
        ws = await wsConnect('127.0.0.1', port, '/' + id);
      } catch (e) { return reject(e); }
      ws.onMessage((t) => { 
        let m; try { m = JSON.parse(t); } catch { return; }
        if (m.id && waiting.has(m.id)) {
          const w = waiting.get(m.id); waiting.delete(m.id);
          if (m.error) w.rej(new Error(m.error.message)); else w.res(m.result);
        } else if (m.method === 'Runtime.executionContextDestroyed') {
          ws.close(); // the program finished; Node waits for us to let go before it exits
        } else if (m.method === 'Debugger.scriptParsed') {
          scripts.set(m.params.scriptId, m.params.url);
        } else if (m.method === 'Debugger.paused') {
          onPaused(m.params).catch(() => {});
        }
      });
      await call('Runtime.enable');
      await call('Debugger.enable');
      await quiet('Debugger.setBlackboxPatterns', { patterns: ['^node:', 'node_modules'] });
      for (const [f, lines] of Object.entries(o.breakpoints || {})) await setBps(f, lines);
      await call('Runtime.runIfWaitingForDebugger');
      settled = true;
      resolve({
        proc,
        cmd: (name) => {
          const m = { continue: 'Debugger.resume', next: 'Debugger.stepOver', stepIn: 'Debugger.stepInto', stepOut: 'Debugger.stepOut' }[name];
          if (m) { quiet(m); o.emit({ event: 'running' }); }
        },
        setBreakpoints: (file, lines) => { setBps(file, lines).catch(() => {}); },
        stop: () => { if (ws) ws.close(); },
      });
    }

    proc.stdout.on('data', (d) => o.onOut('out', d.toString()));
    proc.stderr.on('data', (d) => {
      const text = d.toString();
      stderrBuf += text;
      const m = /ws:\/\/127\.0\.0\.1:(\d+)\/([0-9a-f-]+)/.exec(stderrBuf);
      if (m && !connecting) { connecting = true; connect(Number(m[1]), m[2]).catch(reject); }
      // Hide the inspector's own chatter; show everything else.
      const keep = text.split(/\r?\n/).filter((l) => l && !/^Debugger (listening|attached)|^For help, see:|^Waiting for the debugger/.test(l));
      if (keep.length) o.onOut('err', keep.join('\n') + '\n');
    });
    proc.on('error', (e) => { o.onOut('err', `Failed to start: ${e.message}\n`); if (!settled) reject(e); });
    proc.on('close', (code) => {
      if (ws) ws.close();
      if (!settled) { settled = true; reject(new Error('The program ended before the debugger could attach.')); }
      o.onExit(code);
    });
  });
}

// ---------- Debug Adapter Protocol (gdb for C, C++ and Rust; delve for Go; netcoredbg for C#) ----------
function dapClient(readable, writable) {
  let buf = Buffer.alloc(0);
  let seq = 1;
  const pending = new Map();
  const listeners = [];
  readable.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, i).toString());
      if (!m) { buf = buf.subarray(i + 4); continue; }
      const len = Number(m[1]);
      if (buf.length < i + 4 + len) return;
      let msg;
      try { msg = JSON.parse(buf.subarray(i + 4, i + 4 + len).toString('utf8')); } catch { msg = null; }
      buf = buf.subarray(i + 4 + len);
      if (!msg) continue;
      if (msg.type === 'response' && pending.has(msg.request_seq)) {
        const p = pending.get(msg.request_seq); pending.delete(msg.request_seq);
        if (msg.success) p.res(msg.body || {}); else p.rej(new Error(msg.message || ('The debugger refused "' + msg.command + '".')));
      } else if (msg.type === 'event') {
        listeners.forEach((l) => l(msg.event, msg.body || {}));
      }
    }
  });
  return {
    request(command, args = {}) {
      return new Promise((res, rej) => {
        const id = seq++;
        pending.set(id, { res, rej });
        const m = JSON.stringify({ seq: id, type: 'request', command, arguments: args });
        try { writable.write(`Content-Length: ${Buffer.byteLength(m)}\r\n\r\n${m}`); } catch (e) { rej(e); }
      });
    },
    on(cb) { listeners.push(cb); },
  };
}

const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();

// adapter: { command, args, tcp, launchArgs, isUser(file) }
function startDap(o, adapter) {
  return new Promise((resolve, reject) => {
    const proc = spawn(adapter.command, adapter.args || [], { cwd: o.cwd, env: o.env, detached: !o.isWin, shell: false });
    if (o.onProc) o.onProc(proc);
    let exitCode = null;
    let ended = false;
    const finish = (code) => { if (!ended) { ended = true; o.onExit(exitCode != null ? exitCode : code); } };
    proc.on('error', (e) => { o.onOut('err', `Could not start the debugger "${adapter.command}": ${e.message}\n`); if (!ended) reject(e); });
    proc.on('close', (code) => finish(code));
    proc.stderr.on('data', (d) => { if (adapter.showStderr) o.onOut('err', d.toString()); });

    const start = (readable, writable) => {
      const dap = dapClient(readable, writable);
      let threadId = null;
      let acceptOutput = false;
      let initialized = null;
      const gotInit = new Promise((r) => { initialized = r; });
      const root = norm(o.root);
      const mainFile = norm(o.file);
      const isUser = (p) => { if (!p) return false; const n = norm(p); return n === mainFile || n.startsWith(root + '/'); };
      const lastLines = {};

      const stopped = async (body) => {
        threadId = body.threadId != null ? body.threadId : threadId;
        const st = await dap.request('stackTrace', { threadId, startFrame: 0, levels: 20 });
        const frames = [];
        const variables = {};
        for (const f of st.stackFrames || []) {
          const p = f.source && f.source.path;
          if (!isUser(p) || frames.length >= 12) continue;
          const id = frames.length;
          frames.push({ id, name: f.name, file: path.resolve(p), line: f.line });
          const vars = [];
          try {
            const sc = (await dap.request('scopes', { frameId: f.id })).scopes || [];
            let use = sc.filter((x) => /local|arg/i.test(x.name));
            if (!use.length && sc.length) use = [sc[0]];
            for (const scope of use) {
              const vr = (await dap.request('variables', { variablesReference: scope.variablesReference })).variables || [];
              for (const v of vr) {
                if (vars.length >= 80) break;
                let value = v.value == null ? '' : v.value;
                if (!value && v.variablesReference > 0) {
                  // Arrays and structs come back empty with children; show the first few of them.
                  try {
                    const kids = (await dap.request('variables', { variablesReference: v.variablesReference })).variables || [];
                    const isArr = kids.length > 0 && /^\[?\d+\]?$/.test(kids[0].name);
                    const parts = kids.slice(0, 8).map((k) => (isArr ? k.value : `${k.name}: ${k.value}`));
                    if (kids.length > 8) parts.push('…');
                    value = isArr ? `[${parts.join(', ')}]` : `{${parts.join(', ')}}`;
                  } catch { /* leave it empty */ }
                }
                vars.push({ name: v.name, value: shortText(value), type: v.type || '' });
              }
            }
          } catch { /* no variables for this frame */ }
          variables[id] = vars;
        }
        if (!frames.length) { dap.request('next', { threadId }).catch(() => {}); return; } // stopped outside your code
        o.emit({ event: 'stopped', reason: body.reason === 'breakpoint' ? 'breakpoint' : 'step', frames, variables });
      };

      dap.on((event, body) => {
        if (event === 'initialized') initialized();
        else if (event === 'stopped') stopped(body).catch((e) => o.onOut('err', 'Debugger: ' + e.message + '\n'));
        else if (event === 'output') {
          if (acceptOutput && (body.category === 'stdout' || body.category === 'stderr') && body.output) o.onOut(body.category === 'stderr' ? 'err' : 'out', body.output);
        } else if (event === 'exited') exitCode = body.exitCode;
        else if (event === 'terminated') {
          dap.request('disconnect', { terminateDebuggee: true }).catch(() => {});
          setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 500);
        }
      });

      (async () => {
        await dap.request('initialize', { adapterID: 'bz-code', clientName: 'BZ Code', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' });
        const launched = dap.request(adapter.launchCommand || 'launch', adapter.launchArgs);
        launched.catch(() => {});
        await Promise.race([gotInit, new Promise((r) => setTimeout(r, 20000))]);
        for (const [file, lines] of Object.entries(o.breakpoints || {})) {
          lastLines[file] = lines;
          await dap.request('setBreakpoints', { source: { path: file }, breakpoints: lines.map((line) => ({ line })) });
        }
        // gdb answers this with a "notStopped" message even though the program is starting, so it is not an error.
        await dap.request('configurationDone').catch(() => {});
        acceptOutput = true;
        await launched;
      })().catch((e) => { o.onOut('err', 'The debugger could not start the program: ' + e.message + '\n'); try { proc.kill(); } catch { /* gone */ } });

      resolve({
        proc,
        cmd: (name) => {
          const m = { continue: 'continue', next: 'next', stepIn: 'stepIn', stepOut: 'stepOut' }[name];
          if (!m || threadId == null) return;
          o.emit({ event: 'running' });
          dap.request(m, { threadId }).catch(() => {});
        },
        setBreakpoints: (file, lines) => {
          lastLines[file] = lines;
          dap.request('setBreakpoints', { source: { path: file }, breakpoints: lines.map((line) => ({ line })) }).catch(() => {});
        },
        stop: () => {},
      });
    };

    if (adapter.tcp) {
      let seen = '';
      let connected = false;
      proc.stdout.on('data', (d) => {
        seen += d.toString();
        const m = /(127\.0\.0\.1|localhost|\[::1\]):(\d+)/.exec(seen);
        if (m && !connected) {
          connected = true;
          const sock = net.connect(Number(m[2]), '127.0.0.1', () => start(sock, sock));
          sock.on('error', (e) => { if (!ended) reject(e); });
        }
      });
    } else {
      start(proc.stdout, proc.stdin);
    }
  });
}

// ---------- Building (with debug information) ----------
const fillTpl = (tpl, v) => String(tpl).replace(/\$\{(file|dir|name|Name|out|exe|tmp)\}/g, (_, k) => v[k]);

function runBuild(o, cmd) {
  return new Promise((resolve) => {
    o.onOut('info', `> ${cmd}\n`);
    const proc = spawn(cmd, { cwd: o.cwd, shell: true, detached: !o.isWin, env: o.env });
    if (o.onProc) o.onProc(proc);
    proc.stdout.on('data', (d) => o.onOut('out', d.toString()));
    proc.stderr.on('data', (d) => o.onOut('err', d.toString()));
    proc.on('error', (e) => { o.onOut('err', `Failed to start: ${e.message}\n`); resolve(1); });
    proc.on('close', (code) => resolve(code));
  });
}

// o: { debug: "python" | "node" | { kind, build, program, classpath, main, args }, file, root, breakpoints: {file: [lines]},
//      cwd, env, isWin, python, node, adapter (Python helper), javaAdapter, tmpDir,
//      emit(event), onOut(kind, text), onExit(code), onProc(proc) }
async function startDebug(o) {
  const spec = typeof o.debug === 'string' ? { kind: o.debug } : (o.debug || {});
  const ext = o.isWin ? '.exe' : '';
  const base = path.basename(o.file, path.extname(o.file));
  const stem = 'bz_debug_' + Date.now();
  const vars = {
    file: o.file, dir: path.dirname(o.file), name: base, Name: base.charAt(0).toUpperCase() + base.slice(1),
    exe: ext, out: path.join(o.tmpDir || require('os').tmpdir(), stem + ext), tmp: path.join(o.tmpDir || require('os').tmpdir(), stem),
  };
  if (spec.build) {
    o.onOut('info', 'Building with debug information…\n');
    const code = await runBuild(o, fillTpl(spec.build, vars));
    if (code !== 0) throw new Error('The build did not finish, so there is nothing to debug. Fix the errors in the Output panel and try again.');
  }
  switch (spec.kind) {
    case 'python':
      return startSocketAdapter(o, (port) => `${o.python} -u ${q(o.adapter)} ${port} ${q(o.root)} ${q(o.file)}`);
    case 'node':
      return startNode(o);
    case 'jdi':
      return startSocketAdapter(o, (port) => `java ${q(o.javaAdapter)} ${port} ${q(o.root)} ${q(fillTpl(spec.classpath, vars))} ${fillTpl(spec.main, vars)}`);
    case 'gdb':
      return startDap(o, {
        command: 'gdb',
        args: ['-q', ...(o.isWin ? ['-iex', 'set new-console on'] : []), '--interpreter=dap'],
        launchArgs: { program: fillTpl(spec.program, vars), cwd: o.cwd },
      });
    case 'delve':
      return startDap(o, {
        command: 'dlv', args: ['dap', '--listen=127.0.0.1:0'], tcp: true, showStderr: false,
        launchArgs: { mode: 'exec', program: fillTpl(spec.program, vars), cwd: o.cwd },
      });
    case 'netcoredbg':
      return startDap(o, {
        command: 'netcoredbg', args: ['--interpreter=vscode'],
        launchArgs: { program: 'dotnet', args: [fillTpl(spec.program, vars)], cwd: o.cwd, stopAtEntry: false },
      });
    default:
      throw new Error('Debugging is not available for this language yet.');
  }
}

module.exports = { startDebug, wsConnect, fmtRemote };
