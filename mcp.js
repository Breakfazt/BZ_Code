// Servers: web servers you start from BZ Code, and MCP servers (tools an AI can use).
// MCP = Model Context Protocol. A server lists "tools" (read_file, list_repos...) and the AI asks to use them.
// Four are built in and need no download. Any other MCP server can be added from a command (it talks over stdio).
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const { spawn } = require('child_process');

const MAX_LOG = 400;
const isInside = (root, p) => { const r = path.resolve(root), t = path.resolve(p); return t === r || t.startsWith(r + path.sep); };
const clip = (t, n) => { t = String(t); return t.length > n ? t.slice(0, n) + `\n… (cut, ${t.length - n} more characters)` : t; };

// ---------- the four built-in MCP servers ----------
function builtins({ getRoot, github, notesFile, fetchImpl = fetch }) {
  const files = {
    id: 'files', name: 'Files (project folder)', desc: 'Lets an AI read and edit files in the folder you open',
    access: () => (getRoot() ? `Can access: ${getRoot()} (this project only)` : 'Open a folder first. It can only see the folder you open.'),
    tools: [
      { name: 'list_dir', description: 'List the files and folders inside a folder of the project. Use "." for the project folder.', schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'read_file', description: 'Read a text file from the project.', schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'write_file', description: 'Create or replace a text file in the project.', changes: true, schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
    ],
    async call(name, a) {
      const root = getRoot(); if (!root) throw new Error('No folder is open in BZ Code.');
      const target = path.resolve(root, String(a.path || '.'));
      if (!isInside(root, target)) throw new Error('That path is outside the project folder.');
      if (name === 'list_dir') { const e = await fsp.readdir(target, { withFileTypes: true }); return e.slice(0, 300).map((x) => (x.isDirectory() ? x.name + '/' : x.name)).join('\n') || '(empty)'; }
      if (name === 'read_file') { const st = await fsp.stat(target); if (st.size > 400000) throw new Error('That file is too large to read.'); return clip(await fsp.readFile(target, 'utf8'), 30000); }
      if (name === 'write_file') { await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, String(a.content == null ? '' : a.content)); return `Wrote ${path.relative(root, target)}`; }
      throw new Error('Unknown tool');
    },
  };
  const gh = {
    id: 'github', name: 'GitHub tools', desc: 'Lets an AI look at your repos, issues and pull requests', access: () => 'Uses your GitHub sign-in (read only)',
    tools: [
      { name: 'list_repos', description: 'List your most recently updated GitHub repositories.', schema: { type: 'object', properties: {} } },
      { name: 'read_issue', description: 'Read one issue.', schema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, number: { type: 'integer' } }, required: ['owner', 'repo', 'number'] } },
      { name: 'read_pull_request', description: 'Read one pull request.', schema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, number: { type: 'integer' } }, required: ['owner', 'repo', 'number'] } },
    ],
    async call(name, a) {
      const g = github(); if (!g) throw new Error('GitHub is not available.');
      const seg = (v) => { if (!/^[A-Za-z0-9._-]{1,100}$/.test(String(v))) throw new Error('Bad name.'); return v; };
      if (name === 'list_repos') { const r = await g.apiGet('/user/repos?per_page=30&sort=updated'); return r.map((x) => `${x.full_name}${x.private ? ' (private)' : ''}${x.description ? ' - ' + x.description : ''}`).join('\n') || '(none)'; }
      const n = Number(a.number); if (!Number.isInteger(n) || n < 1) throw new Error('Bad number.');
      const kind = name === 'read_issue' ? 'issues' : 'pulls';
      const r = await g.apiGet(`/repos/${seg(a.owner)}/${seg(a.repo)}/${kind}/${n}`);
      return clip(`#${r.number} ${r.title} [${r.state}] by ${r.user && r.user.login}\n\n${r.body || '(no description)'}`, 12000);
    },
  };
  const web = {
    id: 'fetch', name: 'Web fetch', desc: 'Lets an AI read web pages', access: () => 'Can read public web pages (no sign-in, nothing is changed)',
    tools: [{ name: 'fetch_page', description: 'Download a web page and return its text.', schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } }],
    async call(name, a) {
      let u; try { u = new URL(String(a.url)); } catch { throw new Error('That is not a web address.'); }
      if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https addresses work.');
      if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/i.test(u.hostname)) throw new Error('Pages on this computer or your network are not allowed.');
      const r = await fetchImpl(u.href, { headers: { 'User-Agent': 'BZ-Code' }, signal: AbortSignal.timeout(15000) });
      const t = await r.text();
      return clip(t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 20000) || '(no text)';
    },
  };
  const notes = {
    id: 'memory', name: 'Memory notes', desc: 'Lets an AI keep notes between chats', access: () => 'Keeps notes in a small file on this computer',
    tools: [
      { name: 'list_notes', description: 'List the saved note titles.', schema: { type: 'object', properties: {} } },
      { name: 'read_note', description: 'Read a saved note.', schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } },
      { name: 'save_note', description: 'Save or replace a note.', changes: true, schema: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['title', 'text'] } },
    ],
    async call(name, a) {
      let n = {}; try { n = JSON.parse(await fsp.readFile(notesFile(), 'utf8')); } catch { /* none yet */ }
      if (name === 'list_notes') return Object.keys(n).join('\n') || '(no notes yet)';
      const t = String(a.title || '').slice(0, 80);
      if (name === 'read_note') { if (!(t in n)) throw new Error('No note with that title.'); return n[t]; }
      if (name === 'save_note') { if (!t) throw new Error('A note needs a title.'); if (Object.keys(n).length >= 200 && !(t in n)) throw new Error('Too many notes.'); n[t] = String(a.text || '').slice(0, 20000); await fsp.mkdir(path.dirname(notesFile()), { recursive: true }); await fsp.writeFile(notesFile(), JSON.stringify(n, null, 2)); return `Saved "${t}"`; }
      throw new Error('Unknown tool');
    },
  };
  return [files, gh, web, notes];
}

// ---------- a client for any other MCP server (JSON lines over stdio) ----------
function stdioClient(command, args, cwd, onLog) {
  const proc = spawn(command, args, { cwd, shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let nextId = 1, buf = '', dead = false; const waiting = new Map();
  const fail = (m) => { dead = true; for (const [, w] of waiting) w.rej(new Error(m)); waiting.clear(); };
  proc.on('error', (e) => { onLog('could not start: ' + e.message); fail('The server did not start.'); });
  proc.on('exit', (c) => { onLog('stopped (code ' + c + ')'); fail('The server stopped.'); });
  proc.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) onLog(l.slice(0, 300)); });
  proc.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { onLog(line.slice(0, 300)); continue; }
      if (m.id != null && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.rej(new Error(m.error.message || 'The server returned an error.')) : w.res(m.result); }
    }
  });
  const send = (o) => { try { proc.stdin.write(JSON.stringify(o) + '\n'); } catch { /* gone */ } };
  const request = (method, params, ms = 30000) => new Promise((res, rej) => {
    if (dead) return rej(new Error('The server is not running.'));
    const id = nextId++; waiting.set(id, { res, rej });
    send({ jsonrpc: '2.0', id, method, params });
    setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); rej(new Error('The server took too long to answer.')); } }, ms);
  });
  return {
    async init() { await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'BZ Code', version: '2' } }, 60000); send({ jsonrpc: '2.0', method: 'notifications/initialized' }); const r = await request('tools/list', {}); return (r.tools || []).map((t) => ({ name: t.name, description: t.description || '', schema: t.inputSchema || { type: 'object', properties: {} } })); },
    async call(name, args) { const r = await request('tools/call', { name, arguments: args || {} }, 120000); const t = (r.content || []).map((c) => c.text || '').join('\n'); if (r.isError) throw new Error(t || 'The tool failed.'); return clip(t || '(no output)', 30000); },
    stop() { try { proc.kill(); } catch { /* gone */ } },
  };
}

function createMcp({ app, ipcMain, send, getRoot, github, deps = {} }) {
  const dir = () => app.getPath('userData');
  const cfgFile = () => path.join(dir(), 'servers.json');
  let cfg = null;   // { web: [], mcp: [], ai: {id: bool}, ask: {id: bool} }
  const load = async () => { if (cfg) return cfg; try { cfg = JSON.parse(await fsp.readFile(cfgFile(), 'utf8')); } catch { cfg = {}; } cfg.web = cfg.web || []; cfg.mcp = cfg.mcp || []; cfg.ai = cfg.ai || {}; cfg.ask = cfg.ask || {}; cfg.installed = cfg.installed || []; return cfg; };
  const save = async () => { await fsp.mkdir(dir(), { recursive: true }); await fsp.writeFile(cfgFile(), JSON.stringify(cfg, null, 2)); };
  const B = builtins({ getRoot, github, notesFile: () => path.join(dir(), 'mcp-notes.json'), fetchImpl: deps.fetch });
  const logs = new Map(); const log = (id, line) => { const a = logs.get(id) || []; a.push(`${new Date().toLocaleTimeString()}  ${line}`); if (a.length > MAX_LOG) a.shift(); logs.set(id, a); send('srv:log', { id, line: a[a.length - 1] }); };
  const running = new Map();   // id -> { kind, proc?, client?, tools, port? }

  // ----- web servers -----
  function startStatic(s) {
    return new Promise((resolve, reject) => {
      const root = s.dir;
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.ico': 'image/x-icon' };
      const srv = http.createServer(async (req, res) => {
        try {
          let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
          const f = path.join(root, p); if (!isInside(root, f)) { res.writeHead(403); return res.end('No'); }
          const data = await fsp.readFile(f); res.writeHead(200, { 'Content-Type': types[path.extname(f).toLowerCase()] || 'application/octet-stream' }); res.end(data); log(s.id, `200 ${p}`);
        } catch { res.writeHead(404); res.end('Not found'); log(s.id, `404 ${req.url}`); }
      });
      srv.on('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${s.port} is already in use. Pick another port.`) : e));
      srv.listen(s.port, '127.0.0.1', () => resolve(srv));
    });
  }
  async function webStart(id) {
    await load(); const s = cfg.web.find((x) => x.id === id); if (!s) return { ok: false, error: 'Unknown server.' };
    if (running.has(id)) return { ok: true };
    try {
      if (s.kind === 'static') {
        if (!s.dir || !fs.existsSync(s.dir)) return { ok: false, error: 'That folder does not exist any more.' };
        const server = await startStatic(s); running.set(id, { kind: 'web', server }); log(id, `serving ${s.dir} at http://127.0.0.1:${s.port}`);
      } else {
        const cwd = s.dir && fs.existsSync(s.dir) ? s.dir : undefined;
        const proc = spawn(s.cmd, { cwd, shell: true, windowsHide: true });
        running.set(id, { kind: 'web', proc }); log(id, `started: ${s.cmd}`);
        const out = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) log(id, l.slice(0, 400)); };
        proc.stdout.on('data', out); proc.stderr.on('data', out);
        proc.on('exit', (c) => { if (running.get(id) && running.get(id).proc === proc) running.delete(id); log(id, `stopped (code ${c})`); send('srv:changed', {}); });
        proc.on('error', (e) => { log(id, 'could not start: ' + e.message); running.delete(id); send('srv:changed', {}); });
      }
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  function killOne(id) {
    const r = running.get(id); if (!r) return; running.delete(id);
    try { if (r.server) r.server.close(); if (r.proc) { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(r.proc.pid), '/T', '/F'], { windowsHide: true }); else r.proc.kill(); } if (r.client) r.client.stop(); } catch { /* gone */ }
    log(id, 'stopped');
  }

  // ----- MCP -----
  const allMcp = async () => { await load(); return [...B.map((b) => ({ id: b.id, builtin: true })), ...cfg.mcp.map((m) => ({ id: m.id, builtin: false }))]; };
  let gate = null;   // returns true when a cloud AI account is connected (tools only work with those)
  const LOCKED = 'MCP is locked until you connect a cloud AI account (Claude, ChatGPT, Gemini or another provider). Tools only work with those, not with the local AI. Open the AI page, then Accounts.';
  async function mcpStart(id) {
    await load();
    if (gate && !(await gate())) return { ok: false, error: LOCKED };
    const b = B.find((x) => x.id === id);
    if (b) { running.set(id, { kind: 'mcp', tools: b.tools }); log(id, `started (built in). tools: ${b.tools.map((t) => t.name).join(', ')}`); return { ok: true }; }
    const m = cfg.mcp.find((x) => x.id === id); if (!m) return { ok: false, error: 'Unknown server.' };
    try {
      const client = stdioClient(m.command, m.args || [], getRoot() || undefined, (l) => log(id, l));
      log(id, `starting: ${m.command} ${(m.args || []).join(' ')}`);
      const tools = await client.init();
      running.set(id, { kind: 'mcp', client, tools }); log(id, `started on stdio. tools: ${tools.map((t) => t.name).join(', ') || '(none)'}`);
      return { ok: true };
    } catch (e) { log(id, 'failed: ' + e.message); return { ok: false, error: e.message }; }
  }
  async function view() {
    await load();
    const mk = (id, name, desc, builtin, extra) => ({ id, name, desc, builtin, running: running.has(id), tools: (running.has(id) ? running.get(id).tools : (builtin ? B.find((x) => x.id === id).tools : [])).map((t) => ({ name: t.name, changes: !!t.changes })), ai: !!cfg.ai[id], ask: cfg.ask[id] !== false, ...extra });
    return {
      web: cfg.web.map((s) => ({ ...s, running: running.has(s.id) })),
      mcp: [
        ...B.filter((b) => b.id === 'files' || b.id === 'github' || cfg.installed.includes(b.id)).map((b) => mk(b.id, b.name, b.desc, true, { access: b.access(), installed: true })),
        ...cfg.mcp.map((m) => mk(m.id, m.name, m.desc || 'Added by you', false, { access: `Runs: ${m.command} ${(m.args || []).join(' ')}`, installed: true })),
      ],
      available: B.filter((b) => !(b.id === 'files' || b.id === 'github') && !cfg.installed.includes(b.id)).map((b) => ({ id: b.id, name: b.name, desc: b.desc })),
      root: getRoot() || '',
      locked: gate ? !(await gate()) : false,
    };
  }

  ipcMain.handle('srv:list', view);
  ipcMain.handle('srv:webAdd', async (_e, o) => {
    await load(); const name = String(o && o.name || '').trim().slice(0, 40); if (!name) return { ok: false, error: 'Give it a name.' };
    const kind = o.kind === 'command' ? 'command' : 'static';
    const s = { id: 'w' + Date.now().toString(36), name, kind, dir: String(o.dir || getRoot() || ''), cmd: String(o.cmd || '').slice(0, 300), port: Math.max(1024, Math.min(65535, parseInt(o.port, 10) || 5500)) };
    if (kind === 'command' && !s.cmd) return { ok: false, error: 'Type the command to run, for example: npm run dev' };
    if (kind === 'static' && !s.dir) return { ok: false, error: 'Open a folder first, or choose one.' };
    cfg.web.push(s); await save(); return { ok: true };
  });
  ipcMain.handle('srv:webUpdate', async (_e, id, o) => {
    await load(); const s = cfg.web.find((x) => x.id === id); if (!s) return { ok: false, error: 'Unknown server.' };
    if (running.has(id)) return { ok: false, error: 'Stop the server first, then edit it.' };
    const name = String(o && o.name || '').trim().slice(0, 40); if (!name) return { ok: false, error: 'Give it a name.' };
    const kind = o.kind === 'command' ? 'command' : 'static';
    const n = { name, kind, dir: String(o.dir || getRoot() || ''), cmd: String(o.cmd || '').slice(0, 300), port: Math.max(1024, Math.min(65535, parseInt(o.port, 10) || 5500)) };
    if (kind === 'command' && !n.cmd) return { ok: false, error: 'Type the command to run, for example: npm run dev' };
    if (kind === 'static' && !n.dir) return { ok: false, error: 'Open a folder first, or choose one.' };
    Object.assign(s, n); await save(); return { ok: true };
  });
  ipcMain.handle('srv:mcpUpdate', async (_e, id, o) => {
    await load(); const m = cfg.mcp.find((x) => x.id === id); if (!m) return { ok: false, error: 'Unknown server.' };
    if (running.has(id)) return { ok: false, error: 'Stop the server first, then edit it.' };
    const name = String(o && o.name || '').trim().slice(0, 40); const line = String(o && o.command || '').trim();
    if (!name || !line) return { ok: false, error: 'Give it a name and the command that starts it.' };
    const parts = line.match(/"[^"]*"|\S+/g).map((x) => x.replace(/^"|"$/g, ''));
    m.name = name; m.command = parts[0]; m.args = parts.slice(1); await save(); return { ok: true };
  });
  // profiles remember which servers were running and which tools the AI may use
  ipcMain.handle('srv:snapshot', async () => { await load(); return { running: [...running.keys()], ai: { ...cfg.ai }, ask: { ...cfg.ask } }; });
  ipcMain.handle('srv:apply', async (_e, snap) => {
    await load(); const s = snap && typeof snap === 'object' ? snap : {};
    const known = new Set([...cfg.web.map((x) => x.id), ...cfg.mcp.map((x) => x.id), ...B.map((x) => x.id)]);
    const want = (Array.isArray(s.running) ? s.running : []).filter((id) => known.has(id));
    for (const id of [...running.keys()]) if (!want.includes(id)) killOne(id);
    cfg.ai = {}; cfg.ask = {};
    for (const k of Object.keys(s.ai || {})) if (known.has(k)) cfg.ai[k] = !!s.ai[k];
    for (const k of Object.keys(s.ask || {})) if (known.has(k)) cfg.ask[k] = !!s.ask[k];
    await save(); const failed = [];
    for (const id of want) if (!running.has(id)) { const r = cfg.web.some((x) => x.id === id) ? await webStart(id) : await mcpStart(id); if (r && r.ok === false) failed.push(r.error); }
    send('srv:changed', {}); return { ok: true, failed };
  });
  ipcMain.handle('srv:webRemove', async (_e, id) => { await load(); killOne(id); cfg.web = cfg.web.filter((x) => x.id !== id); await save(); return { ok: true }; });
  ipcMain.handle('srv:start', async (_e, id) => { await load(); const r = cfg.web.some((x) => x.id === id) ? await webStart(id) : await mcpStart(id); send('srv:changed', {}); return r; });
  ipcMain.handle('srv:stop', async (_e, id) => { killOne(id); send('srv:changed', {}); return { ok: true }; });
  ipcMain.handle('srv:log', (_e, id) => logs.get(id) || []);
  ipcMain.handle('srv:install', async (_e, id) => { await load(); if (gate && !(await gate())) return { ok: false, error: LOCKED }; if (B.some((b) => b.id === id) && !cfg.installed.includes(id)) { cfg.installed.push(id); await save(); } return { ok: true }; });
  ipcMain.handle('srv:mcpAdd', async (_e, o) => {
    await load(); const name = String(o && o.name || '').trim().slice(0, 40); const line = String(o && o.command || '').trim();
    if (!name || !line) return { ok: false, error: 'Give it a name and the command that starts it.' };
    const parts = line.match(/"[^"]*"|\S+/g).map((x) => x.replace(/^"|"$/g, ''));
    cfg.mcp.push({ id: 'm' + Date.now().toString(36), name, command: parts[0], args: parts.slice(1) }); await save(); return { ok: true };
  });
  ipcMain.handle('srv:mcpRemove', async (_e, id) => { await load(); killOne(id); cfg.mcp = cfg.mcp.filter((x) => x.id !== id); cfg.installed = cfg.installed.filter((x) => x !== id); delete cfg.ai[id]; await save(); return { ok: true }; });
  ipcMain.handle('srv:setAi', async (_e, id, v) => { await load(); cfg.ai[id] = !!v; await save(); return { ok: true }; });
  ipcMain.handle('srv:setAsk', async (_e, id, v) => { await load(); cfg.ask[id] = !!v; await save(); return { ok: true }; });

  // ----- what the AI chat may use -----
  const safeName = (id, t) => `${id}__${t}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  async function aiTools() {
    await load(); const out = [];
    for (const [id, r] of running) {
      if (r.kind !== 'mcp' || !cfg.ai[id]) continue;
      const b = B.find((x) => x.id === id), m = cfg.mcp.find((x) => x.id === id);
      for (const t of r.tools) out.push({ full: safeName(id, t.name), server: id, serverName: (b || m).name, name: t.name, description: t.description || (b && b.tools.find((x) => x.name === t.name).description) || '', schema: t.schema || (b && b.tools.find((x) => x.name === t.name).schema) || { type: 'object', properties: {} }, changes: !!t.changes });
    }
    return out;
  }
  async function aiCall(tool, args, approve) {
    await load(); const r = running.get(tool.server); if (!r) throw new Error('That server is not running.');
    if (tool.changes && cfg.ask[tool.server] !== false && approve) { if (!(await approve(tool, args))) { log(tool.server, `AI chat asked to ${tool.name}, you said no`); return 'The person did not allow that change.'; } }
    log(tool.server, `AI chat used ${tool.name} ${String(args && (args.path || args.url || args.title || args.owner || '')).slice(0, 80)}`.trim());
    const b = B.find((x) => x.id === tool.server);
    return b ? b.call(tool.name, args || {}) : r.client.call(tool.name, args || {});
  }
  const stopAll = () => { for (const id of [...running.keys()]) killOne(id); };
  return { aiTools, aiCall, stopAll, mcpStart, load, view, setGate: (f) => { gate = f; } };
}

module.exports = { createMcp, builtins, stdioClient, isInside };
