import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { FLOCK_HOME, newId, now } from './vault';

// Accounts for the cloud. One email, one password, hashed with scrypt and a
// random salt. The password itself is never stored, and never sent back out.
//
// A device signs in here once, gets a token of its own, and uses that token to
// sync. Lose a phone? Revoke its token. Change the password? Every token dies.

const DATA_DIR = path.join(FLOCK_HOME, 'auth');
const USERS = path.join(DATA_DIR, 'users.json');

export interface User {
  id: string;
  email: string;
  salt: string;
  hash: string;
  createdAt: number;
  lastLoginAt: number;
}

interface DeviceToken {
  token: string;
  userId: string;
  name: string;
  createdAt: number;
  lastSyncAt: number;
}

let users: User[] = [];
let tokens: DeviceToken[] = [];

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}

function save(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(USERS, JSON.stringify({ users, tokens }), 'utf8');
}

export function mountAuth(app: Express): void {
  const data = readJson<{ users: User[]; tokens: DeviceToken[] }>(USERS, { users: [], tokens: [] });
  users = (data.users || []).filter((u) => u && u.email && u.hash);
  tokens = (data.tokens || []).filter((t) => t && t.token && t.userId);

  app.post('/api/auth/signup', (req, res) => signup(req, res));
  app.post('/api/auth/signin', (req, res) => signin(req, res));
  app.post('/api/auth/signout', (req, res) => signout(req, res));
  app.get('/api/auth/me', (req, res) => me(req, res));
  app.post('/api/auth/devices', (req, res) => listDevices(req, res));
  app.post('/api/auth/devices/revoke', (req, res) => revoke(req, res));
}

/** The account a request belongs to, from its device token. */
export function userFromToken(token: string): User | null {
  if (!token) return null;
  const row = tokens.find((t) => t.token === token);
  if (!row) return null;
  return users.find((u) => u.id === row.userId) || null;
}

export function touchToken(token: string): void {
  const row = tokens.find((t) => t.token === token);
  if (!row) return;
  row.lastSyncAt = now();
  save();
}

export function hasAccount(): boolean { return users.length > 0; }

const normEmail = (v: unknown) => String(v || '').trim().toLowerCase();
const goodEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function makeToken(user: User, name: string): string {
  const token = crypto.randomBytes(24).toString('hex');
  tokens.push({ token, userId: user.id, name: (name || 'This device').slice(0, 60) || 'This device', createdAt: now(), lastSyncAt: now() });
  return token;
}

function publicUser(u: User): { id: string; email: string } {
  return { id: u.id, email: u.email };
}

function signup(req: Request, res: Response): void {
  const email = normEmail(req.body?.email);
  const password = String(req.body?.password || '');
  if (!goodEmail(email)) return void res.status(400).json({ error: 'Type a real email address.' });
  if (password.length < 8) return void res.status(400).json({ error: 'Use at least 8 characters for the password.' });
  if (users.some((u) => u.email === email)) return void res.status(409).json({ error: 'That email already has an account. Sign in instead.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const user: User = { id: newId('usr'), email, salt, hash: hashPassword(password, salt), createdAt: now(), lastLoginAt: now() };
  users.push(user);
  const token = makeToken(user, String(req.body?.name || 'This device'));
  save();
  res.json({ ok: true, user: publicUser(user), token });
}

function signin(req: Request, res: Response): void {
  const email = normEmail(req.body?.email);
  const password = String(req.body?.password || '');
  const user = users.find((u) => u.email === email);
  // Same words either way, so no one can test which emails exist.
  if (!user) return void res.status(401).json({ error: 'Email or password is wrong.' });
  const given = Buffer.from(hashPassword(password, user.salt), 'hex');
  const want = Buffer.from(user.hash, 'hex');
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    return void res.status(401).json({ error: 'Email or password is wrong.' });
  }
  user.lastLoginAt = now();
  const token = makeToken(user, String(req.body?.name || 'This device'));
  save();
  res.json({ ok: true, user: publicUser(user), token });
}

function signout(req: Request, res: Response): void {
  const token = String(req.headers['x-flock-device-token'] || req.body?.token || '');
  tokens = tokens.filter((t) => t.token !== token);
  save();
  res.json({ ok: true });
}

function me(req: Request, res: Response): void {
  const token = String(req.headers['x-flock-device-token'] || '');
  const user = userFromToken(token);
  if (!user) return void res.status(401).json({ error: 'Not signed in on this device.' });
  res.json({ user: publicUser(user) });
}

function listDevices(req: Request, res: Response): void {
  const user = userFromToken(String(req.headers['x-flock-device-token'] || ''));
  if (!user) return void res.status(401).json({ error: 'Not signed in on this device.' });
  res.json(tokens.filter((t) => t.userId === user.id).map((t) => ({
    token: t.token, name: t.name, createdAt: t.createdAt, lastSyncAt: t.lastSyncAt, current: t.token === String(req.headers['x-flock-device-token'] || ''),
  })));
}

function revoke(req: Request, res: Response): void {
  const user = userFromToken(String(req.headers['x-flock-device-token'] || ''));
  if (!user) return void res.status(401).json({ error: 'Not signed in on this device.' });
  const target = String(req.body?.token || '');
  const keep = String(req.headers['x-flock-device-token'] || '');
  tokens = tokens.filter((t) => !(t.userId === user.id && t.token === target && t.token !== keep));
  save();
  res.json({ ok: true });
}
