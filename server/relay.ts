import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { FLOCK_HOME, newId, now } from './vault';
import { touchToken, userFromToken } from './auth';

const DATA_DIR = path.join(FLOCK_HOME, 'relay');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const MAX_JOBS = 500;
const TTL_MS = 24 * 60 * 60 * 1000;

interface Job {
  id: string;
  owner: string;
  fromDevice: string;
  chatId: string;
  projectId: string;
  text: string;
  status: 'pending' | 'claimed' | 'done' | 'failed';
  claimedBy: string | null;
  resultText: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

let jobs: Job[] = [];

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

function save(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs), 'utf8');
}

function ownerOf(req: Request): string | null {
  return userFromToken(String(req.headers['x-flock-device-token'] || ''))?.id || null;
}

function cleanup(): void {
  const cutoff = now() - TTL_MS;
  jobs = jobs.filter((j) => j.updatedAt >= cutoff);
  if (jobs.length > MAX_JOBS) {
    jobs = jobs.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_JOBS);
  }
}

export function mountRelay(app: Express): void {
  jobs = readJson<Job[]>(JOBS_FILE, []).filter((j) => j && j.id && j.owner);
  cleanup();

  app.post('/api/relay/send', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    touchToken(String(req.headers['x-flock-device-token'] || ''));
    const text = String(req.body?.text || '').trim();
    const chatId = String(req.body?.chatId || '');
    const projectId = String(req.body?.projectId || '');
    if (!text) return void res.status(400).json({ error: 'Type a message.' });
    if (!chatId) return void res.status(400).json({ error: 'A chat is needed.' });
    const job: Job = {
      id: newId('job'),
      owner,
      fromDevice: String(req.body?.deviceId || ''),
      chatId,
      projectId,
      text,
      status: 'pending',
      claimedBy: null,
      resultText: null,
      error: null,
      createdAt: now(),
      updatedAt: now(),
    };
    jobs.push(job);
    cleanup();
    save();
    res.json({ ok: true, jobId: job.id });
  });

  app.get('/api/relay/pending', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    touchToken(String(req.headers['x-flock-device-token'] || ''));
    const caller = String(req.headers['x-flock-device-token'] || '');
    // A device sees jobs it did not send, that are still pending.
    const pending = jobs.filter((j) => j.owner === owner && j.status === 'pending' && j.fromDevice !== caller);
    res.json({ jobs: pending.map((j) => ({ id: j.id, chatId: j.chatId, projectId: j.projectId, text: j.text, createdAt: j.createdAt })) });
  });

  app.post('/api/relay/claim', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const jobId = String(req.body?.jobId || '');
    const job = jobs.find((j) => j.id === jobId && j.owner === owner);
    if (!job) return void res.status(404).json({ error: 'No such job.' });
    const caller = String(req.headers['x-flock-device-token'] || '');
    if (job.status === 'pending') {
      job.status = 'claimed';
      job.claimedBy = caller;
      job.updatedAt = now();
      save();
    } else if (job.claimedBy !== caller) {
      return void res.status(409).json({ error: 'Already taken.' });
    }
    res.json({ ok: true });
  });

  app.post('/api/relay/result', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const jobId = String(req.body?.jobId || '');
    const job = jobs.find((j) => j.id === jobId && j.owner === owner);
    if (!job) return void res.status(404).json({ error: 'No such job.' });
    const ok = Boolean(req.body?.ok);
    job.status = ok ? 'done' : 'failed';
    job.resultText = req.body?.text != null ? String(req.body.text) : null;
    job.error = req.body?.error != null ? String(req.body.error) : null;
    job.updatedAt = now();
    save();
    res.json({ ok: true });
  });

  app.get('/api/relay/result/:id', (req, res) => {
    const owner = ownerOf(req);
    if (!owner) return void res.status(401).json({ error: 'Sign in first.' });
    const job = jobs.find((j) => j.id === String(req.params.id) && j.owner === owner);
    if (!job) return void res.status(404).json({ error: 'No such job.' });
    res.json({ id: job.id, status: job.status, text: job.resultText, error: job.error });
  });
}