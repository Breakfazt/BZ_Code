// The optional AI assistant (code completion and recommendations only). It is downloaded from its own GitHub project
// (so it can be updated separately), runs only on this computer, and is tested for speed before it is switched on.
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const net = require('net');
const { spawn } = require('child_process');
const plan = require('./aiplan');
const { isNewer } = require('./updater');

const AI_REPO = 'Breakfazt/BZ_AI';

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'BZ-Code', Accept: 'application/vnd.github+json' } });
  if (r.status === 404) throw new Error('The AI package is not published yet.');
  if (!r.ok) throw new Error(`GitHub answered with HTTP ${r.status}.`);
  return r.json();
}

// manifest.json is attached to the newest release of the AI project:
// { version, engine: { url, sha256, size, exe }, models: { lite|standard|better: { url, sha256, size, file } } }
async function fetchManifest() {
  const rel = await getJson(`https://api.github.com/repos/${AI_REPO}/releases/latest`);
  const a = (rel.assets || []).find((x) => x.name === 'manifest.json');
  if (!a) throw new Error('The AI package has no manifest.json.');
  return getJson(a.browser_download_url);
}

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});

const SAMPLE_PREFIX = 'def average(numbers):\n    """Return the average of a list of numbers."""\n    if not numbers:\n        return 0\n    total = 0\n    for n in numbers:\n        total += n\n    return ';
const SAMPLE_SUFFIX = '\n\n\ndef main():\n    print(average([1, 2, 3, 4]))\n';

function createAI({ app, ipcMain, send, download, extractZip, deps = {} }) {
  const dir = () => path.join(app.getPath('userData'), 'ai');
  const stateFile = () => path.join(dir(), 'state.json');
  const getManifest = deps.fetchManifest || fetchManifest;
  const startServer = deps.startServer || realStartServer;
  const totalGB = () => (deps.totalMem ? deps.totalMem() : os.totalmem()) / 1073741824;
  const freeDiskGB = async () => {
    if (deps.freeDisk) return deps.freeDisk();
    try { const s = await fsp.statfs(app.getPath('userData')); return (s.bavail * s.bsize) / 1073741824; } catch { return null; }
  };

  let busy = false;
  let cancelled = false;
  let waiting = null;   // resolver of the question the user is looking at
  let server = null;    // { proc, port, tier }
  let starting = null;  // promise while the AI is being started for suggestions
  let idleTimer = null;

  const emit = (p) => send('ai:progress', p);
  const check = () => { if (cancelled) throw Object.assign(new Error('Stopped.'), { cancelled: true }); };

  const readyState = (tier, man, ms, verdict) => ({ tier, version: man.version, ms, verdict, ready: true, exe: man.engine.exe, file: man.models[tier].file });
  async function readState() { try { return JSON.parse(await fsp.readFile(stateFile(), 'utf8')); } catch { return null; } }
  async function writeState(s) { await fsp.mkdir(dir(), { recursive: true }); await fsp.writeFile(stateFile(), JSON.stringify(s, null, 2)); }

  function ask(text, buttons) {
    return new Promise((resolve) => {
      waiting = resolve;
      emit({ stage: 'ask', text, buttons });
    });
  }

  // ---- the program that runs the model ----
  async function realStartServer(exe, model) {
    const port = await freePort();
    const threads = Math.max(2, Math.min(8, os.cpus().length - 1));
    const proc = spawn(exe, ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', '4096', '-t', String(threads), '-ngl', '0'], { windowsHide: true });
    proc.on('error', () => {});
    proc.on('exit', () => { if (server && server.proc === proc) server = null; });
    proc.stderr.on('data', () => {});
    proc.stdout.on('data', () => {});
    return { proc, port };
  }

  async function stopServer() {
    clearTimeout(idleTimer);
    const s = server; server = null;
    if (!s) return;
    try { s.proc.kill(); } catch { /* gone */ }
    await new Promise((r) => setTimeout(r, 300));
  }

  async function waitReady(port, ms = 90000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      check();
      try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return; } catch { /* still starting */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('The AI did not start in time.');
  }

  async function oneSuggestion(port) {
    const t = Date.now();
    const r = await fetch(`http://127.0.0.1:${port}/infill`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input_prefix: SAMPLE_PREFIX, input_suffix: SAMPLE_SUFFIX, n_predict: 24, temperature: 0, cache_prompt: false }),
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!r || !r.ok) return 15000;
    await r.json().catch(() => null);
    return Date.now() - t;
  }

  // Starts the model and times a few suggestions. Returns the middle time in milliseconds.
  async function measure(tier, man) {
    const exe = path.join(dir(), 'engine', man.engine.exe);
    const model = path.join(dir(), 'models', man.models[tier].file);
    emit({ stage: 'start', text: `Starting the ${plan.TIERS[tier].name} AI…`, busy: true });
    await stopServer();
    server = { ...(await startServer(exe, model)), tier };
    await waitReady(server.port);
    check();
    emit({ stage: 'test', text: `Testing how fast your computer runs the ${plan.TIERS[tier].name} AI. This takes a few seconds.`, busy: true });
    await oneSuggestion(server.port);       // warm-up, not counted
    const times = [];
    for (let i = 0; i < 3; i++) { check(); times.push(await oneSuggestion(server.port)); }
    await stopServer();
    times.sort((a, b) => a - b);
    return times[1];
  }

  async function getEngine(man) {
    const exe = path.join(dir(), 'engine', man.engine.exe);
    if (fs.existsSync(exe)) return;
    const zip = path.join(dir(), '_engine.zip');
    await fsp.mkdir(dir(), { recursive: true });
    await download(man.engine.url, zip, man.engine.sha256, (got, total) =>
      emit({ stage: 'download', text: `Downloading the AI engine… ${mb(got)} of ${mb(total || man.engine.size)}`, pct: pctOf(got, total || man.engine.size), busy: false }));
    check();
    emit({ stage: 'unpack', text: 'Unpacking the AI engine…', busy: true });
    await fsp.mkdir(path.join(dir(), 'engine'), { recursive: true });
    await extractZip(zip, path.join(dir(), 'engine'));
    await fsp.rm(zip, { force: true });
  }

  async function getModel(tier, man) {
    const m = man.models[tier];
    const file = path.join(dir(), 'models', m.file);
    if (fs.existsSync(file)) return;
    await fsp.mkdir(path.join(dir(), 'models'), { recursive: true });
    const part = file + '.part';
    const label = plan.TIERS[tier].name;
    await download(m.url, part, m.sha256, (got, total) =>
      emit({ stage: 'download', text: `Downloading the ${label} AI… ${mb(got)} of ${mb(total || m.size)}`, pct: pctOf(got, total || m.size), busy: false }));
    check();
    emit({ stage: 'verify', text: 'The download was checked and matches. Moving it into place…', busy: true });
    await fsp.rename(part, file);
  }

  const dropModel = (tier, man) => fsp.rm(path.join(dir(), 'models', man.models[tier].file), { force: true });

  const wordsFor = {
    great: 'It runs very smoothly on your computer.',
    ok: 'It runs well on your computer.',
    barely: 'It runs, but suggestions will feel a little slow on your computer.',
  };

  // ---- the whole install, in the order you asked for ----
  async function install() {
    const man = await getManifest();
    emit({ stage: 'check', text: 'Checking your computer (memory and free disk space)…', busy: true });
    const pre = plan.precheck({ platform: deps.platform || process.platform, arch: deps.arch || process.arch, totalGB: totalGB(), freeDiskGB: await freeDiskGB() });
    if (!pre.ok) return { ok: false, text: pre.reason };

    await getEngine(man);
    check();

    // 1. Standard first
    await getModel('standard', man);
    check();
    let ms = await measure('standard', man);
    let v = plan.judge('standard', ms);
    if (v === 'great' || v === 'ok') {
      await writeState(readyState('standard', man, ms, v));
      const text = `The Standard AI is ready. ${wordsFor[v]}`;
      const b = plan.betterWorthOffering(ms, totalGB());
      if (b.offer && man.models.better) return offerBetter(man, ms, text);
      return { ok: true, tier: 'standard', text };
    }

    // 2. Too slow for Standard, so Lite
    emit({ stage: 'switch', text: 'The Standard AI is too slow on this computer. Trying the smaller Lite AI instead…', busy: true });
    await dropModel('standard', man);
    await getModel('lite', man);
    check();
    ms = await measure('lite', man);
    v = plan.judge('lite', ms);
    if (v === 'no') {
      await dropModel('lite', man);
      await writeState({ tier: null, ready: false, verdict: 'no', ms });
      return { ok: false, text: 'Even the smallest AI is too slow on this computer, so the AI features stay off. Nothing was changed and the downloaded files were removed.' };
    }
    if (v === 'barely') {
      const a = await ask('The Lite AI can only just run on your computer. Suggestions will take a moment to appear. Do you want to use it anyway?', [{ id: 'use', label: 'Use it' }, { id: 'no', label: 'No thanks' }]);
      if (a !== 'use') {
        await dropModel('lite', man);
        await writeState({ tier: null, ready: false, verdict: 'declined', ms });
        return { ok: false, text: 'OK. The AI was not installed.' };
      }
    }
    await writeState(readyState('lite', man, ms, v));
    return { ok: true, tier: 'lite', text: `The Lite AI is ready. ${wordsFor[v]}` };
  }

  // 3. Standard is very quick: offer Better, then really test it before switching
  async function offerBetter(man, stdMs, text) {
    const size = man.models.better.size ? ` (about ${mb(man.models.better.size)} to download)` : '';
    const a = await ask(`${text} Your computer is quick enough that it may also handle the Better AI, which gives smarter suggestions${size}. Do you want to try it?`, [{ id: 'yes', label: 'Try Better' }, { id: 'no', label: 'Keep Standard' }]);
    if (a !== 'yes') return { ok: true, tier: 'standard', text: 'Staying on the Standard AI. You can try Better later from this menu.', canTryBetter: true };
    await getModel('better', man);
    check();
    const ms = await measure('better', man);
    const v = plan.judge('better', ms);
    if (v === 'great' || v === 'ok') {
      await writeState(readyState('better', man, ms, v));
      await dropModel('standard', man);
      return { ok: true, tier: 'better', text: v === 'great' ? 'The Better AI is ready and your computer handles it very smoothly.' : 'The Better AI is ready. Your computer handles it well, though a little slower than Standard.' };
    }
    if (v === 'barely') {
      const b = await ask('The Better AI runs on your computer, but only slowly, and suggestions will feel delayed. Standard is much faster. Which do you want to use?', [{ id: 'standard', label: 'Use Standard' }, { id: 'better', label: 'Use Better anyway' }]);
      if (b === 'better') {
        await writeState(readyState('better', man, ms, v));
        await dropModel('standard', man);
        return { ok: true, tier: 'better', text: 'The Better AI is ready, but it runs slowly on your computer. You can go back to Standard from this menu.', canGoStandard: true };
      }
    }
    await dropModel('better', man);
    return { ok: true, tier: 'standard', text: v === 'no' ? 'The Better AI is too slow on your computer, so you are staying on Standard, which works well.' : 'Staying on the Standard AI.', canTryBetter: false };
  }


  // ---- suggestions while typing ----
  // The AI is started the first time a suggestion is asked for, and stopped again after 5 quiet minutes to free memory.
  async function ensureServer() {
    if (busy) throw new Error('busy');
    if (server) return server;
    if (!starting) {
      starting = (async () => {
        const st = await readState();
        if (!st || !st.ready || !st.exe || !st.file) throw new Error('not installed');
        const s = await startServer(path.join(dir(), 'engine', st.exe), path.join(dir(), 'models', st.file));
        server = { ...s, tier: st.tier };
        try { await waitReady(server.port, 60000); } catch (e) { await stopServer(); throw e; }
        return server;
      })().finally(() => { starting = null; });
    }
    return starting;
  }

  async function complete({ prefix, suffix, mode }) {
    const s = await ensureServer();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { stopServer(); }, 5 * 60 * 1000);
    const rec = mode === 'rec';
    const r = await fetch(`http://127.0.0.1:${s.port}/infill`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input_prefix: String(prefix || '').slice(-3000), input_suffix: String(suffix || '').slice(0, 800), n_predict: rec ? 20 : 64, temperature: 0.1, cache_prompt: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error('The AI did not answer.');
    const j = await r.json();
    return String(j.content || '').split('\n').slice(0, rec ? 1 : 8).join('\n').trimEnd();
  }

  // Chat with the local AI (the same program that does suggestions). It starts on the first message and stops after 5 quiet minutes.
  async function chat({ messages, context }) {
    const s = await ensureServer();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { stopServer(); }, 5 * 60 * 1000);
    // The small local models are tuned to finish code, not to hold a chat, so the chat is written as a plain
    // question-and-answer page for them to continue. Without this they repeat the question and invent extra turns.
    let prompt = 'Below, a programmer asks questions and an expert coding assistant gives short, correct answers. Whenever the assistant writes code it puts it inside ``` fenced code blocks.\n\n';
    if (context) prompt += `The programmer has this file open (${String(context.name || '').slice(0, 120)}):\n\`\`\`\n${String(context.text || '').slice(0, 3000)}\n\`\`\`\n\n`;
    for (const m of (Array.isArray(messages) ? messages.slice(-8) : [])) prompt += (m.role === 'user' ? '### Question:\n' : '### Answer:\n') + String(m.content).slice(0, 2500) + '\n\n';
    prompt += '### Answer:\n';
    const r = await fetch(`http://127.0.0.1:${s.port}/completion`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, n_predict: 700, temperature: 0.2, repeat_penalty: 1.15, cache_prompt: true, stop: ['### Question', '### Answer', '\n###', '<|im_end|>', '<|im_start|>', '<|endoftext|>', '<|file_sep|>'] }),
      signal: AbortSignal.timeout(180000),
    });
    if (!r.ok) throw new Error('The local AI did not answer.');
    const j = await r.json();
    let t = String((j && j.content) || '').replace(/<\|[a-z_]+\|>[\s\S]*$/i, '').trim();
    if ((t.match(/```/g) || []).length % 2) t += '\n```';   // close a code block that was cut off
    return t || 'The local AI gave an empty answer.';
  }

  async function run(fn) {
    if (busy) return { ok: false, text: 'The AI assistant is already busy.' };
    busy = true; cancelled = false;
    try { const r = await fn(); emit({ stage: 'done', ...r }); return r; }
    catch (e) {
      await stopServer();
      const r = e.cancelled ? { ok: false, text: 'Stopped. Nothing was switched on.' } : { ok: false, text: `Something went wrong: ${e.message}` };
      emit({ stage: 'done', ...r });
      return r;
    } finally { busy = false; waiting = null; }
  }

  ipcMain.handle('ai:status', async () => {
    const st = await readState();
    const pre = plan.precheck({ platform: deps.platform || process.platform, arch: deps.arch || process.arch, totalGB: totalGB(), freeDiskGB: await freeDiskGB() });
    return {
      ready: !!(st && st.ready), tier: st && st.tier, verdict: st && st.verdict, ms: st && st.ms,
      name: st && st.tier ? plan.TIERS[st.tier].name : null,
      canInstall: pre.ok, reason: pre.ok ? '' : pre.reason, busy,
      canTryBetter: !!(st && st.ready && st.tier === 'standard' && plan.betterWorthOffering(st.ms, totalGB()).offer),
      canTryBetterAnyway: !!(st && st.ready && st.tier === 'standard' && totalGB() >= plan.MIN_RAM_BETTER_GB),
      betterReason: (() => {
        if (!st || !st.ready) return 'Install the local AI first. Your computer is checked for Better after that.';
        if (st.tier === 'better') return 'The Better AI is already installed.';
        if (st.tier === 'lite') return 'Your computer needed the smaller Lite AI, so it is not quick enough for the Better AI.';
        if (totalGB() < plan.MIN_RAM_BETTER_GB) return `Your computer has about ${totalGB().toFixed(0)} GB of memory. The Better AI needs more than that, so it is not offered.`;
        if (!plan.betterWorthOffering(st.ms, totalGB()).offer) return `Your memory is plenty (${totalGB().toFixed(0)} GB), but speed is what decides. The Standard AI took about ${st.ms} ms per suggestion here, and Better is about five times bigger, so it would probably feel slow. You can still try it: BZ Code downloads it, tests it for real and asks before switching.`;
        return '';
      })(),
    };
  });
  ipcMain.handle('ai:install', () => run(install));
  ipcMain.handle('ai:tryBetter', () => run(async () => {
    const st = await readState();
    if (!st || st.tier !== 'standard') return { ok: false, text: 'Install the AI first.' };
    const man = await getManifest();
    if (!man.models.better) return { ok: false, text: 'The Better AI is not available yet.' };
    return offerBetter(man, st.ms, 'Standard is already working.');
  }));
  ipcMain.handle('ai:chat', async (_e, o) => { try { return { ok: true, text: await chat(o || {}) }; } catch (e) { return { ok: false, error: e.message === 'not installed' ? 'The local AI is not installed.' : e.message === 'busy' ? 'The local AI is busy with an install. Try again in a moment.' : e.message }; } });
  ipcMain.handle('ai:complete', async (_e, o) => { try { return { text: await complete(o || {}) }; } catch (e) { return { text: '', error: e.message }; } });

  // ---- updating the AI separately from BZ Code ----
  ipcMain.handle('ai:checkUpdate', async () => {
    const st = await readState();
    if (!st || !st.ready) return { ok: false, text: 'Install the AI assistant first.' };
    try {
      const man = await getManifest();
      const newer = isNewer(man.version, st.version);
      return { ok: true, newer, current: st.version, latest: man.version, text: newer ? `A newer AI is available (${man.version}). You have ${st.version}.` : `You have the newest AI (${st.version}).` };
    } catch (e) { return { ok: false, text: `Could not check for AI updates: ${e.message}` }; }
  });
  // The old AI is kept aside until the new one passes its test, so a failed update never leaves you without it.
  ipcMain.handle('ai:update', () => run(async () => {
    await stopServer();
    const old = dir() + '-old';
    await fsp.rm(old, { recursive: true, force: true });
    await fsp.rename(dir(), old);
    let r;
    try { r = await install(); } catch (e) { await fsp.rm(dir(), { recursive: true, force: true }); await fsp.rename(old, dir()); throw e; }
    if (!r.ok) { await fsp.rm(dir(), { recursive: true, force: true }); await fsp.rename(old, dir()); return { ok: false, text: `${r.text} Your previous AI was kept.` }; }
    await fsp.rm(old, { recursive: true, force: true });
    return { ...r, text: `The AI was updated. ${r.text}` };
  }));
  ipcMain.on('ai:answer', (_e, id) => { if (waiting) { const w = waiting; waiting = null; w(id); } });
  ipcMain.on('ai:cancel', () => { cancelled = true; if (waiting) { const w = waiting; waiting = null; w('no'); } });
  ipcMain.handle('ai:uninstall', async () => {
    if (busy) return { ok: false, text: 'Wait for the current step to finish first.' };
    await stopServer();
    await fsp.rm(dir(), { recursive: true, force: true });
    return { ok: true, text: 'The AI assistant was removed and its files were deleted.' };
  });

  return { stopServer, complete, chat };
}

const mb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round((n || 0) / 1e6) + ' MB');
const pctOf = (got, total) => (total ? Math.min(100, Math.round((got / total) * 100)) : 0);

module.exports = { createAI, fetchManifest };
