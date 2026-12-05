// GitHub sign-in (device flow) and "publish this folder" using GitHub's web API.
// No Git install is needed: files are uploaded as blobs, then one commit is made on top of the default branch.
// This file does not depend on Electron, so it can be tested on its own (see createGithub's options).
const fs = require('fs/promises');
const path = require('path');

const SKIP_DIRS = new Set([
  'node_modules', '.git', '__pycache__', '.venv', 'venv', 'env', 'dist', 'build', 'out', 'target',
  '.idea', '.vscode', '.next', 'coverage',
]);
const SECRET_NAME = [
  /^\.env($|\.)/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /^(credentials|secrets?)\.(json|ya?ml|txt)$/i,
];
const MAX_FILES = 1000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createGithub(opts) {
  const o = {
    dataDir: null,                       // folder where github.json is kept
    encrypt: null,                       // (text) => base64 string, or null when the OS can't encrypt
    decrypt: null,                       // (base64) => text
    openExternal: () => {},
    api: 'https://api.github.com',
    web: 'https://github.com',
    pollMs: null,                        // tests only: override the polling delay
    ...opts,
  };

  // ---------- Saved sign-in ----------
  let saved = { clientId: '', token: '', login: '', avatar: '' };
  let loaded = false;
  const file = () => path.join(o.dataDir, 'github.json');

  async function load() {
    if (loaded) return;
    loaded = true;
    try {
      const j = JSON.parse(await fs.readFile(file(), 'utf8'));
      saved.clientId = typeof j.clientId === 'string' ? j.clientId : '';
      saved.login = typeof j.login === 'string' ? j.login : '';
      saved.avatar = typeof j.avatar === 'string' ? j.avatar : '';
      if (typeof j.token === 'string' && j.token && o.decrypt) {
        try { saved.token = o.decrypt(j.token); } catch { saved.token = ''; }
      }
    } catch { /* first run */ }
  }
  async function store() {
    const out = { clientId: saved.clientId, login: saved.login, avatar: saved.avatar, token: '' };
    // The token is only written to disk when the operating system can encrypt it.
    if (saved.token && o.encrypt) { try { out.token = o.encrypt(saved.token); } catch { out.token = ''; } }
    await fs.writeFile(file(), JSON.stringify(out), 'utf8');
  }

  // ---------- Talking to GitHub ----------
  async function http(method, url, { token, body, form } = {}) {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'BZ-Code' };
    if (token) headers.Authorization = 'Bearer ' + token;
    let payload;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers.Accept = 'application/json'; payload = new URLSearchParams(form).toString(); }
    else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    let res;
    try { res = await fetch(url, { method, headers, body: payload }); }
    catch { throw new Error('Could not reach GitHub. Check your internet connection.'); }
    let json = null;
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json, headers: res.headers };
  }

  function explain(r, what) {
    const msg = (r.json && r.json.message) || ('HTTP ' + r.status);
    if (r.status === 401) { const e = new Error('GitHub did not accept your sign-in. Sign in again.'); e.code = 'auth'; return e; }
    if (r.status === 403 && /rate limit|abuse|secondary/i.test(msg)) return new Error('GitHub says to slow down. Wait a minute and try again.');
    if (r.status === 403) return new Error(`GitHub refused ${what}: ${msg}`);
    if (r.status === 404) return new Error(`GitHub could not find ${what}. If this is a private repo, make sure you signed in with access to it.`);
    if (r.status === 422) {
      const detail = r.json && Array.isArray(r.json.errors) && r.json.errors[0] && (r.json.errors[0].message || r.json.errors[0].code);
      return new Error(`GitHub rejected ${what}: ${detail || msg}`);
    }
    return new Error(`GitHub error while ${what}: ${msg}`);
  }

  async function gh(method, p, what, body) {
    if (!saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    const r = await http(method, o.api + p, { token: saved.token, body });
    if (r.status >= 200 && r.status < 300) return r.json;
    if (r.status === 401) { saved.token = ''; saved.login = ''; await store().catch(() => {}); }
    throw explain(r, what);
  }

  // Public GitHub data can be read without signing in (a token, if there is one, only raises the rate limit).
  async function pubGet(p, what) {
    const r = await http('GET', o.api + p, { token: saved.token || undefined });
    if (r.status >= 200 && r.status < 300) return r.json;
    if (r.status === 401) { const r2 = await http('GET', o.api + p, {}); if (r2.status >= 200 && r2.status < 300) return r2.json; throw explain(r2, what); }
    throw explain(r, what);
  }

  // ---------- Status / sign in / sign out ----------
  const safeAvatar = (u) => (typeof u === 'string' && /^https:\/\/[a-z0-9.-]*githubusercontent\.com\//i.test(u) ? u : '');
  async function status() {
    await load();
    if (saved.token && !saved.avatar) {
      // Older sign-ins did not save the picture yet. Fetch it once.
      try {
        const me = await http('GET', o.api + '/user', { token: saved.token });
        if (me.status === 200 && me.json) { saved.avatar = safeAvatar(me.json.avatar_url); if (me.json.login) saved.login = me.json.login; await store().catch(() => {}); }
      } catch { /* the picture is optional */ }
    }
    return { signedIn: !!saved.token, login: saved.login, avatar: saved.avatar, clientId: saved.clientId, canSaveToken: !!o.encrypt };
  }

  let pending = null; // { deviceCode, interval, expiresAt, cancelled }

  async function loginStart(clientId) {
    await load();
    const id = String(clientId || '').trim();
    if (!/^[A-Za-z0-9._-]{8,64}$/.test(id)) throw new Error('That Client ID does not look right. Copy it from your GitHub OAuth app page.');
    const r = await http('POST', o.web + '/login/device/code', { form: { client_id: id, scope: 'repo' } });
    if (!r.json || !r.json.device_code) {
      const err = r.json && (r.json.error_description || r.json.error);
      throw new Error('GitHub would not start the sign-in' + (err ? ': ' + err : '.') + ' Make sure "Enable Device Flow" is ticked on your OAuth app.');
    }
    saved.clientId = id;
    await store().catch(() => {});
    pending = {
      deviceCode: r.json.device_code,
      interval: Math.max(1, Number(r.json.interval) || 5),
      expiresAt: Date.now() + (Number(r.json.expires_in) || 900) * 1000,
      cancelled: false,
    };
    const uri = typeof r.json.verification_uri === 'string' && r.json.verification_uri.startsWith('https://') ? r.json.verification_uri : o.web + '/login/device';
    try { o.openExternal(uri); } catch { /* the code is shown in the window anyway */ }
    return { userCode: r.json.user_code, verificationUri: uri };
  }

  async function loginWait() {
    const p = pending;
    if (!p) throw new Error('Start the sign-in first.');
    try {
      while (!p.cancelled) {
        if (Date.now() > p.expiresAt) throw new Error('The code expired. Click Sign in again.');
        await sleep(o.pollMs != null ? o.pollMs : p.interval * 1000);
        if (p.cancelled) break;
        const r = await http('POST', o.web + '/login/oauth/access_token', {
          form: { client_id: saved.clientId, device_code: p.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
        });
        const j = r.json || {};
        if (j.access_token) {
          saved.token = j.access_token;
          const me = await http('GET', o.api + '/user', { token: saved.token });
          saved.login = (me.json && me.json.login) || '';
          saved.avatar = safeAvatar(me.json && me.json.avatar_url);
          await store().catch(() => {});
          return { login: saved.login };
        }
        if (j.error === 'authorization_pending') continue;
        if (j.error === 'slow_down') { p.interval += 5; continue; }
        if (j.error === 'expired_token') throw new Error('The code expired. Click Sign in again.');
        if (j.error === 'access_denied') throw new Error('Sign-in was cancelled on GitHub.');
        throw new Error('Sign-in failed' + (j.error_description ? ': ' + j.error_description : '.'));
      }
      throw new Error('Sign-in cancelled.');
    } finally {
      if (pending === p) pending = null;
    }
  }
  function loginCancel() { if (pending) pending.cancelled = true; }

  // For people who would rather paste a personal access token.
  async function setToken(token) {
    await load();
    const t = String(token || '').trim();
    if (!/^[A-Za-z0-9_]{20,255}$/.test(t)) throw new Error('That does not look like a GitHub token.');
    const r = await http('GET', o.api + '/user', { token: t });
    if (r.status !== 200 || !r.json || !r.json.login) throw new Error('GitHub did not accept that token.');
    saved.token = t;
    saved.login = r.json.login;
    saved.avatar = safeAvatar(r.json.avatar_url);
    await store().catch(() => {});
    return { login: saved.login };
  }

  async function logout() {
    await load();
    saved.token = '';
    saved.login = '';
    saved.avatar = '';
    await store().catch(() => {});
  }

  // ---------- Which files would be uploaded ----------
  async function plan(root) {
    if (typeof root !== 'string' || !root) throw new Error('Open a folder first.');
    const files = [];
    const secrets = [];
    const tooBig = [];
    const skippedDirs = new Set();
    let total = 0;
    let tooMany = false;
    const queue = [''];
    outer: while (queue.length) {
      const rel = queue.shift();
      let ents;
      try { ents = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of ents) {
        if (e.isSymbolicLink()) continue;
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (SKIP_DIRS.has(e.name)) skippedDirs.add(e.name); else queue.push(r); continue; }
        if (!e.isFile()) continue;
        if (SECRET_NAME.some((re) => re.test(e.name))) { secrets.push(r); continue; }
        let size;
        try { size = (await fs.stat(path.join(root, r))).size; } catch { continue; }
        if (size > MAX_FILE_BYTES) { tooBig.push(r); continue; }
        if (files.length >= MAX_FILES || total + size > MAX_TOTAL_BYTES) { tooMany = true; break outer; }
        files.push({ rel: r, size });
        total += size;
      }
    }
    return { files, secrets, tooBig, skippedDirs: [...skippedDirs].sort(), tooMany, totalBytes: total };
  }

  const validName = (n) => typeof n === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(n) && n !== '.' && n !== '..' && !n.endsWith('.git');

  async function repoExists(name) {
    await load();
    if (!validName(name)) throw new Error('Repository names can use letters, numbers, dots, dashes and underscores only.');
    if (!saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    const r = await http('GET', `${o.api}/repos/${encodeURIComponent(saved.login)}/${encodeURIComponent(name)}`, { token: saved.token });
    if (r.status === 200) return true;
    if (r.status === 404) return false;
    if (r.status === 401) { saved.token = ''; saved.login = ''; await store().catch(() => {}); }
    throw explain(r, 'the repository');
  }

  // The repositories you can add files to (yours, and ones you were given write access to).
  async function listRepos() {
    await load();
    const out = [];
    for (let page = 1; page <= 3; page++) {
      const list = await gh('GET', `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`, 'your repositories');
      for (const r of list) {
        if (r.permissions && r.permissions.push === false) continue;
        out.push({ fullName: r.full_name, owner: r.owner && r.owner.login, name: r.name, isPrivate: !!r.private, archived: !!r.archived });
      }
      if (list.length < 100) break;
    }
    return out.filter((r) => !r.archived);
  }

  // ---------- Publish ----------
  async function pool(items, n, fn) {
    let i = 0;
    const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const mine = i++; await fn(items[mine], mine); }
    });
    await Promise.all(workers);
  }

  async function withRetry(fn, tries = 3) {
    let last;
    for (let k = 0; k < tries; k++) {
      try { return await fn(); }
      catch (e) { last = e; if (e.code === 'auth' || k === tries - 1) break; await sleep(o.pollMs != null ? 5 : 800 * (k + 1)); }
    }
    throw last;
  }

  const validOwner = (n) => typeof n === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(n);

  // mode "new": create a repository on your account (or, with allowExisting, add to one with that name).
  // mode "existing": add the files to a repository you pick (owner/repo).
  async function publish({ root, mode, owner: ownerName, repo, isPrivate, description, message, allowExisting, only }, onProgress = () => {}) {
    await load();
    if (!validName(repo)) throw new Error('Repository names can use letters, numbers, dots, dashes and underscores only.');
    if (!saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    const existingMode = mode === 'existing';
    if (existingMode && !validOwner(ownerName)) throw new Error('Pick a repository from the list.');
    const pl = await plan(root);
    if (!pl.files.length) throw new Error('There are no files to upload in this folder.');
    if (Array.isArray(only)) {
      // Only files that are in the safe plan can be picked, so left-out secrets can never sneak in.
      const want = new Set(only.map((x) => String(x).replace(/\\/g, '/')));
      pl.files = pl.files.filter((f) => want.has(f.rel.replace(/\\/g, '/')));
      if (!pl.files.length) throw new Error('No files are selected. Choose at least one file to send.');
    }
    const login = existingMode ? ownerName : saved.login;
    const owner = encodeURIComponent(login);
    const name = encodeURIComponent(repo);

    onProgress('Checking GitHub…');
    let exists;
    if (existingMode) {
      const r = await http('GET', `${o.api}/repos/${owner}/${name}`, { token: saved.token });
      if (r.status === 404) throw new Error(`"${login}/${repo}" was not found, or you can't write to it.`);
      if (r.status !== 200) throw explain(r, 'the repository');
      if (r.json && r.json.archived) throw new Error('That repository is archived, so it cannot be changed.');
      if (r.json && r.json.permissions && r.json.permissions.push === false) throw new Error("You don't have write access to that repository.");
      exists = true;
    } else {
      exists = await repoExists(repo);
      if (exists && !allowExisting) { const e = new Error(`"${repo}" already exists on your account.`); e.code = 'exists'; throw e; }
      if (!exists) {
        onProgress('Creating the repository…');
        await gh('POST', '/user/repos', 'the new repository', {
          name: repo, private: !!isPrivate, description: String(description || '').slice(0, 300), auto_init: true,
        });
      }
    }

    // The repository may take a moment to be ready after it is created.
    onProgress('Reading the repository…');
    const info = await withRetry(() => gh('GET', `/repos/${owner}/${name}`, 'the repository'), 5);
    const branch = info.default_branch || 'main';
    const ref = await withRetry(() => gh('GET', `/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(branch)}`, 'the branch'), 6);
    const headSha = ref.object.sha;
    const headCommit = await gh('GET', `/repos/${owner}/${name}/git/commits/${headSha}`, 'the latest commit');

    const entries = [];
    let done = 0;
    await pool(pl.files, 4, async (f) => {
      const data = await fs.readFile(path.join(root, ...f.rel.split('/')));
      const blob = await withRetry(() => gh('POST', `/repos/${owner}/${name}/git/blobs`, 'a file upload', { content: data.toString('base64'), encoding: 'base64' }));
      entries.push({ path: f.rel, mode: '100644', type: 'blob', sha: blob.sha });
      done++;
      onProgress(`Uploading files… ${done} of ${pl.files.length}`);
    });
    entries.sort((a, b) => a.path.localeCompare(b.path));

    onProgress('Saving the commit…');
    const tree = await gh('POST', `/repos/${owner}/${name}/git/trees`, 'the file tree', { base_tree: headCommit.tree.sha, tree: entries });
    const commit = await gh('POST', `/repos/${owner}/${name}/git/commits`, 'the commit', {
      message: String(message || '').trim() || 'Upload from BZ Code', tree: tree.sha, parents: [headSha],
    });
    await gh('PATCH', `/repos/${owner}/${name}/git/refs/heads/${encodeURIComponent(branch)}`, 'the branch update', { sha: commit.sha });

    return {
      url: info.html_url || `${o.web}/${login}/${repo}`,
      owner: login,
      repo: name,
      uploaded: pl.files.length,
      secrets: pl.secrets.length,
      created: !exists,
    };
  }

  // ---------- Open a repository as a project, and push edits back to it ----------
  const safeRel = (p) => typeof p === 'string' && p.length > 0 && p.length < 400 && !p.startsWith('/') && !p.includes('\\') &&
    !/^[A-Za-z]:/.test(p) && !p.includes('\0') && !p.split('/').some((x) => x === '' || x === '.' || x === '..');
  const enc = encodeURIComponent;

  // Downloads the default branch of a repository into destDir (it is emptied first).
  // opts.anon: a public repository is downloaded into a NEW folder, without signing in and without needing write access.
  async function openRepo({ owner, repo }, destDir, onProgress = () => {}, opts = {}) {
    await load();
    if (!validOwner(owner) || !validName(repo)) throw new Error('Pick a repository from the list.');
    const anon = !!opts.anon;
    if (!anon && !saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    const get = anon ? (m, p, w) => pubGet(p, w) : gh;
    if (anon) { const exists = await fs.stat(destDir).then(() => true, () => false); if (exists) throw new Error('A folder with that name already exists there. Pick another name.'); }
    onProgress('Reading the repository…');
    const info = await get('GET', `/repos/${owner}/${repo}`, 'the repository');
    if (!anon && info.permissions && info.permissions.push === false) throw new Error("You can only open projects you can save back to. You don't have write access to that one.");
    const branch = info.default_branch || 'main';
    const ref = await get('GET', `/repos/${owner}/${repo}/git/ref/heads/${enc(branch)}`, 'the branch');
    const commit = await get('GET', `/repos/${owner}/${repo}/git/commits/${ref.object.sha}`, 'the latest commit');
    const tree = await get('GET', `/repos/${owner}/${repo}/git/trees/${commit.tree.sha}?recursive=1`, 'the file list');
    if (tree.truncated) throw new Error('This repository is too big to open here (over 100,000 files).');
    const files = [];
    const skipped = [];
    let total = 0;
    for (const e of tree.tree || []) {
      if (e.type !== 'blob' || (e.mode !== '100644' && e.mode !== '100755') || !safeRel(e.path)) continue;
      if ((e.size || 0) > MAX_FILE_BYTES) { skipped.push(e.path); continue; }
      total += e.size || 0;
      files.push(e);
    }
    if (files.length > MAX_FILES * 2 || total > MAX_TOTAL_BYTES) throw new Error(`This repository is too big to open here (limit: ${MAX_FILES * 2} files or ${Math.round(MAX_TOTAL_BYTES / 1048576)} MB).`);
    if (!anon) await fs.rm(destDir, { recursive: true, force: true });
    await fs.mkdir(destDir, { recursive: true });
    const base = path.resolve(destDir);
    let done = 0;
    await pool(files, 4, async (e) => {
      const blob = await withRetry(() => get('GET', `/repos/${owner}/${repo}/git/blobs/${e.sha}`, 'a file'));
      const target = path.resolve(base, ...e.path.split('/'));
      if (!target.startsWith(base + path.sep)) return; // never write outside the project folder
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, Buffer.from(blob.content || '', 'base64'));
      done++;
      onProgress(`Downloading files… ${done} of ${files.length}`);
    });
    return { owner, repo, branch, headSha: ref.object.sha, count: files.length, skipped, url: info.html_url || `${o.web}/${owner}/${repo}` };
  }

  // ops: { type: 'write', path, data: Buffer } | { type: 'delete', path } | { type: 'move', from, to }
  // (a delete or move on a folder applies to everything inside it). Everything becomes ONE commit.
  async function pushChanges({ owner, repo, branch }, ops, message, attempt = 0) {
    await load();
    if (!validOwner(owner) || !validName(repo)) throw new Error('Unknown repository.');
    if (!saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    for (const op of ops) {
      if (!safeRel(op.path || op.from) || (op.type === 'move' && !safeRel(op.to))) throw new Error('Unsafe file path.');
    }
    const base = `/repos/${owner}/${repo}`;
    const ref = await gh('GET', `${base}/git/ref/heads/${enc(branch)}`, 'the branch');
    const headSha = ref.object.sha;
    const head = await gh('GET', `${base}/git/commits/${headSha}`, 'the latest commit');

    let remote = null; // path -> { mode, sha }
    if (ops.some((x) => x.type !== 'write')) {
      const t = await gh('GET', `${base}/git/trees/${head.tree.sha}?recursive=1`, 'the file list');
      if (t.truncated) throw new Error('This repository is too big to rename or delete files in from here.');
      remote = new Map((t.tree || []).filter((e) => e.type === 'blob').map((e) => [e.path, { mode: e.mode, sha: e.sha }]));
    }
    const virtual = remote ? new Map(remote) : new Map();
    const touched = new Set();
    const under = (p, prefix) => p === prefix || p.startsWith(prefix + '/');
    for (const op of ops) {
      if (op.type === 'write') {
        const blob = await withRetry(() => gh('POST', `${base}/git/blobs`, 'a file upload', { content: Buffer.from(op.data).toString('base64'), encoding: 'base64' }));
        virtual.set(op.path, { mode: '100644', sha: blob.sha });
        touched.add(op.path);
      } else if (op.type === 'delete') {
        for (const p of [...virtual.keys()]) if (under(p, op.path)) { virtual.delete(p); touched.add(p); }
      } else if (op.type === 'move') {
        for (const [p, v] of [...virtual]) {
          if (!under(p, op.from)) continue;
          virtual.delete(p); touched.add(p);
          const np = op.to + p.slice(op.from.length);
          virtual.set(np, v); touched.add(np);
        }
      }
    }
    const entries = [];
    for (const p of touched) {
      const v = virtual.get(p);
      if (v) { if (!remote || !remote.has(p) || remote.get(p).sha !== v.sha) entries.push({ path: p, mode: v.mode, type: 'blob', sha: v.sha }); }
      else if (remote && remote.has(p)) entries.push({ path: p, mode: remote.get(p).mode, type: 'blob', sha: null });
    }
    if (!entries.length) return { committed: false };
    const tree = await gh('POST', `${base}/git/trees`, 'the file tree', { base_tree: head.tree.sha, tree: entries });
    const commit = await gh('POST', `${base}/git/commits`, 'the commit', { message: String(message || '').trim() || 'Update from BZ Code', tree: tree.sha, parents: [headSha] });
    try {
      await gh('PATCH', `${base}/git/refs/heads/${enc(branch)}`, 'the branch update', { sha: commit.sha });
    } catch (e) {
      if (attempt < 2 && e.code !== 'auth') return pushChanges({ owner, repo, branch }, ops, message, attempt + 1); // someone pushed in between
      throw e;
    }
    return { committed: true, sha: commit.sha };
  }

  // Looks up public repositories by words, "owner/repo", or a github.com link.
  async function searchPublic(query) {
    await load();
    const q = String(query || '').trim().slice(0, 100);
    if (!q) return [];
    const shape = (r) => ({ fullName: r.full_name, owner: r.owner && r.owner.login, name: r.name, description: String(r.description || '').slice(0, 160), stars: r.stargazers_count || 0 });
    const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(q);
    if (m && validOwner(m[1]) && validName(m[2])) {
      try { const r = await pubGet(`/repos/${m[1]}/${m[2]}`, 'that repository'); if (r && !r.private) return [shape(r)]; } catch { /* fall back to searching */ }
    }
    const res = await pubGet(`/search/repositories?q=${encodeURIComponent(q)}&per_page=20`, 'the search');
    return (res.items || []).filter((r) => !r.private).map(shape);
  }

  // Used when a folder on the computer is linked back to a GitHub project.
  async function repoBranch({ owner, repo }) {
    await load();
    if (!validOwner(owner) || !validName(repo)) throw new Error('Unknown repository.');
    if (!saved.token) { const e = new Error('Sign in to GitHub first.'); e.code = 'auth'; throw e; }
    const info = await gh('GET', `/repos/${owner}/${repo}`, 'the repository');
    if (info.permissions && info.permissions.push === false) throw new Error("You don't have write access to that repository anymore.");
    return info.default_branch || 'main';
  }

  const apiGet = (p) => gh('GET', p, 'reading from GitHub');
  return { apiGet, status, loginStart, loginWait, loginCancel, setToken, logout, plan, repoExists, listRepos, publish, openRepo, pushChanges, repoBranch, searchPublic };
}

module.exports = { createGithub };
