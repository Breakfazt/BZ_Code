// Cloud AI accounts for the AI chat: Claude, ChatGPT, Gemini and any other provider that speaks the OpenAI style.
// You connect an account with its API key. The key is encrypted with Windows (safeStorage) before it is saved, and it is
// only ever sent to that provider. Nothing is sent anywhere until you send a chat message.
const path = require('path');
const fsp = require('fs/promises');

const PROVIDERS = {
  anthropic: { name: 'Claude', kind: 'anthropic', base: 'https://api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { name: 'ChatGPT', kind: 'openai', base: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Gemini', kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', keyUrl: 'https://aistudio.google.com/app/apikey' },
  other: { name: 'Other provider', kind: 'openai', base: null, keyUrl: null },
};

const SYSTEM = 'You are the coding assistant inside BZ Code, a small code editor. Answer clearly and briefly. Use plain language. When you show code, put it in a fenced code block.';

async function call(url, { method = 'GET', headers = {}, body } = {}) {
  let res;
  try {
    res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(180000) });
  } catch (e) {
    throw new Error(e && e.name === 'TimeoutError' ? 'The AI took too long to answer.' : 'Could not reach the provider. Check your internet connection.');
  }
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('The provider did not accept that key. Check that it is copied in full and still active.'), { code: 'key' });
  if (res.status === 429) throw new Error('The provider says you are sending too much, or the account has no credit left. Try again in a moment.');
  if (!res.ok) {
    if (json && json.error && /credit balance/i.test(String(json.error.message || ''))) throw new Error('Your Anthropic API account has no credit. An API key is billed separately from a Claude.ai plan, so a Pro or Max plan does not cover it. Add credits at console.anthropic.com under Plans & Billing.');
    const m = json && ((json.error && (json.error.message || json.error)) || json.message);
    throw new Error(`The provider returned an error${m ? ': ' + String(m).slice(0, 200) : ` (HTTP ${res.status})`}.`);
  }
  return json;
}

const cleanBase = (b) => String(b || '').trim().replace(/\/+$/, '');

async function listModels(p, key, base) {
  const P = PROVIDERS[p];
  if (P.kind === 'anthropic') {
    const j = await call(`${P.base}/v1/models?limit=100`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
    return (j.data || []).map((m) => m.id);
  }
  if (P.kind === 'gemini') {
    const j = await call(`${P.base}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } });
    return (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''));
  }
  const j = await call(`${base || P.base}/models`, { headers: { Authorization: 'Bearer ' + key } });
  let ids = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
  if (p === 'openai') ids = ids.filter((i) => /^(gpt|o\d|chatgpt)/.test(i) && !/embedding|whisper|tts|dall|moderation|image|audio|realtime|transcribe|search|instruct/.test(i));
  return ids.sort();
}

async function ask(p, key, base, model, messages, system) {
  const P = PROVIDERS[p];
  if (P.kind === 'anthropic') {
    const j = await call(`${P.base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: { model, max_tokens: 4096, system, messages } });
    return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  }
  if (P.kind === 'gemini') {
    const j = await call(`${P.base}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': key },
      body: { systemInstruction: { parts: [{ text: system }] }, contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) },
    });
    const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    return (parts || []).map((x) => x.text || '').join('').trim();
  }
  const j = await call(`${base || P.base}/chat/completions`, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: { model, messages: [{ role: 'system', content: system }, ...messages] } });
  return String(j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || '').trim();
}

// The same question, but the AI may ask to use tools (MCP). Each answer that asks for a tool is run, and the result is sent back,
// until the AI answers in words. At most 8 rounds.
const cleanSchema = (s) => { if (Array.isArray(s)) return s.map(cleanSchema); if (!s || typeof s !== 'object') return s; const o = {}; for (const k of Object.keys(s)) { if (k === '$schema' || k === 'additionalProperties') continue; o[k] = cleanSchema(s[k]); } return o; };
async function askWithTools(p, key, base, model, messages, system, tools, runTool) {
  const P = PROVIDERS[p]; const byName = new Map(tools.map((t) => [t.full, t]));
  for (let round = 0; round < 8; round++) {
    if (P.kind === 'anthropic') {
      const j = await call(`${P.base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: { model, max_tokens: 4096, system, messages, tools: tools.map((t) => ({ name: t.full, description: t.description, input_schema: t.schema })) } });
      const uses = (j.content || []).filter((c) => c.type === 'tool_use');
      if (!uses.length) return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
      messages = [...messages, { role: 'assistant', content: j.content }];
      const results = []; for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: await runTool(byName.get(u.name), u.input || {}) });
      messages.push({ role: 'user', content: results });
    } else if (P.kind === 'gemini') {
      const j = await call(`${P.base}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': key }, body: { systemInstruction: { parts: [{ text: system }] }, contents: messages, tools: [{ functionDeclarations: tools.map((t) => ({ name: t.full, description: t.description, parameters: cleanSchema(t.schema) })) }] } });
      const cand = j.candidates && j.candidates[0] && j.candidates[0].content; const parts = (cand && cand.parts) || [];
      const calls = parts.filter((x) => x.functionCall);
      if (!calls.length) return parts.map((x) => x.text || '').join('').trim();
      messages = [...messages, { role: 'model', parts }];
      const rs = []; for (const c of calls) rs.push({ functionResponse: { name: c.functionCall.name, response: { content: await runTool(byName.get(c.functionCall.name), c.functionCall.args || {}) } } });
      messages.push({ role: 'user', parts: rs });
    } else {
      const j = await call(`${base || P.base}/chat/completions`, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: { model, messages: [{ role: 'system', content: system }, ...messages], tools: tools.map((t) => ({ type: 'function', function: { name: t.full, description: t.description, parameters: t.schema } })) } });
      const m = j.choices && j.choices[0] && j.choices[0].message; if (!m) return '';
      if (!m.tool_calls || !m.tool_calls.length) return String(m.content || '').trim();
      messages = [...messages, m];
      for (const c of m.tool_calls) { let a = {}; try { a = JSON.parse(c.function.arguments || '{}'); } catch { /* empty */ } messages.push({ role: 'tool', tool_call_id: c.id, content: await runTool(byName.get(c.function.name), a) }); }
    }
  }
  return 'The AI used too many tools in a row, so it was stopped. Try asking in a simpler way.';
}

function createAiChat({ app, ipcMain, safeStorage, shell, mcp, deps = {} }) {
  const file = () => path.join(app.getPath('userData'), 'ai-accounts.json');
  const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } };
  const enc = deps.encrypt || ((t) => safeStorage.encryptString(t).toString('base64'));
  const dec = deps.decrypt || ((b) => safeStorage.decryptString(Buffer.from(b, 'base64')));
  const open = deps.openExternal || ((u) => shell.openExternal(u));
  const encOK = deps.canEncrypt || canEncrypt;

  async function read() { try { return JSON.parse(await fsp.readFile(file(), 'utf8')) || {}; } catch { return {}; } }
  async function write(a) { await fsp.mkdir(path.dirname(file()), { recursive: true }); await fsp.writeFile(file(), JSON.stringify(a, null, 2)); }
  const view = (a) => Object.keys(PROVIDERS).map((p) => ({
    id: p, name: PROVIDERS[p].name, connected: !!(a[p] && a[p].enc), last4: a[p] ? a[p].last4 : '', model: a[p] ? a[p].model : '', base: a[p] && a[p].base || '',
    models: a[p] && a[p].models || [], needsBase: p === 'other', hasKeyPage: !!PROVIDERS[p].keyUrl,
  }));

  ipcMain.handle('aichat:accounts', async () => ({ accounts: view(await read()), canStore: encOK() }));

  ipcMain.handle('aichat:saveKey', async (_e, o) => {
    try {
      const p = o && o.provider, key = String((o && o.key) || '').trim();
      if (!PROVIDERS[p]) return { ok: false, error: 'Unknown provider.' };
      if (!key) return { ok: false, error: 'Paste your key first.' };
      if (!encOK()) return { ok: false, error: 'This computer cannot store keys safely, so the key was not saved.' };
      let base = '';
      if (p === 'other') {
        base = cleanBase(o.base);
        if (!/^https?:\/\//.test(base)) return { ok: false, error: 'Enter the address of the provider, starting with https://' };
      }
      const models = await listModels(p, key, base);   // doubles as the test that the key works
      if (!models.length) return { ok: false, error: 'The key works, but the provider listed no chat models for it.' };
      const a = await read();
      const keep = a[p] && a[p].model && models.includes(a[p].model) ? a[p].model : models[0];
      a[p] = { enc: enc(key), last4: key.slice(-4), model: keep, models, base };
      await write(a);
      return { ok: true, accounts: view(a) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('aichat:removeKey', async (_e, p) => { const a = await read(); delete a[p]; await write(a); return { accounts: view(a) }; });
  ipcMain.handle('aichat:setModel', async (_e, p, m) => { const a = await read(); if (a[p] && (a[p].models || []).includes(m)) { a[p].model = m; await write(a); } return { accounts: view(a) }; });
  ipcMain.handle('aichat:openKeyPage', (_e, p) => { const u = PROVIDERS[p] && PROVIDERS[p].keyUrl; if (u) open(u); });

  // messages: [{ role: 'user'|'assistant', content }]
  ipcMain.handle('aichat:send', async (_e, o) => {
    try {
      const p = o && o.provider;
      const a = await read();
      if (!PROVIDERS[p] || !a[p] || !a[p].enc) return { ok: false, error: 'That account is not connected. Add its key in the Accounts tab.' };
      const msgs = (o.messages || []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-24);
      if (!msgs.length) return { ok: false, error: 'Nothing to send.' };
      const system = SYSTEM + (o.context ? `\n\nThe person has this file open (${String(o.context.name || '').slice(0, 120)}):\n\`\`\`\n${String(o.context.text || '').slice(0, 20000)}\n\`\`\`` : '');
      const key = dec(a[p].enc), model = o.model || a[p].model;
      const tools = mcp && o.useTools ? await mcp.aiTools() : [];
      if (!tools.length) { const text = await ask(p, key, a[p].base, model, msgs, system); return { ok: true, text: text || 'The AI gave an empty answer.' }; }
      const used = [];
      const runTool = async (t, args) => {
        if (!t) return 'Error: unknown tool.';
        try { const r = await mcp.aiCall(t, args, mcp.approve); used.push(t.name); return String(r); } catch (e) { return 'Error: ' + e.message; }
      };
      const kind = PROVIDERS[p].kind;
      const start = kind === 'gemini' ? msgs.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) : msgs;
      const text = await askWithTools(p, key, a[p].base, model, start, system + '\n\nYou can use tools when they help. Say plainly what you did.', tools, runTool);
      return { ok: true, text: text || 'The AI gave an empty answer.', used };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  return { PROVIDERS, hasAccount: async () => { const a = await read(); return Object.keys(PROVIDERS).some((p) => a[p] && a[p].enc); } };
}

module.exports = { askWithTools, createAiChat, PROVIDERS, listModels, ask, SYSTEM };
