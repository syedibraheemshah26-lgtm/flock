import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Account, Chat, Usage } from '../shared/types';
import { FLOCK_HOME, newId, now, type Vault } from './vault';
import { engine, engineBin, isPhoneRuntime, PHONE_NO_SPAWN, safeSpawn } from './engines';
import type { CliEngineId } from '../shared/types';

// The account stack: each Claude account keeps its own CLAUDE_CONFIG_DIR, so the
// sign-ins never mix. When a turn hits a usage limit, the account cools down and
// the next ready account carries the chat on.

export const ACCOUNTS_DIR = path.join(FLOCK_HOME, 'accounts');

export class AccountStack {
  constructor(private vault: Vault, private emit: (event: { type: string; [k: string]: unknown }) => void) {}

  list(): Account[] { return this.vault.accounts.slice().sort((a, b) => a.priority - b.priority); }

  get(id: string): Account | undefined { return this.vault.accounts.find((a) => a.id === id); }

  create(input: { label?: string; plan?: string; token?: string; engine?: CliEngineId; providerId?: string | null }): Account {
    const id = newId('acct');
    const engineId: CliEngineId = input.engine || 'claude';
    const configDir = engine(engineId).configDir(path.join(ACCOUNTS_DIR, id));
    fs.mkdirSync(configDir, { recursive: true });
    const sameEngine = this.vault.accounts.filter((a) => a.engine === engineId).length;
    // An account can run on a custom model instead of a paid plan. Such an
    // account needs no sign-in, so it starts ready.
    const providerId = input.providerId || null;
    const account: Account = {
      id,
      label: input.label?.trim() || `${engine(engineId).label} ${sameEngine + 1}`,
      plan: providerId ? 'Custom model' : (input.plan || 'Free'),
      engine: engineId,
      priority: this.vault.accounts.length,
      enabled: true,
      state: providerId ? 'ready' : 'needs_login',
      resetAt: null,
      lastUsedAt: null,
      lastError: null,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      configDir,
      hasToken: false,
      providerId,
    };
    if (input.token) this.setToken(account, input.token);
    this.vault.accounts.push(account);
    this.vault.saveAccounts();
    this.changed();
    return account;
  }

  update(id: string, patch: Partial<Account>): Account | null {
    const a = this.get(id);
    if (!a) return null;
    const allowed: (keyof Account)[] = ['label', 'plan', 'priority', 'enabled', 'state', 'resetAt', 'lastError'];
    for (const k of allowed) {
      if (patch[k] !== undefined) (a as unknown as Record<string, unknown>)[k] = patch[k];
    }
    if (a.state === 'ready') a.resetAt = null;
    if (!a.enabled && a.state === 'ready') a.state = 'paused';
    if (a.enabled && a.state === 'paused') a.state = 'ready';
    this.vault.saveAccounts();
    this.changed();
    return a;
  }

  remove(id: string): void {
    const a = this.get(id);
    if (!a) return;
    this.vault.accounts = this.vault.accounts.filter((x) => x.id !== id);
    for (const chat of this.vault.chats) if (chat.accountId === id) chat.accountId = null;
    this.vault.saveAccounts();
    this.changed();
  }

  reorder(ids: string[]): void {
    ids.forEach((id, i) => {
      const a = this.get(id);
      if (a) a.priority = i;
    });
    this.vault.saveAccounts();
    this.changed();
  }

  tokenPath(a: Account): string { return path.join(a.configDir, 'flock-token'); }

  setToken(a: Account, token: string): void {
    const clean = token.trim().replace(/^["']|["']$/g, '');
    fs.mkdirSync(a.configDir, { recursive: true });
    fs.writeFileSync(this.tokenPath(a), clean, { encoding: 'utf8', mode: 0o600 });
    a.hasToken = clean.length > 0;
    a.state = clean.length > 0 ? 'ready' : 'needs_login';
    a.lastError = null;
    a.resetAt = null;
    this.vault.saveAccounts();
  }

  getToken(a: Account): string | null {
    try {
      const t = fs.readFileSync(this.tokenPath(a), 'utf8').trim();
      return t || null;
    } catch {
      return null;
    }
  }

  hasCredential(a: Account): boolean {
    if (a.providerId) return true;
    if (this.getToken(a)) return true;
    if (a.engine === 'codex') return fs.existsSync(path.join(a.configDir, 'auth.json'));
    if (a.engine === 'opencode') return fs.existsSync(path.join(a.configDir, 'data', 'opencode', 'auth.json'));
    return fs.existsSync(path.join(a.configDir, '.credentials.json'));
  }

  env(a: Account): NodeJS.ProcessEnv {
    return engine(a.engine || 'claude').env(a.configDir, this.getToken(a));
  }

  // --- routing ---------------------------------------------------------------
  ready(): Account[] {
    return this.list().filter((a) => a.enabled && a.state === 'ready');
  }

  /** Ready accounts that belong to one engine. */
  forEngine(engineId: CliEngineId): Account[] {
    return this.list().filter((a) => (a.engine || 'claude') === engineId);
  }

  /** Ordered accounts to try for this chat. First is the preferred one. */
  candidates(chat: Chat, engineId?: CliEngineId): Account[] {
    const want = engineId;
    const ready = this.ready().filter((a) => !want || (a.engine || 'claude') === want);
    const pinnedRaw = chat.accountId ? this.get(chat.accountId) : undefined;
    const pinned = pinnedRaw && (!want || (pinnedRaw.engine || 'claude') === want) ? pinnedRaw : undefined;
    if (chat.pinAccount && pinned && pinned.state === 'ready' && pinned.enabled) return [pinned];
    const out: Account[] = [];
    if (pinned && pinned.state === 'ready' && pinned.enabled) out.push(pinned);
    for (const a of ready) if (!out.some((x) => x.id === a.id)) out.push(a);
    return out;
  }

  /** Do any accounts exist at all? Used to explain "no account ready". */
  diagnose(chat: Chat, engineId: CliEngineId = 'claude'): string {
    const mine = this.forEngine(engineId);
    const label = engine(engineId).label;
    if (mine.length === 0) return `No ${label} account yet. Open Agents and press + Add account: sign in to a plan, or pick one of your own models (no paid account needed).`;
    const ready = this.ready().filter((a) => (a.engine || 'claude') === engineId);
    if (ready.length > 0) return '';
    const cooling = this.list().filter((a) => a.state === 'cooling');
    if (cooling.length) {
      const soonest = cooling.reduce((p, c) => Math.min(p, c.resetAt || Infinity), Infinity);
      return `Every account is cooling down until ${new Date(soonest).toLocaleTimeString()}.`;
    }
    return 'No account is ready. Sign in or unpause one in the Accounts panel.';
  }

  markUsed(a: Account, usage: Usage): void {
    a.lastUsedAt = now();
    a.turns += 1;
    a.inputTokens += usage.inputTokens || 0;
    a.outputTokens += usage.outputTokens || 0;
    a.state = 'ready';
    a.lastError = null;
    this.vault.saveAccounts();
  }

  markLimited(a: Account, error: string, until: number | null): void {
    a.lastError = error.slice(0, 400);
    a.state = 'cooling';
    a.resetAt = until || now() + 45 * 60_000;
    this.vault.saveAccounts();
    this.changed();
  }

  markNeedsLogin(a: Account, error: string): void {
    a.state = 'needs_login';
    a.lastError = error.slice(0, 400);
    this.vault.saveAccounts();
    this.changed();
  }

  /** A cooling account goes back to ready when its window resets. */
  tick(): boolean {
    let changed = false;
    for (const a of this.vault.accounts) {
      if (a.state === 'cooling' && a.resetAt && a.resetAt <= now()) {
        a.state = 'ready';
        a.resetAt = null;
        a.lastError = null;
        changed = true;
      }
    }
    if (changed) {
      this.vault.saveAccounts();
      this.changed();
    }
    return changed;
  }

  changed(): void {
    this.emit({ type: 'state' });
  }

  /** Sign in through the engine's own command, with this account's folder. */
  async login(id: string): Promise<{ ok: boolean; url?: string; text: string }> {
    const a = this.get(id);
    if (!a) return { ok: false, text: 'Unknown account.' };
    if (a.providerId) return { ok: true, text: 'This account uses your own model. There is no sign-in to do.' };
    fs.mkdirSync(a.configDir, { recursive: true });
    const def = engine(a.engine || 'claude');
    if (def.id === 'opencode') {
      // `opencode auth login` is a full screen app: it cannot run here.
      return { ok: false, text: `Run this in a terminal:\n\n${def.hint(a.configDir)}\n\nThen press Test.` };
    }
    if (def.id === 'deepseek') {
      // The harness takes an API key, so there is no link to open.
      return { ok: false, text: `${def.hint(a.configDir)}\n\nFlock keeps the key in this account's folder and hands it to the harness as DEEPSEEK_API_KEY.` };
    }
    if (isPhoneRuntime()) return { ok: false, text: PHONE_NO_SPAWN };
    return new Promise((resolve) => {
      const child = safeSpawn(engineBin(def.id), def.loginArgs, { env: this.env(a), cwd: a.configDir });
      if (!child) { resolve({ ok: false, text: `The ${def.command} command was not found on this machine. ${def.install}` }); return; }
      let out = '';
      let url: string | undefined;
      const onData = (chunk: Buffer) => {
        const text = chunk.toString();
        out += text;
        const m = out.match(/https:\/\/\S+/);
        if (m && !url) {
          url = m[0];
          resolve({ ok: true, url, text: out });
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', () => resolve({ ok: false, text: `The ${def.command} command was not found on this machine. ${def.install}` }));
      child.on('close', () => {
        if (url) return;
        const ok = this.hasCredential(a);
        if (ok) {
          a.state = 'ready';
          a.lastError = null;
          this.vault.saveAccounts();
          this.changed();
        }
        resolve({ ok, url, text: out.slice(-2000) });
      });
      setTimeout(() => {
        if (!url) resolve({ ok: false, text: out.slice(-2000) || 'No sign-in URL yet.' });
      }, 20_000);
    });
  }

  /** One cheap turn to prove the sign-in works. */
  async test(id: string): Promise<{ ok: boolean; text: string }> {
    const a = this.get(id);
    if (!a) return { ok: false, text: 'Unknown account.' };
    if (a.providerId) {
      return { ok: true, text: 'This account has no sign-in to test. Press Test on the model in Custom models.' };
    }
    const def = engine(a.engine || 'claude');
    if (isPhoneRuntime()) return { ok: false, text: PHONE_NO_SPAWN };
    return new Promise((resolve) => {
      const child = safeSpawn(
        engineBin(def.id),
        def.testArgs(),
        { env: this.env(a), cwd: os.tmpdir() },
      );
      if (!child) { resolve({ ok: false, text: `The ${def.command} command was not found. ${def.install}` }); return; }
      let out = '';
      child.stdout.on('data', (c) => (out += c.toString()));
      child.stderr.on('data', (c) => (out += c.toString()));
      child.on('error', () => resolve({ ok: false, text: `The ${def.command} command was not found. ${def.install}` }));
      child.on('close', (code) => {
        const limit = parseLimit(out);
        if (limit.limited) {
          this.markLimited(a, limit.reason, limit.resetAt);
          resolve({ ok: false, text: `Account is limited: ${limit.reason}` });
          return;
        }
        if (code === 0) {
          a.state = 'ready';
          a.lastError = null;
          this.vault.saveAccounts();
          this.changed();
          resolve({ ok: true, text: `${def.label} sign-in works.` });
        } else {
          this.markNeedsLogin(a, out.slice(0, 400));
          resolve({ ok: false, text: out.slice(-500) || `Exit code ${code}` });
        }
      });
    });
  }
}

// --- limit parsing ------------------------------------------------------------

export interface LimitHit {
  limited: boolean;
  reason: string;
  resetAt: number | null;
}

const LIMIT_PATTERNS = [
  /usage limit/i,
  /5[- ]hour limit/i,
  /limit reached/i,
  /credit balance is too low/i,
  /you've (hit|reached) your/i,
  /out of (extra )?usage/i,
  /quota exceeded/i,
  /rate.?limit(ed)?/i,
  /too many requests/i,
  /insufficient (credits|balance)/i,
];

export function parseLimit(text: string): LimitHit {
  const hay = (text || '').slice(0, 4000);
  const hit = LIMIT_PATTERNS.find((re) => re.test(hay));
  if (!hit) return { limited: false, reason: '', resetAt: null };
  const reason = hay.match(/[^\n.]*limit[^\n.]*/i)?.[0]?.trim() || hay.slice(0, 160);
  return { limited: true, reason, resetAt: parseResetTime(hay) };
}

/** Read "resets at 3pm", "try again in 2 hours", "reset 14:30" or an ISO date. */
export function parseResetTime(text: string): number | null {
  const t = text || '';
  const iso = t.match(/\b(20\d{2}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)\b/);
  if (iso) {
    const ms = Date.parse(iso[1].replace(' ', 'T'));
    if (!Number.isNaN(ms)) return ms;
  }
  const window = t.match(/(?:reset[s]?|try again|available again|back)[^\n]{0,60}/i)?.[0] || t;

  let ms = 0;
  const hours = window.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i);
  const mins = window.match(/(\d+)\s*(?:minutes?|mins?|m)\b(?!o)/i);
  if (hours) ms += Number(hours[1]) * 3_600_000;
  if (mins) ms += Number(mins[1]) * 60_000;
  if (ms > 0) return now() + ms;

  const clock = window.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (clock) {
    let h = Number(clock[1]) % 12;
    if (/pm/i.test(clock[3])) h += 12;
    const d = new Date();
    d.setHours(h, Number(clock[2] || 0), 0, 0);
    if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const h24 = window.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (h24) {
    const d = new Date();
    d.setHours(Number(h24[1]), Number(h24[2]), 0, 0);
    if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}
