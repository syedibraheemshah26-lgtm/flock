import type { Express, Request, Response } from 'express';
import { userFromToken } from './auth';

// docs is not exported; re-read from disk instead.
import fs from 'node:fs';
import path from 'node:path';
import { FLOCK_HOME } from './vault';

interface SyncDoc { path: string; body: string; updatedAt: number; device: string; owner?: string }

function readDocs(): SyncDoc[] {
  try {
    const f = path.join(FLOCK_HOME, 'sync', 'docs.json');
    return JSON.parse(fs.readFileSync(f, 'utf8')) as SyncDoc[];
  } catch { return []; }
}

function ownerOf(req: Request): string | null {
  return userFromToken(String(req.headers['x-flock-device-token'] || ''))?.id || null;
}

function docsFor(owner: string): SyncDoc[] {
  return readDocs().filter((d) => !d.owner || d.owner === owner);
}

function docsMap(owner: string): Map<string, string> {
  return new Map(docsFor(owner).map((d) => [d.path, d.body]));
}

function parseJson<T>(body: string): T | null {
  try { return JSON.parse(body) as T; } catch { return null; }
}

export function mountCloudState(app: Express): void {
  app.get('/api/state', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const map = docsMap(owner);

    const defaultSettings = {
      theme: 'dark', uiTheme: 'midnight', skin: 'default', cardOpacity: 1, wallpaper: 'none',
      canvasOnly: false, editor: 'code', reduceMotion: false, githubRepo: '', githubBranch: 'main',
      githubToken: '', renderSeconds: 8, renderFps: 30, renderSize: '1920x1080',
      syncUrl: '', syncToken: '', syncEmail: '', syncDeviceId: '', syncDeviceName: '', syncSince: 0, syncLastAt: 0,
    };
    let settings: Record<string, unknown> = { ...defaultSettings };
    const settingsBody = map.get('settings.json');
    if (settingsBody) { const p = parseJson<Record<string, unknown>>(settingsBody); if (p) settings = { ...defaultSettings, ...p, githubToken: '', syncToken: '' }; }

    const projects: unknown[] = [];
    const canvases: unknown[] = [];
    const chats: unknown[] = [];
    for (const [p, body] of map) {
      if (/^projects\/[^/]+\/project\.json$/.test(p)) {
        const o = parseJson<unknown>(body); if (o) projects.push(o);
      } else if (/^projects\/[^/]+\/canvases\/[^/]+\.json$/.test(p)) {
        const o = parseJson<unknown>(body); if (o) canvases.push(o);
      } else if (/^projects\/[^/]+\/chats\/[^/]+\.json$/.test(p)) {
        const o = parseJson<unknown>(body); if (o) chats.push(o);
      }
    }

    const state = {
      projects,
      canvases,
      chats,
      notes: [],
      cards: [],
      accounts: [],
      providers: [],
      focuses: [],
      skills: [],
      settings,
      stats: [],
      engines: [],
      styles: [],
      shots: [],
      hasGithubToken: false,
      syncPaired: true,
      syncEmail: String(settings.syncEmail || ''),
      syncDeviceId: String(settings.syncDeviceId || ''),
      syncDeviceName: String(settings.syncDeviceName || ''),
      syncLastAt: Number(settings.syncLastAt || 0),
      runner: 'demo',
      version: '0.2.0',
    };
    res.json(state);
  });

  // Minimal read endpoints the UI may call.
  app.get('/api/engines', (_req, res) => res.json([]));
  app.get('/api/accounts', (_req, res) => res.json([]));
  app.get('/api/providers', (_req, res) => res.json([]));
  app.get('/api/skills', (_req, res) => res.json([]));
  app.get('/api/trash', (_req, res) => res.json([]));
  app.get('/api/stats', (_req, res) => res.json([]));
  app.get('/api/search', (_req, res) => res.json([]));

  // Minimal writes so the full UI can create agents and save settings on the phone.
  // These push sync docs; the desktop pulls them on its next sync.
  const newId = (prefix: string) => prefix + '_' + Math.random().toString(36).slice(2, 12);
  const pushDoc = (owner: string, docPath: string, body: string) => {
    const f = path.join(FLOCK_HOME, 'sync', 'docs.json');
    let docs: SyncDoc[] = [];
    try { docs = JSON.parse(fs.readFileSync(f, 'utf8')) as SyncDoc[]; } catch { /* ignore */ }
    const idx = docs.findIndex((d) => d.path === docPath && (!d.owner || d.owner === owner));
    const row: SyncDoc = { path: docPath, body, updatedAt: Date.now(), device: 'cloud', owner };
    if (idx >= 0) docs[idx] = row; else docs.push(row);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(docs), 'utf8');
  };

  app.patch('/api/settings', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const map = docsMap(owner);
    const current = map.get('settings.json');
    let settings: Record<string, unknown> = {};
    if (current) { try { settings = JSON.parse(current) as Record<string, unknown>; } catch { /* ignore */ } }
    const body = req.body || {};
    settings = { ...settings, ...body };
    pushDoc(owner, 'settings.json', JSON.stringify(settings));
    res.json(settings);
  });

  app.post('/api/projects', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const id = newId('proj');
    const project = { id, name: String(req.body?.name || 'Project'), folder: '', createdAt: Date.now(), defaultCanvasId: null, originDeviceId: 'cloud' };
    pushDoc(owner, `projects/${id}/project.json`, JSON.stringify(project));
    res.json(project);
  });

  app.post('/api/chats', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const projectId = String(req.body?.projectId || '');
    const id = newId('chat');
    const chat = { id, projectId, title: String(req.body?.title || 'New agent'), agent: 'claude', engine: String(req.body?.engine || 'demo'), providerId: null, permission: req.body?.permission || 'acceptEdits', model: req.body?.model || '', accountId: null, pinAccount: false, autoSwitch: true, ownCopy: false, worktreePath: null, branch: null, sessionId: '', messages: [], createdAt: Date.now(), updatedAt: Date.now(), queue: [], scheduled: [], bell: false, skills: [], flowTo: null, status: 'idle', isConductor: Boolean(req.body?.isConductor), lastError: null, maxSteps: 40 };
    pushDoc(owner, `projects/${projectId}/chats/${id}.json`, JSON.stringify(chat));
    res.json(chat);
  });

  app.post('/api/canvases', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const id = newId('canv');
    const projectId = String(req.body?.projectId || '');
    const canvas = { id, projectId, name: String(req.body?.name || 'Canvas'), cards: [], wallpaper: 'none', updatedAt: Date.now() };
    pushDoc(owner, `projects/${projectId}/canvases/${id}.json`, JSON.stringify(canvas));
    res.json(canvas);
  });

  app.patch('/api/canvases/:id', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    // Find the doc path for this canvas.
    const docs = readDocs().filter((d) => d.owner === owner);
    const hit = docs.find((d) => d.path.endsWith(`/canvases/${req.params.id}.json`));
    if (!hit) return void res.status(404).json({ error: 'not found' });
    let canvas: Record<string, unknown> = {};
    try { canvas = JSON.parse(hit.body) as Record<string, unknown>; } catch { /* ignore */ }
    if (typeof req.body?.name === 'string') canvas.name = req.body.name;
    if (typeof req.body?.wallpaper === 'string') canvas.wallpaper = req.body.wallpaper;
    if (Array.isArray(req.body?.cards)) canvas.cards = req.body.cards;
    canvas.updatedAt = Date.now();
    pushDoc(owner, hit.path, JSON.stringify(canvas));
    res.json(canvas);
  });

  app.post('/api/notes', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const id = newId('note');
    const note = { id, title: String(req.body?.title || 'Note'), body: String(req.body?.body || ''), updatedAt: Date.now() };
    pushDoc(owner, `notes/${id}.meta.json`, JSON.stringify({ title: note.title, updatedAt: note.updatedAt }));
    pushDoc(owner, `notes/${id}.md`, note.body);
    res.json(note);
  });

  app.post('/api/chats/:id/messages', async (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const text = String(req.body?.text || '');
    const deviceToken = String(req.headers['x-flock-device-token'] || '');
    // Find the chat doc to get projectId.
    const docs = docsFor(owner);
    const hit = docs.find((d) => d.path.endsWith(`/chats/${req.params.id}.json`));
    const chat = hit ? parseJson<{ projectId?: string }>(hit.body) : null;
    const projectId = chat?.projectId || '';
    // Relay to a desktop via the cloud relay store.
    const jobsFile = path.join(FLOCK_HOME, 'relay', 'jobs.json');
    let jobs: { id: string; owner: string; fromDevice: string; chatId: string; projectId: string; text: string; status: string; claimedBy: null; resultText: null; error: null; createdAt: number; updatedAt: number }[] = [];
    try { jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8')); } catch { /* ignore */ }
    const job = { id: newId('job'), owner, fromDevice: deviceToken, chatId: req.params.id, projectId, text, status: 'pending', claimedBy: null, resultText: null, error: null, createdAt: Date.now(), updatedAt: Date.now() };
    jobs.push(job);
    fs.mkdirSync(path.dirname(jobsFile), { recursive: true });
    fs.writeFileSync(jobsFile, JSON.stringify(jobs), 'utf8');
    res.json({ ok: true, queued: true, jobId: job.id });
  });

  app.post('/api/cards', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const id = newId('card');
    const card = { id, title: String(req.body?.title || 'Card'), createdAt: Date.now(), updatedAt: Date.now(), data: {} };
    pushDoc(owner, `cards/${id}.json`, JSON.stringify(card));
    if (req.body?.html) pushDoc(owner, `cards/${id}.html`, String(req.body.html));
    res.json(card);
  });
}
