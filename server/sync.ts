import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { FLOCK_HOME, newId, now } from './vault';

// The cloud job, and only the cloud job: keep one copy of what you wrote, so a
// chat you started on the desktop opens on the phone. The cloud runs no agent,
// starts no process and holds no key. Keys, tokens and account folders never
// leave the device that owns them.
//
// One account. One password, set with FLOCK_PASSWORD. Devices bring that
// password once and keep a token of their own, so a lost phone can be cut off
// without changing the password everywhere.

export interface SyncDoc {
  /** Workspace-relative path with forward slashes, for example chats/proj_x/chat_y.json. */
  path: string;
  body: string;
  updatedAt: number;
  /** The device that wrote it last. */
  device: string;
}

const DATA_DIR = path.join(FLOCK_HOME, 'sync');
const DOCS = path.join(DATA_DIR, 'docs.json');
const DEVICES = path.join(DATA_DIR, 'devices.json');
const MAX_DOCS = 4000;
const MAX_BODY = 2 * 1024 * 1024;

interface Device { id: string; name: string; token: string; createdAt: number; lastSyncAt: number }

let docs: SyncDoc[] = [];
let devices: Device[] = [];

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

function save(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sort = (a: SyncDoc, b: SyncDoc) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  fs.writeFileSync(DOCS, JSON.stringify(docs.slice().sort(sort)), 'utf8');
  fs.writeFileSync(DEVICES, JSON.stringify(devices), 'utf8');
}

export function mountSync(app: Express): void {
  docs = readJson<SyncDoc[]>(DOCS, []).filter((d) => d && typeof d.path === 'string' && typeof d.body === 'string');
  devices = readJson<Device[]>(DEVICES, []).filter((d) => d && d.token);
  app.post('/api/sync/pair', (req, res) => pair(req, res));
  app.get('/api/sync/changes', (req, res) => changes(req, res));
  app.post('/api/sync/push', (req, res) => push(req, res));
  app.get('/api/sync/devices', (req, res) => {
    if (!passwordOk(req)) return noPassword(res);
    res.json(devices.map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSyncAt: d.lastSyncAt })));
  });
  app.post('/api/sync/devices/:id/revoke', (req, res) => {
    if (!passwordOk(req)) return noPassword(res);
    devices = devices.filter((d) => d.id !== req.params.id);
    save();
    res.json({ ok: true });
  });
}

const password = () => process.env.FLOCK_PASSWORD || '';

function passwordOk(req: Request): boolean {
  const given = String(req.headers['x-flock-password'] || '');
  return Boolean(password()) && given === password();
}

function noPassword(res: Response): Response {
  return res.status(400).json({ error: 'The cloud has no password yet. Set FLOCK_PASSWORD on the host first.' });
}

function deviceOf(req: Request): Device | null {
  const token = String(req.headers['x-flock-device-token'] || '');
  if (!token) return null;
  return devices.find((d) => d.token === token) || null;
}

function pair(req: Request, res: Response): void {
  if (!password()) return void noPassword(res);
  if (!passwordOk(req)) return void res.status(401).json({ error: 'That password is wrong.' });
  const name = String(req.body?.name || 'This device').slice(0, 60) || 'This device';
  const device: Device = { id: newId('dev'), name, token: newId('tok').replace(/[^a-z0-9]/gi, ''), createdAt: now(), lastSyncAt: now() };
  devices.push(device);
  save();
  res.json({ id: device.id, name: device.name, token: device.token });
}

function changes(req: Request, res: Response): void {
  const device = deviceOf(req);
  if (!device) return void res.status(401).json({ error: 'This device is not paired. Pair it again with the account password.' });
  const since = Number(req.query.since || 0) || 0;
  device.lastSyncAt = now();
  save();
  res.json({ now: now(), docs: docs.filter((d) => d.updatedAt > since) });
}

function push(req: Request, res: Response): void {
  const device = deviceOf(req);
  if (!device) return void res.status(401).json({ error: 'This device is not paired. Pair it again with the account password.' });
  const body = req.body || {};
  const incoming = Array.isArray(body.docs) ? (body.docs as SyncDoc[]) : [];
  const rejected: string[] = [];
  for (const doc of incoming) {
    if (!doc || typeof doc.path !== 'string' || typeof doc.body !== 'string') continue;
    // Secrets never travel. A device must not sync a key, a token folder or a render.
    if (doc.path.startsWith('.flock/') || doc.path.includes('.key') || doc.path.includes('token') || doc.path.startsWith('renders/')) {
      rejected.push(doc.path);
      continue;
    }
    if (doc.body.length > MAX_BODY) { rejected.push(doc.path); continue; }
    const stamp = typeof doc.updatedAt === 'number' && doc.updatedAt > 0 ? doc.updatedAt : now();
    const at = docs.findIndex((d) => d.path === doc.path);
    const row: SyncDoc = { path: doc.path, body: doc.body, updatedAt: stamp, device: device.id };
    if (at >= 0) docs[at] = row; else docs.push(row);
  }
  if (docs.length > MAX_DOCS) docs = docs.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_DOCS);
  device.lastSyncAt = now();
  save();
  res.json({ ok: true, accepted: incoming.length - rejected.length, rejected, now: now() });
}

// --- the device side ---------------------------------------------------------
// Everything below runs on your own machine, never on the cloud.

/**
 * The vault files that carry your work, as workspace-relative paths. Account
 * folders, provider keys, tokens and rendered videos stay on the device.
 */
export function vaultSyncFiles(vaultRoot: string): { rel: string; file: string }[] {
  const out: { rel: string; file: string }[] = [];
  const add = (file: string, rel: string) => { try { if (fs.statSync(file).isFile()) out.push({ rel, file }); } catch { /* ignore */ } };
  // Settings and account rows carry a token field. They travel with the token
  // blanked out below, so no device can read another device's key from sync.
  for (const name of ['settings.json', 'providers.json', 'focuses.json', 'styles.json', 'stats.json']) {
    add(path.join(vaultRoot, name), name);
  }
  const walk = (dir: string, base: string) => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, rel);
      else if (e.name.endsWith('.json') || e.name.endsWith('.md') || e.name.endsWith('.html')) out.push({ rel, file: full });
    }
  };
  walk(path.join(vaultRoot, 'projects'), 'projects');
  walk(path.join(vaultRoot, 'notes'), 'notes');
  walk(path.join(vaultRoot, 'cards'), 'cards');
  walk(path.join(vaultRoot, 'skills'), 'skills');
  walk(path.join(vaultRoot, 'shots'), 'shots');
  return out;
}

/** Refuse paths that walk out of the vault, or into a secret. */
export function safeSyncRel(rel: string): string | null {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.startsWith('.flock/') || clean.includes('.key') || clean.includes('token')) return null;
  if (clean.startsWith('renders/')) return null;
  return clean;
}

export interface SyncConfig {
  url: string;
  /** Sent once, at pairing. Never stored. */
  password?: string;
  deviceToken?: string;
  deviceName?: string;
}

/** Pair this device with the cloud. The password is used once and not kept. */
export async function syncPair(config: SyncConfig): Promise<{ ok: boolean; text: string; token?: string }> {
  const base = config.url.replace(/\/+$/, '');
  if (!base) return { ok: false, text: 'Type the cloud address first.' };
  if (!config.password) return { ok: false, text: 'Type your account password. It is sent once to pair this device, and never stored.' };
  try {
    const res = await fetch(`${base}/api/sync/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-flock-password': config.password },
      body: JSON.stringify({ name: config.deviceName || 'This device' }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
    if (!res.ok || !data.token) return { ok: false, text: data.error || `The cloud said no (${res.status}).` };
    return { ok: true, text: 'Paired. This device now syncs with your account.', token: data.token };
  } catch (err) {
    return { ok: false, text: `Could not reach the cloud: ${String(err)}` };
  }
}

/**
 * One round of sync. Pull first, so a chat you wrote on another device lands
 * here, then push what changed here. Newer wins, file by file.
 */
export async function syncOnce(vaultRoot: string, config: SyncConfig & { since: number }): Promise<{ ok: boolean; text: string; pulled: number; pushed: number; since: number }> {
  const base = config.url.replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json', 'x-flock-device-token': config.deviceToken || '' };
  try {
    const res = await fetch(`${base}/api/sync/changes?since=${Math.max(0, Math.floor(config.since))}`, { headers, signal: AbortSignal.timeout(30_000) });
    const data = (await res.json().catch(() => ({}))) as { docs?: SyncDoc[]; now?: number; error?: string };
    if (!res.ok) return { ok: false, text: data.error || `The cloud said no (${res.status}). Pair this device again.`, pulled: 0, pushed: 0, since: config.since };
    let pulled = 0;
    for (const doc of data.docs || []) {
      const rel = safeSyncRel(doc.path);
      if (!rel) continue;
      const file = path.join(vaultRoot, ...rel.split('/'));
      let localAt = 0;
      try { localAt = fs.statSync(file).mtimeMs; } catch { /* new file */ }
      if (doc.updatedAt > localAt) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, doc.body, 'utf8');
        const when = new Date(doc.updatedAt);
        try { fs.utimesSync(file, when, when); } catch { /* ignore */ }
        pulled += 1;
      }
    }
    const mine = vaultSyncFiles(vaultRoot).map((f) => {
      let updatedAt = 0;
      try { updatedAt = fs.statSync(f.file).mtimeMs; } catch { /* ignore */ }
      let body = fs.readFileSync(f.file, 'utf8');
      // Blank the fields that hold keys, so sync carries the shape of the work
      // but never a secret. Each device keeps its own keys, on its own disk.
      if (f.rel === 'settings.json') {
        try { const s = JSON.parse(body) as Record<string, unknown>; s.githubToken = ''; s.syncToken = ''; body = JSON.stringify(s); } catch { /* keep as is */ }
      }
      if (f.rel === 'providers.json') {
        try { body = JSON.stringify((JSON.parse(body) as Record<string, unknown>[]).map((p) => ({ ...p, hasKey: false }))); } catch { /* keep as is */ }
      }
      return { path: f.rel, body, updatedAt: Math.floor(updatedAt) };
    }).filter((d) => d.updatedAt > config.since && d.body.length <= MAX_BODY);
    let pushed = 0;
    if (mine.length) {
      const up = await fetch(`${base}/api/sync/push`, { method: 'POST', headers, body: JSON.stringify({ docs: mine }), signal: AbortSignal.timeout(60_000) });
      const upData = (await up.json().catch(() => ({}))) as { accepted?: number; error?: string };
      if (!up.ok) return { ok: false, text: upData.error || `The cloud said no (${up.status}).`, pulled, pushed: 0, since: config.since };
      pushed = upData.accepted ?? mine.length;
    }
    return { ok: true, text: `Synced. ${pulled} in, ${pushed} out.`, pulled, pushed, since: data.now || now() };
  } catch (err) {
    return { ok: false, text: `Could not reach the cloud: ${String(err)}`, pulled: 0, pushed: 0, since: config.since };
  }
}
