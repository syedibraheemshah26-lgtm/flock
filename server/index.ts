import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import QRCode from 'qrcode';
import { spawn, spawnSync } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Canvas, Chat, CliEngineId, ServerEvent } from '../shared/types';
import { AccountStack, ACCOUNTS_DIR } from './accounts';
import { hasGit, mergeBranch, worktreeAdd } from './git';
import { Runner } from './runner';
import { FLOCK_HOME, newId, now, providerHasKey, setProviderKey, Vault } from './vault';
import { initStore, storeStats } from './store';
import { CLAUDE_TERMUX_VERSION, detectEngines, ENGINES, installDir, isPhoneRuntime, isTermux, findNpmCli, hasNpmBinary, runNpmInProcess, safeSpawn } from './engines';
import { buildGraph, ensureGraphify, graphSummary, hasGraph, hasPython } from './graphify';
import { skillForStyle, studioPrompt } from './studio';
import { renderConfig, startCloudRender } from './render';
import { mountSync, syncOnce, syncSignIn, syncSignOut } from './sync';
import { mountLanding } from './landing';
import { mountRelay } from './relay';
import { mountAuth } from './auth';

// SERVER_PORT is what managed hosts (bot-hosting, Pterodactyl panels) assign.
const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const REMOTE_ONLY = process.env.FLOCK_REMOTE === '1';

// One package install at a time, so two clicks cannot fight over node_modules.
// A run that never calls finish() (a dropped phone connection, a stuck npm)
// must not block installs for good, so an old run is treated as stale.
let installRunning = false;
let installStartedAt = 0;
const INSTALL_STALE_MS = 15 * 60 * 1000;

const vault = new Vault();
vault.load();
initStore(path.join(FLOCK_HOME, 'flock.db'));

const app = express();
const server = http.createServer(app);
// noServer: Vite's hot-reload socket shares this HTTP server, so each upgrade is
// routed by path here instead of letting two servers fight over it.
const wss = new WebSocketServer({ noServer: true });
const clients = new Set<WebSocket>();

function emit(event: ServerEvent): void {
  const data = JSON.stringify(event);
  for (const ws of clients) {
    if (ws.readyState === 1) {
      try { ws.send(data); } catch { /* ignore */ }
    }
  }
}

const accounts = new AccountStack(vault, (e) => emit(e as ServerEvent));
const runner = new Runner(vault, accounts, emit);

app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: false }));

// --- cloud gate ---------------------------------------------------------------
// Set FLOCK_PASSWORD when the app runs on a server, so only you can open it.
const PASSWORD = process.env.FLOCK_PASSWORD || '';
const SESSION = 'flock_key';

app.get('/login', (_req, res) => {
  res.type('html').send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flock</title>
  <style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e8ecf4;font:14px system-ui}
  form{background:#151922;border:1px solid #252b38;border-radius:14px;padding:22px;display:flex;flex-direction:column;gap:10px;width:280px}
  h1{font-size:16px;margin:0 0 6px}input{padding:9px;border-radius:9px;border:1px solid #252b38;background:#10131a;color:inherit}
  button{padding:9px;border-radius:9px;border:0;background:#4ade80;color:#0a1f12;font-weight:600}</style></head>
  <body><form method="post" action="/login"><h1>Flock</h1><input name="password" type="password" placeholder="Password" autofocus>
  <button type="submit">Open</button><small style="color:#8b95a8">Your own server, your own agents.</small></form></body></html>`);
});

app.post('/login', (req, res) => {
  if (!PASSWORD || String(req.body?.password || '') === PASSWORD) {
    res.cookie?.(SESSION, 'open', { httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 3600 * 1000 });
    if (!res.cookie) res.setHeader('set-cookie', `${SESSION}=open; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax`);
    res.redirect('/');
    return;
  }
  res.redirect('/login?bad=1');
});

app.use((req, res, next) => {
  if (!PASSWORD) return next();
  // On the cloud the landing page, the download files and the sign-in page are
  // public. The sync routes check the device token themselves, per request.
  if (IS_CLOUD && (req.path === '/' || req.path === '/signin' || req.path === '/signup' || req.path.startsWith('/downloads/') || req.path.startsWith('/api/sync/') || req.path.startsWith('/api/auth/'))) return next();
  if (req.path === '/login' || req.path === '/api/health') return next();
  const cookie = String(req.headers.cookie || '');
  if (cookie.includes(`${SESSION}=open`)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sign in at /login first.' });
  return res.redirect('/login');
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, version: '0.2.0', runner: vault.state().runner, db: storeStats(), vault: vault.root });
});

// --- cloud sync (cloud mode only) ---------------------------------------------
// On the cloud there is no agent, no vault and no install button. The cloud
// only keeps your work in one place, so a chat started on one device opens on
// the next. The full app runs on your own computer and phone.
const IS_CLOUD = process.env.FLOCK_CLOUD === '1';
if (IS_CLOUD) { mountAuth(app); mountSync(app); mountRelay(app); mountLanding(app); }

// --- remote token -------------------------------------------------------------
const tokenFile = path.join(FLOCK_HOME, 'remote-token');
fs.mkdirSync(FLOCK_HOME, { recursive: true });
if (!fs.existsSync(tokenFile)) {
  fs.writeFileSync(tokenFile, newId('tok').replace(/[^a-z0-9]/g, ''), { encoding: 'utf8', mode: 0o600 });
}
const remoteToken = fs.readFileSync(tokenFile, 'utf8').trim();

function isLocal(req: express.Request): boolean {
  const ip = req.socket.remoteAddress || '';
  return ip.includes('127.0.0.1') || ip.includes('::1') || ip.includes('::ffff:127.0.0.1');
}

app.use((req, res, next) => {
  if (!REMOTE_ONLY || !req.path.startsWith('/api')) return next();
  const given = String(req.query.token || req.headers['x-flock-token'] || '');
  if (isLocal(req) || given === remoteToken) return next();
  res.status(401).json({ error: 'A token is needed. Open the Flock link from the desktop app.' });
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  let token = '';
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    pathname = url.pathname;
    token = url.searchParams.get('token') || '';
  } catch { /* ignore */ }
  if (pathname !== '/ws') return; // Vite takes its own hot-reload socket.
  if (REMOTE_ONLY && token !== remoteToken) {
    socket.destroy();
    return;
  }
  // The password gate must cover this socket too, or state would be public.
  if (PASSWORD && !String(req.headers.cookie || '').includes(`${SESSION}=open`)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'state' } satisfies ServerEvent));
  ws.on('close', () => clients.delete(ws));
});

// Proxies in front of a cloud host drop silent sockets. Ping keeps them open.
setInterval(() => {
  for (const ws of clients) {
    if (ws.readyState === 1) {
      try { ws.ping(); } catch { /* ignore */ }
    }
  }
}, 30_000);

// --- state --------------------------------------------------------------------
app.get('/api/state', (_req, res) => {
  res.json(vault.state());
});

app.patch('/api/settings', (req, res) => {
  const body = { ...(req.body || {}) } as Record<string, unknown>;
  // The browser never holds a key. Empty means "keep what is saved".
  if (body.githubToken === '') delete body.githubToken;
  if (body.syncToken === '') delete body.syncToken;
  if (body.syncUrl !== undefined || body.syncDeviceName !== undefined || body.syncEmail !== undefined) {
    const url = String(body.syncUrl ?? vault.settings.syncUrl).trim();
    const name = String(body.syncDeviceName ?? vault.settings.syncDeviceName).trim();
    const changed = url !== vault.settings.syncUrl;
    vault.settings.syncUrl = url.replace(/\/+$/, '');
    vault.settings.syncDeviceName = name.slice(0, 60);
    if (body.syncEmail !== undefined) vault.settings.syncEmail = String(body.syncEmail).trim().toLowerCase().slice(0, 254);
    if (changed) { vault.settings.syncToken = ''; vault.settings.syncSince = 0; vault.settings.syncLastAt = 0; vault.settings.syncEmail = ''; }
    delete body.syncUrl; delete body.syncDeviceName; delete body.syncEmail;
  }
  vault.settings = { ...vault.settings, ...body };
  vault.saveSettings();
  res.json(vault.settings);
});

app.post('/api/sync/client-signin', async (req, res) => {
  const mode = req.body?.mode === 'signup' ? 'signup' : 'signin';
  const url = String(req.body?.url || vault.settings.syncUrl).trim();
  if (url !== vault.settings.syncUrl) { vault.settings.syncToken = ''; vault.settings.syncSince = 0; }
  vault.settings.syncUrl = url.replace(/\/+$/, '');
  vault.settings.syncDeviceName = String(req.body?.name || vault.settings.syncDeviceName || 'This device').slice(0, 60);
  vault.settings.syncEmail = String(req.body?.email || '').trim().toLowerCase().slice(0, 254);
  vault.saveSettings();
  const result = await syncSignIn({ url, email: vault.settings.syncEmail, password: String(req.body?.password || ''), deviceName: vault.settings.syncDeviceName }, mode);
  if (!result.ok || !result.token) return res.json({ ok: false, text: result.text });
  vault.settings.syncToken = result.token;
  vault.settings.syncEmail = result.email || vault.settings.syncEmail;
  vault.settings.syncSince = 0;
  vault.settings.syncLastAt = now();
  vault.saveSettings();
  emit({ type: 'state' });
  res.json({ ok: true, text: result.text });
  const after = await syncOnce(vault.root, { url: vault.settings.syncUrl, deviceToken: vault.settings.syncToken, since: 0 });
  if (after.ok) { vault.settings.syncSince = after.since; vault.settings.syncLastAt = now(); vault.saveSettings(); emit({ type: 'state' }); }
});

app.post('/api/sync/now', async (req, res) => {
  if (IS_CLOUD) return;
  const s = vault.settings;
  if (!s.syncUrl || !s.syncToken) return res.json({ ok: false, text: 'Sign in on this device first, in Settings → Sync.' });
  const result = await syncOnce(vault.root, { url: s.syncUrl, deviceToken: s.syncToken, since: s.syncSince || 0 });
  if (result.ok) { vault.settings.syncSince = result.since; vault.settings.syncLastAt = now(); vault.saveSettings(); }
  emit({ type: 'state' });
  res.json({ ok: result.ok, text: result.text, pulled: result.pulled, pushed: result.pushed });
});

app.post('/api/sync/unpair', async (_req, res) => {
  void syncSignOut({ url: vault.settings.syncUrl, deviceToken: vault.settings.syncToken });
  vault.settings.syncToken = '';
  vault.settings.syncSince = 0;
  vault.settings.syncLastAt = 0;
  vault.saveSettings();
  res.json({ ok: true });
  emit({ type: 'state' });
});

app.get('/api/search', (req, res) => {
  res.json(vault.search(String(req.query.q || '')));
});

app.get('/api/trash', (_req, res) => res.json(vault.trash()));
app.post('/api/trash/restore', (req, res) => {
  const kind = vault.restoreFromTrash(String(req.body?.name || ''));
  res.json({ ok: Boolean(kind), kind });
});

app.get('/api/stats', (_req, res) => res.json(vault.stats));

// --- remote -------------------------------------------------------------------
app.get('/api/remote', async (_req, res) => {
  const lan = lanAddress();
  const url = `http://${lan}:${PORT}/?token=${remoteToken}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, width: 220, color: { dark: '#111319', light: '#ffffff' } });
  res.json({ url, token: remoteToken, qr, lan });
});

function lanAddress(): string {
  const nets = require('node:os').networkInterfaces() as Record<string, { family: string; address: string; internal: boolean }[]>;
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

// --- projects -----------------------------------------------------------------
app.post('/api/projects', (req, res) => {
  const project = vault.createProject(String(req.body?.name || 'Project'), req.body?.folder ? String(req.body.folder) : undefined);
  res.json(project);
  emit({ type: 'state' });
});

app.patch('/api/projects/:id', (req, res) => {
  const project = vault.project(req.params.id);
  if (!project) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.name === 'string') project.name = req.body.name;
  if (typeof req.body?.folder === 'string' && req.body.folder) {
    project.folder = req.body.folder;
    fs.mkdirSync(project.folder, { recursive: true });
  }
  vault.saveProject(project);
  res.json(project);
  emit({ type: 'state' });
});

app.delete('/api/projects/:id', (req, res) => {
  vault.deleteProject(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

app.post('/api/projects/:id/open-editor', (req, res) => {
  const project = vault.project(req.params.id);
  if (!project) return res.status(404).json({ error: 'not found' });
  const editor = vault.settings.editor || 'code';
  const cmd = editor === 'system' ? 'xdg-open' : editor;
  if (isPhoneRuntime()) return res.json({ ok: false, text: 'A phone cannot open a desktop editor. The folder is ' + project.folder });
  try {
    spawn(cmd, [project.folder], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true, text: `Opening with ${cmd}.` });
  } catch {
    res.json({ ok: false, text: `${cmd} is not installed here. The folder is ${project.folder}.` });
  }
});

app.get('/api/projects/:id/graph', (req, res) => {
  const project = vault.project(req.params.id);
  if (!project) return res.status(404).json({ error: 'not found' });
  const summary = graphSummary(project.folder);
  res.json({ exists: Boolean(summary), python: hasPython(), summary });
});

app.post('/api/projects/:id/build-map', async (req, res) => {
  const project = vault.project(req.params.id);
  if (!project) return res.status(404).json({ ok: false, text: 'not found' });
  if (isTermux() || (process.env.PREFIX || '').includes('com.termux')) {
    return res.json({ ok: false, text: 'The project map needs a desktop computer, so the phone skips it.' });
  }
  if (!hasPython()) return res.json({ ok: false, text: 'Python is not installed on this device, so the project map is skipped.' });
  const result = await buildGraph(project.folder);
  res.json(result);
  emit({ type: 'state' });
});

app.get('/api/projects/:id/files', (req, res) => {
  const project = vault.project(req.params.id);
  if (!project) return res.status(404).json({ error: 'not found' });
  const out: string[] = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.flock', '.venv', '__pycache__']);
  const walk = (dir: string, depth: number) => {
    if (out.length > 300 || depth > 4) return;
    let list: fs.Dirent[] = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of list) {
      if (skip.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else out.push(path.relative(project.folder, full));
    }
  };
  walk(project.folder, 0);
  res.json(out.sort());
});

app.post('/api/projects/:id/merge', (req, res) => {
  const project = vault.project(req.params.id);
  const chat = vault.chat(String(req.body?.chatId || ''));
  if (!project || !chat?.branch) return res.status(400).json({ ok: false, text: 'No branch to merge.' });
  const result = mergeBranch(project.folder, chat.branch);
  res.json(result);
});

// --- canvases -----------------------------------------------------------------
app.post('/api/canvases', (req, res) => {
  const canvas = vault.createCanvas(String(req.body?.projectId || ''), String(req.body?.name || 'Canvas'));
  res.json(canvas);
  emit({ type: 'state' });
});

app.patch('/api/canvases/:id', (req, res) => {
  const canvas = vault.canvas(req.params.id);
  if (!canvas) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.name === 'string') canvas.name = req.body.name;
  if (typeof req.body?.wallpaper === 'string') canvas.wallpaper = req.body.wallpaper;
  if (Array.isArray(req.body?.cards)) canvas.cards = req.body.cards as Canvas['cards'];
  vault.saveCanvas(canvas);
  res.json(canvas);
});

app.delete('/api/canvases/:id', (req, res) => {
  vault.deleteCanvas(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

// --- chats --------------------------------------------------------------------
app.post('/api/chats', (req, res) => {
  const projectId = String(req.body?.projectId || '');
  const engineId = req.body?.engine ? String(req.body.engine) : 'claude';
  let chat = vault.createChat(projectId, String(req.body?.title || 'New agent'), {
    permission: req.body?.permission || 'acceptEdits',
    model: req.body?.model || (engineId === 'codex' ? 'gpt-5-codex' : engineId === 'opencode' ? '' : 'sonnet'),
    pinAccount: Boolean(req.body?.pinAccount),
    accountId: req.body?.accountId || null,
    isConductor: Boolean(req.body?.isConductor),
    engine: engineId as Chat['engine'],
  });
  if (req.body?.ownCopy) chat = applyOwnCopy(chat);
  res.json(chat);
  emit({ type: 'state' });
});

app.patch('/api/chats/:id', (req, res) => {
  const chat = vault.chat(req.params.id);
  if (!chat) return res.status(404).json({ error: 'not found' });
  const body = req.body || {};
  for (const key of ['title', 'permission', 'model', 'accountId', 'pinAccount', 'autoSwitch', 'bell', 'flowTo', 'maxSteps', 'skills', 'isConductor', 'providerId', 'agent', 'engine'] as const) {
    if (body[key] !== undefined) (chat as unknown as Record<string, unknown>)[key] = body[key];
  }
  if (body.engine !== undefined) {
    chat.agent = chat.engine === 'openai' ? 'openai' : 'claude';
    // A custom provider stays on a CLI engine: it becomes that engine's brain.
    // Picking "Custom model" itself means the provider drives the chat directly.
    if (chat.engine === 'openai') chat.providerId = chat.providerId || vault.providers[0]?.id || null;
    if (chat.engine === 'demo') chat.providerId = null;
    // With a custom provider the provider's own model wins; never reset it
    // back to the engine's paid-account default model.
    if (!chat.providerId) {
      const want = chat.engine === 'codex' ? 'gpt-5-codex' : chat.engine === 'opencode' ? '' : chat.engine === 'claude' ? 'sonnet' : chat.model;
      if (chat.engine === 'codex' || chat.engine === 'opencode' || chat.engine === 'claude') chat.model = want;
    }
  }
  if (body.providerId && (!chat.engine || chat.engine === 'openai' || chat.engine === 'demo')) {
    chat.engine = 'claude';
    chat.agent = 'claude';
  }
  if (body.ownCopy === true && !chat.ownCopy) {
    const updated = applyOwnCopy(chat);
    Object.assign(chat, updated);
  }
  if (body.queue !== undefined && Array.isArray(body.queue)) chat.queue = body.queue.slice(0, 20);
  if (body.scheduled !== undefined && Array.isArray(body.scheduled)) chat.scheduled = body.scheduled;
  vault.saveChat(chat);
  res.json(chat);
  emitChat(chat);
});

function applyOwnCopy(chat: Chat): Chat {
  const project = vault.project(chat.projectId);
  if (!project) return chat;
  const dest = path.join(project.folder, '.flock', 'worktrees', chat.id);
  const branch = `flock/${chat.id.slice(-6)}`;
  if (worktreeAdd(project.folder, dest, branch)) {
    chat.ownCopy = true;
    chat.worktreePath = dest;
    chat.branch = branch;
  } else {
    chat.ownCopy = false;
    chat.worktreePath = null;
    chat.branch = null;
  }
  vault.saveChat(chat);
  return chat;
}

app.delete('/api/chats/:id', (req, res) => {
  runner.stop(req.params.id);
  vault.deleteChat(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

app.post('/api/chats/:id/messages', async (req, res) => {
  const chat = vault.chat(req.params.id);
  if (!chat) return res.status(404).json({ error: 'not found' });
  const text = String(req.body?.text || '');
  const files = Array.isArray(req.body?.files) ? (req.body.files as string[]) : [];
  res.json({ ok: true, queued: chat.status === 'running' });
  await runner.send(chat.id, text, files);
});

app.post('/api/chats/:id/stop', (req, res) => {
  runner.stop(req.params.id);
  res.json({ ok: true });
});

app.post('/api/chats/:id/undo', async (req, res) => {
  res.json(await runner.undo(req.params.id));
});

app.post('/api/chats/:id/own-copy', (req, res) => {
  const chat = vault.chat(req.params.id);
  if (!chat) return res.status(404).json({ error: 'not found' });
  if (chat.ownCopy) return res.json({ ok: true, chat });
  const updated = applyOwnCopy(chat);
  emitChat(updated);
  res.json({ ok: updated.ownCopy, chat: updated, text: updated.ownCopy ? 'This chat has its own copy now.' : 'The project folder is not a git repo, so a copy could not be made.' });
});

function emitChat(chat: Chat): void {
  emit({ type: 'chat', chat });
}

// --- accounts -----------------------------------------------------------------
app.get('/api/accounts', (_req, res) => res.json(vault.accounts.map((a) => ({ ...a, hasToken: Boolean(a.hasToken) }))));

app.post('/api/accounts', (req, res) => {
  const providerId = req.body?.providerId ? String(req.body.providerId) : null;
  // Only bind a model this device knows, so an account never points at nothing.
  const provider = providerId ? vault.providers.find((p) => p.id === providerId) : null;
  if (providerId && !provider) return res.status(400).json({ error: 'That model is not saved on this device.' });
  const account = accounts.create({
    label: req.body?.label,
    plan: req.body?.plan,
    token: req.body?.token,
    engine: req.body?.engine,
    providerId: provider ? provider.id : null,
  });
  res.json(account);
});

app.get('/api/engines', (_req, res) => res.json(detectEngines(true)));

// Install one engine into the app folder. A global install needs root, so the
// packages go into node_modules and engineBin finds them there.
app.post('/api/engines/:id/install', async (req, res) => {
  const id = String(req.params.id) as CliEngineId;
  const def = ENGINES[id];
  if (!def) return res.status(404).json({ ok: false, text: 'Unknown engine.' });
  if (installRunning && Date.now() - installStartedAt < INSTALL_STALE_MS) {
    const mins = Math.max(1, Math.round((INSTALL_STALE_MS - (Date.now() - installStartedAt)) / 60000));
    return res.status(409).json({ ok: false, text: `Another install is still running. Wait about ${mins} minute${mins === 1 ? '' : 's'}, or close Flock and type flock again.` });
  }
  // No live run: take over. With no run this is a no-op.
  if (!def.packages.length) return res.json({ ok: false, text: `No one-click install for ${def.label}. Run this by hand: ${def.install}` });

  installRunning = true;
  installStartedAt = Date.now();
  const dir = installDir();
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  const send = (line: string) => { try { res.write(line + '\n'); } catch { /* ignore */ } };
  let finished = false;
  const finish = (code: number, text: string) => {
    if (finished) return;
    finished = true;
    installRunning = false;
    installStartedAt = 0;
    try { detectEngines(true); } catch { /* ignore */ }
    try { emit({ type: 'state' }); } catch { /* ignore */ }
    try { res.write('__RESULT__' + JSON.stringify({ ok: code === 0, text }) + '\n'); } catch { /* ignore */ }
    try { res.end(); } catch { /* ignore */ }
  };

  try {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      try { fs.writeFileSync(pkgPath, JSON.stringify({ name: 'flock', version: '0.0.0', private: true }, null, 2)); } catch { /* ignore */ }
    }
    const phone = isPhoneRuntime();
    // On a phone, Claude/Codex/OpenCode are ~300 MB native binaries that can
    // never run there (no child_process). Downloading them freezes or kills
    // the embedded server on low-end phones. Install the light wrapper only:
    // --omit=optional skips the platform binary packages entirely (the
    // --cpu/--os flags do NOT filter optional deps), and --ignore-scripts
    // skips their postinstall. The engine still shows as installed and syncs
    // to the desktop, which installs the real thing there.
    const lightPhoneInstall = phone && (id === 'claude' || id === 'codex' || id === 'opencode');
    if (lightPhoneInstall) {
      // Remove any big platform binary an older build already downloaded.
      const platformDirs: string[] = [
        path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code-linux-arm64'),
        path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code-linux-x64'),
        path.join(dir, 'node_modules', '@openai', 'codex-linux-arm64'),
        path.join(dir, 'node_modules', '@openai', 'codex-linux-x64'),
      ];
      try {
        const ocDir = path.join(dir, 'node_modules');
        for (const name of fs.readdirSync(ocDir)) {
          if (/^opencode-(linux|darwin|win32)/.test(name)) platformDirs.push(path.join(ocDir, name));
        }
      } catch { /* ignore */ }
      for (const p of platformDirs) {
        try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    // Termux cannot run the current Claude Code: Android has no glibc. Pin the
    // last JavaScript release there, so the CLI starts instead of printing
    // "claude native binary not installed".
    const packages = id === 'claude' && isTermux()
      ? [`@anthropic-ai/claude-code@${CLAUDE_TERMUX_VERSION}`]
      : def.packages;
    const args = ['install', '--save', '--no-audit', '--no-fund', '--loglevel', 'http',
      ...(lightPhoneInstall ? ['--ignore-scripts', '--omit=optional'] : []),
      ...packages];

    // Optional extras (Graphify). Python and pip are installed when they are
    // missing, so a fresh machine still gets the project map.
    const setupExtras = async (): Promise<string> => {
      send('--- Setting up Graphify (project map) ---');
      const extras = await ensureGraphify(dir, send);
      return `${def.label} is installed. ${extras.text}`;
    };

    const okText = async (): Promise<void> => {
      send('--- Engine installed. Setting up extras ---');
      const extrasText = await setupExtras();
      finish(0, extrasText + (lightPhoneInstall
        ? ' Note: this phone cannot run the big agent program, so Flock saved a light copy. Install it on the desktop app to run it.'
        : ''));
    };

    if (!phone && hasNpmBinary()) {
      const child = safeSpawn('npm', args, { cwd: dir, env: process.env });
      if (!child) { finish(1, 'npm could not start on this device.'); return; }
      let out = '';
      const keep = (chunk: Buffer) => {
        const s2 = chunk.toString();
        out = (out + s2).slice(-4000);
        s2.split(/\r?\n/).forEach((l) => { if (l.trim()) send(l); });
      };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      child.on('error', (err) => {
        send(`npm could not start: ${String(err)}`);
        finish(1, `npm could not start: ${String(err)}`);
      });
      child.on('close', async (code) => {
        const c = code ?? 1;
        if (c !== 0) {
          const tail = out.trim().split('\n').slice(-4).join('\n');
          finish(c, `The install stopped with code ${c}. Last lines:\n${tail}`);
          return;
        }
        await okText();
      });
    } else {
      const cliPath = findNpmCli();
      if (!cliPath) {
        send('No npm found on this device.');
        finish(1, `No one-click install available. Run by hand: ${def.install}`);
        return;
      }
      send(`Installing ${def.label} (${def.packages.join(', ')})...`);
      const result = await runNpmInProcess(cliPath, args, dir, send);
      const c = result.code;
      if (c !== 0) {
        finish(c, `The install stopped with code ${c}.${result.error ? ' ' + result.error : ''}`);
        return;
      }
      await okText();
    }
  } catch (err) {
    send(String(err));
    finish(1, `The install stopped: ${String(err)}`);
  } finally {
    if (!finished) { /* finish() or the error path below settles it */ }
  }
});

app.patch('/api/accounts/:id', (req, res) => {
  const account = accounts.update(req.params.id, req.body || {});
  if (!account) return res.status(404).json({ error: 'not found' });
  res.json(account);
});

app.delete('/api/accounts/:id', (req, res) => {
  accounts.remove(req.params.id);
  res.json({ ok: true });
});

app.post('/api/accounts/reorder', (req, res) => {
  accounts.reorder(Array.isArray(req.body?.ids) ? req.body.ids : []);
  res.json(accounts.list());
});

app.post('/api/accounts/:id/login', async (req, res) => {
  res.json(await accounts.login(req.params.id));
});

app.post('/api/accounts/:id/token', (req, res) => {
  const account = accounts.get(req.params.id);
  if (!account) return res.status(404).json({ error: 'not found' });
  accounts.setToken(account, String(req.body?.token || ''));
  res.json({ ok: true, state: account.state });
});

app.post('/api/accounts/:id/test', async (req, res) => {
  res.json(await accounts.test(req.params.id));
});

app.post('/api/accounts/:id/resume', (req, res) => {
  const account = accounts.update(req.params.id, { state: 'ready', resetAt: null, lastError: null });
  res.json(account);
});

app.get('/api/accounts/:id/env', (req, res) => {
  const account = accounts.get(req.params.id);
  if (!account) return res.status(404).json({ error: 'not found' });
  const engineDef = detectEngines().find((e) => e.id === (account.engine || 'claude'));
  res.json({
    configDir: account.configDir,
    engine: account.engine || 'claude',
    hint: engineDef?.login || '',
    hasCredential: accounts.hasCredential(account),
  });
});

// --- animation studio ---------------------------------------------------------
app.post('/api/studio/shots', (req, res) => {
  const shot = vault.createShot(String(req.body?.title || 'New shot'), String(req.body?.styleId || ''));
  res.json(shot);
  emit({ type: 'state' });
});

app.patch('/api/studio/shots/:id', (req, res) => {
  const shot = vault.shot(req.params.id);
  if (!shot) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.title === 'string') shot.title = req.body.title;
  if (typeof req.body?.styleId === 'string') shot.styleId = req.body.styleId;
  if (typeof req.body?.html === 'string') shot.html = req.body.html;
  vault.saveShot(shot);
  res.json(shot);
  emit({ type: 'state' });
});

app.delete('/api/studio/shots/:id', (req, res) => {
  vault.deleteShot(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

app.post('/api/studio/styles', (req, res) => {
  const style = vault.addStyle({
    name: String(req.body?.name || 'My style'),
    note: String(req.body?.note || ''),
    palette: Array.isArray(req.body?.palette) ? (req.body.palette as string[]) : [],
  });
  res.json(style);
  emit({ type: 'state' });
});

// Render a shot to MP4. "local" needs no work here: the browser records it.
app.post('/api/studio/shots/:id/render', (req, res) => {
  const shot = vault.shot(req.params.id);
  if (!shot) return res.status(404).json({ error: 'not found' });
  if (req.body?.where === 'local') {
    shot.renderWhere = 'local';
    shot.renderStatus = 'idle';
    shot.renderMessage = 'Recorded on this device, in this browser. The file is lost if the window or the PC stops.';
    vault.saveShot(shot);
    emit({ type: 'state' });
    return res.json({ ok: true, where: 'local', text: shot.renderMessage });
  }
  const where = 'cloud';
  if (req.body?.where === undefined) return res.json({ config: { ...renderConfig(vault), token: '' } });
  const result = startCloudRender(vault, shot, () => emit({ type: 'state' }));
  res.json({ ok: result.ok, where, text: result.text });
});

// The finished MP4, served from the vault.
app.get('/api/studio/shots/:id/video', (req, res) => {
  const shot = vault.shot(req.params.id);
  if (!shot?.mp4) return res.status(404).json({ error: 'This shot has no video yet.' });
  const file = path.join(vault.root, shot.mp4);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'The video file is gone.' });
  res.setHeader('content-type', 'video/mp4');
  res.setHeader('content-disposition', `inline; filename="${(shot.title || 'shot').replace(/[^\w.-]+/g, '-')}.mp4"`);
  fs.createReadStream(file).pipe(res);
});

app.delete('/api/studio/styles/:id', (req, res) => {
  vault.removeStyle(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

// The studio asks an agent for one shot; the reply becomes the shot's HTML.
app.post('/api/studio/shots/:id/generate', async (req, res) => {
  const shot = vault.shot(req.params.id);
  if (!shot) return res.status(404).json({ error: 'not found' });
  const request = String(req.body?.request || '').trim();
  if (!request) return res.status(400).json({ error: 'Say what the shot should show.' });
  const project = vault.projects[0];
  if (!project) return res.status(400).json({ error: 'Make a project first.' });

  const style = vault.style(String(req.body?.styleId || shot.styleId));
  if (req.body?.styleId) {
    shot.styleId = style.id;
    vault.saveShot(shot);
  }
  // Direction rules, plus the skill that belongs to this look.
  const styleSkill = skillForStyle(style.id);
  const skills = ['animation-direction', 'motion-rules', ...(styleSkill ? [styleSkill] : [])];

  let chat = shot.chatId ? vault.chat(shot.chatId) : undefined;
  if (!chat) {
    chat = vault.createChat(project.id, `Studio · ${shot.title}`, {
      engine: (req.body?.engine || 'claude') as Chat['engine'],
      model: String(req.body?.model || 'sonnet'),
      permission: 'acceptEdits',
      skills,
    });
    chat.studioShotId = shot.id;
    vault.saveChat(chat);
    shot.chatId = chat.id;
    vault.saveShot(shot);
  }
  chat.skills = skills;
  if (req.body?.engine) chat.engine = String(req.body.engine) as Chat['engine'];
  if (req.body?.model) chat.model = String(req.body.model);
  chat.studioShotId = shot.id;
  vault.saveChat(chat);
  const prompt = studioPrompt(style, request, shot.html || undefined);
  res.json({ ok: true, chatId: chat.id, queued: chat.status === 'running' });
  await runner.send(chat.id, prompt);
});

// --- providers (custom OpenAI-compatible models) ------------------------------
app.get('/api/providers', (_req, res) => res.json(vault.providers.map((p) => ({ ...p, hasKey: providerHasKey(p.id) }))));

app.post('/api/providers', (req, res) => {
  const name = String(req.body?.name || '').trim();
  const baseUrl = String(req.body?.baseUrl || '').trim();
  const model = String(req.body?.model || '').trim();
  if (!name || !baseUrl || !model) return res.status(400).json({ error: 'A name, a base URL and a model are needed.' });
  const wire = String(req.body?.wire || '').trim() === 'anthropic' ? 'anthropic' as const : 'openai' as const;
  const provider = { id: newId('prov'), name, kind: 'openai' as const, baseUrl, model, wire, vision: req.body?.vision !== false, hasKey: false, createdAt: now() };
  vault.providers.push(provider);
  vault.saveProviders();
  if (req.body?.apiKey) setProviderKey(provider.id, String(req.body.apiKey));
  res.json({ ...provider, hasKey: Boolean(req.body?.apiKey) });
  emit({ type: 'state' });
});

app.patch('/api/providers/:id', (req, res) => {
  const provider = vault.providers.find((p) => p.id === req.params.id);
  if (!provider) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.name === 'string') provider.name = req.body.name;
  if (typeof req.body?.baseUrl === 'string') provider.baseUrl = req.body.baseUrl;
  if (typeof req.body?.model === 'string') provider.model = req.body.model;
  if (req.body?.wire === 'openai' || req.body?.wire === 'anthropic') provider.wire = req.body.wire;
  if (typeof req.body?.vision === 'boolean') provider.vision = req.body.vision;
  if (typeof req.body?.apiKey === 'string' && req.body.apiKey) setProviderKey(provider.id, req.body.apiKey);
  vault.saveProviders();
  res.json(provider);
  emit({ type: 'state' });
});

app.delete('/api/providers/:id', (req, res) => {
  const id = req.params.id;
  vault.providers = vault.providers.filter((p) => p.id !== id);
  vault.saveProviders();
  // A model that is gone must not be left on a chat. Move that chat back to
  // the normal account stack, so the next turn works.
  for (const chat of vault.chats) {
    if (chat.providerId !== id) continue;
    chat.providerId = null;
    if (chat.engine === 'openai') chat.engine = 'claude';
    vault.saveChat(chat);
  }
  // An account that ran on this model loses its link. It needs a sign-in now,
  // so it stops saying "ready" and failing with a confusing error.
  let freed = 0;
  for (const account of vault.accounts) {
    if (account.providerId !== id) continue;
    account.providerId = null;
    account.plan = 'Free';
    account.state = account.hasToken ? 'ready' : 'needs_login';
    account.lastError = null;
    freed += 1;
  }
  if (freed) vault.saveAccounts();
  const text = freed
    ? `Model removed. ${freed} account${freed === 1 ? '' : 's'} that used it now need${freed === 1 ? 's' : ''} a sign-in, or pick another model.`
    : 'Model removed.';
  res.json({ ok: true, text, freed });
  emit({ type: 'state' });
});

app.post('/api/providers/:id/test', async (req, res) => {
  const provider = vault.providers.find((p) => p.id === req.params.id);
  if (!provider) return res.status(404).json({ error: 'not found' });
  try {
    const { providerKey } = await import('./vault');
    const url = provider.baseUrl.replace(/\/+$/, '');
    const endpoint = url.endsWith('/chat/completions') ? url : `${url}/chat/completions`;
    const key = providerKey(provider.id);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: provider.model, messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 8 }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    res.json({ ok: response.ok, text: `${response.status} ${text.slice(0, 300)}` });
  } catch (err) {
    res.json({ ok: false, text: String(err) });
  }
});

// --- notes --------------------------------------------------------------------
app.post('/api/notes', (req, res) => {
  const note = vault.createNote(String(req.body?.title || 'Note'), String(req.body?.body || ''));
  res.json(note);
  emit({ type: 'state' });
});

app.patch('/api/notes/:id', (req, res) => {
  const note = vault.notes.find((n) => n.id === req.params.id);
  if (!note) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.title === 'string') note.title = req.body.title;
  if (typeof req.body?.body === 'string') note.body = req.body.body;
  vault.saveNote(note);
  res.json(note);
  emit({ type: 'state' });
});

app.delete('/api/notes/:id', (req, res) => {
  vault.deleteNote(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

// --- cards --------------------------------------------------------------------
app.post('/api/cards', (req, res) => {
  const card = vault.createCard(String(req.body?.title || 'Card'), String(req.body?.html || ''));
  res.json(card);
  emit({ type: 'state' });
});

app.get('/api/cards/:id/html', (req, res) => {
  res.type('html').send(vault.cardHtml(req.params.id));
});

app.patch('/api/cards/:id', (req, res) => {
  const card = vault.cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'not found' });
  if (typeof req.body?.title === 'string') card.title = req.body.title;
  if (typeof req.body?.html === 'string') vault.setCardHtml(card, req.body.html);
  else vault.saveCard(card);
  res.json(card);
  emit({ type: 'state' });
});

app.delete('/api/cards/:id', (req, res) => {
  vault.deleteCard(req.params.id);
  res.json({ ok: true });
  emit({ type: 'state' });
});

app.get('/api/cards/:id/data', (req, res) => {
  const card = vault.cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'not found' });
  if (req.query.key) return res.json({ key: String(req.query.key), value: card.data[String(req.query.key)] ?? null });
  res.json(card.data);
});

app.post('/api/cards/:id/data', (req, res) => {
  const card = vault.cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: 'not found' });
  const key = String(req.body?.key || '');
  if (!key) return res.status(400).json({ error: 'a key is needed' });
  card.data[key] = String(req.body?.value ?? '');
  vault.saveCard(card);
  res.json({ ok: true });
});

// --- skills -------------------------------------------------------------------
app.get('/api/skills', (_req, res) => res.json(vault.skills()));
app.get('/api/skills/:name', (req, res) => res.json({ name: req.params.name, body: vault.skillBody(req.params.name) }));
app.post('/api/skills', (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'a name is needed' });
  vault.writeSkill(name, String(req.body?.body || ''));
  res.json({ ok: true, skills: vault.skills() });
  emit({ type: 'state' });
});

// --- terminal / exec ----------------------------------------------------------
app.post('/api/exec', (req, res) => {
  const project = vault.project(String(req.body?.projectId || ''));
  if (!project) return res.status(404).json({ error: 'not found' });
  const cmd = String(req.body?.cmd || '').trim();
  if (!cmd) return res.status(400).json({ error: 'a command is needed' });
  if (cmd.length > 4000) return res.status(400).json({ error: 'command is too long' });
  const runId = newId('run');
  res.json({ runId });

  if (isPhoneRuntime()) {
    emit({ type: 'term', runId, chunk: '\nThis needs a desktop computer. A phone cannot run commands here.\n', done: true, code: -1 });
    return;
  }
  let child: import('node:child_process').ChildProcessWithoutNullStreams | null = null;
  try { child = spawn('bash', ['-lc', cmd], { cwd: project.folder, env: process.env }) as import('node:child_process').ChildProcessWithoutNullStreams; } catch (err) {
    emit({ type: 'term', runId, chunk: `\nCould not start: ${String(err)}\n`, done: true, code: -1 });
    return;
  }
  const push = (chunk: string) => emit({ type: 'term', runId, chunk, done: false });
  child.stdout.on('data', (c: Buffer) => push(c.toString()));
  child.stderr.on('data', (c: Buffer) => push(c.toString()));
  child.on('error', (err) => {
    emit({ type: 'term', runId, chunk: `\n${err.message}\n`, done: true, code: -1 });
  });
  child.on('close', (code) => emit({ type: 'term', runId, chunk: '', done: true, code: code ?? -1 }));
  setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }, 120_000);
});

// --- focuses ------------------------------------------------------------------
app.post('/api/focuses', (req, res) => {
  const focus = {
    id: newId('focus'),
    name: String(req.body?.name || 'Focus'),
    projectId: String(req.body?.projectId || ''),
    canvasId: String(req.body?.canvasId || ''),
    cardIds: Array.isArray(req.body?.cardIds) ? (req.body.cardIds as string[]) : [],
    layout: (req.body?.layout || 'strip') as 'stage' | 'strip' | 'wall',
  };
  vault.focuses.push(focus);
  vault.saveFocuses();
  res.json(focus);
  emit({ type: 'state' });
});

app.delete('/api/focuses/:id', (req, res) => {
  vault.focuses = vault.focuses.filter((f) => f.id !== req.params.id);
  vault.saveFocuses();
  res.json({ ok: true });
  emit({ type: 'state' });
});

// --- timers -------------------------------------------------------------------
setInterval(() => {
  accounts.tick();
  for (const chat of vault.chats) {
    if (!chat.scheduled.length) continue;
    const due = chat.scheduled.filter((s) => s.at <= now());
    if (!due.length) continue;
    chat.scheduled = chat.scheduled.filter((s) => s.at > now());
    vault.saveChat(chat);
    emitChat(chat);
    for (const item of due) void runner.send(chat.id, item.text);
  }
}, 10_000);

setInterval(() => vault.sweepTrash(), 60 * 60 * 1000);

// On a device, sync quietly every minute so work follows you from screen to screen.
let syncBusy = false;
setInterval(() => {
  if (IS_CLOUD || syncBusy) return;
  const s = vault.settings;
  if (!s.syncUrl || !s.syncToken) return;
  syncBusy = true;
  void syncOnce(vault.root, { url: s.syncUrl, deviceToken: s.syncToken, since: s.syncSince || 0 })
    .then((r) => {
      if (r.ok) {
        vault.settings.syncSince = r.since;
        vault.settings.syncLastAt = now();
        vault.saveSettings();
      }
    })
    .catch(() => { /* the next minute tries again */ })
    .finally(() => { syncBusy = false; });
}, 60_000);

// --- relay poller: run agent turns that a phone asked for ----------------------
let relayBusy = false;
setInterval(() => {
  if (IS_CLOUD || relayBusy) return;
  const s = vault.settings;
  if (!s.syncUrl || !s.syncToken) return;
  relayBusy = true;
  void (async () => {
    try {
      const base = s.syncUrl.replace(/\/+$/, '');
      const headers = { 'content-type': 'application/json', 'x-flock-device-token': s.syncToken };
      const res = await fetch(`${base}/api/relay/pending`, { headers, signal: AbortSignal.timeout(15_000) });
      const data = (await res.json().catch(() => ({}))) as { jobs?: { id: string; chatId: string; projectId: string; text: string }[] };
      if (!res.ok) return;
      for (const job of data.jobs || []) {
        const claimRes = await fetch(`${base}/api/relay/claim`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id }), signal: AbortSignal.timeout(15_000) });
        if (!claimRes.ok) continue;
        let ok = false;
        let text = '';
        let error = '';
        try {
          let chat = vault.chat(job.chatId);
          if (!chat) {
            const r = await syncOnce(vault.root, { url: s.syncUrl, deviceToken: s.syncToken, since: 0 });
            if (r.ok) { vault.settings.syncSince = r.since; vault.settings.syncLastAt = now(); vault.saveSettings(); }
            chat = vault.chat(job.chatId);
          }
          if (!chat) throw new Error('That chat is not on this device yet. Sync first.');
          await runner.send(chat.id, job.text);
          const fresh = vault.chat(chat.id);
          const last = [...(fresh?.messages || chat.messages)].reverse().find((m) => m.role === 'assistant' && m.status === 'done');
          text = last?.text || '';
          ok = true;
        } catch (e) {
          ok = false;
          error = String(e);
        }
        try {
          await fetch(`${base}/api/relay/result`, { method: 'POST', headers, body: JSON.stringify({ jobId: job.id, ok, text, error }), signal: AbortSignal.timeout(30_000) });
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    finally { relayBusy = false; }
  })();
}, 5_000);

// --- client -------------------------------------------------------------------
async function start(): Promise<void> {
  if (IS_CLOUD) {
    console.log(`Flock cloud: landing page, sign-in and sync only. No agent runs here. (port ${PORT})`);
    server.listen(PORT, HOST, () => console.log(`Flock cloud on http://${HOST}:${PORT}  (sync only — no vault, no runner)`));
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    // FLOCK_DIST lets the desktop app serve its bundled copy of the UI.
    const dist = process.env.FLOCK_DIST ? path.resolve(process.env.FLOCK_DIST) : path.join(process.cwd(), 'dist');
    if (fs.existsSync(dist)) {
      app.use(express.static(dist));
      app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
    }
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Flock on http://${HOST}:${PORT}  (runner: ${process.env.FLOCK_RUNNER || 'auto'}, vault: ${vault.root})`);
    console.log(`Accounts: ${vault.accounts.length}  Projects: ${vault.projects.length}  Git snapshots: ${hasGit() ? 'on' : 'off (git not found)'}`);
    if (REMOTE_ONLY) console.log(`Remote control link: http://${lanAddress()}:${PORT}/?token=${remoteToken}`);
    void ACCOUNTS_DIR;
    void now;
  });
}

void start();
