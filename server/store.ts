import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// The vault is plain files. This module can also mirror every write into a small
// SQLite database (node:sqlite, no dependencies), so the same work can be read
// from a database when the app runs on a server. Files stay the source of truth.

// Works when this file runs as ESM and inside the desktop CJS bundle.
const require = createRequire(
  typeof __filename === 'string' ? __filename : import.meta.url,
);

interface Statement {
  run: (...args: unknown[]) => unknown;
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
}

interface Database {
  exec: (sql: string) => void;
  prepare: (sql: string) => Statement;
}

let db: Database | null = null;
let mode: 'off' | 'mirror' = 'off';
let writes = 0;

export function storeMode(): 'off' | 'mirror' {
  return mode;
}

export function storeStats(): { mode: string; documents: number; writes: number } {
  if (!db) return { mode, documents: 0, writes };
  try {
    const row = db.prepare('select count(*) as n from documents').get() as { n: number } | undefined;
    return { mode, documents: row?.n ?? 0, writes };
  } catch {
    return { mode, documents: 0, writes };
  }
}

export function initStore(file: string): void {
  if (process.env.FLOCK_STORE !== 'sqlite' && process.env.FLOCK_STORE !== 'both') return;
  try {
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (f: string) => Database };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec('create table if not exists documents (path text primary key, body text not null, updated_at integer not null)');
    mode = 'mirror';
  } catch {
    db = null;
    mode = 'off';
  }
}

export function storeWrite(file: string, body: string): void {
  if (!db) return;
  try {
    db.prepare(
      'insert into documents (path, body, updated_at) values (?, ?, ?) on conflict(path) do update set body = excluded.body, updated_at = excluded.updated_at',
    ).run(file, body, Date.now());
    writes += 1;
  } catch {
    // A mirror must never break a save.
  }
}

export function storeRead(file: string): string | null {
  if (!db) return null;
  try {
    const row = db.prepare('select body from documents where path = ?').get(file) as { body: string } | undefined;
    return row ? row.body : null;
  } catch {
    return null;
  }
}
