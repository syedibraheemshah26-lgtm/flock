import { safeSpawnSync, isPhoneRuntime } from './engines';
import fs from 'node:fs';
import path from 'node:path';

// Every turn gets a snapshot in a shadow git repo inside the project folder, so
// "undo a turn" can put back every file the agent touched.

const ENV = {
  GIT_AUTHOR_NAME: 'Flock',
  GIT_AUTHOR_EMAIL: 'flock@localhost',
  GIT_COMMITTER_NAME: 'Flock',
  GIT_COMMITTER_EMAIL: 'flock@localhost',
  GIT_TERMINAL_PROMPT: '0',
};

export function hasGit(): boolean {
  if (isPhoneRuntime()) return false;
  return safeSpawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
}

function shadowGitDir(folder: string): string {
  return path.join(folder, '.flock', 'undo.git');
}

function run(folder: string, args: string[], gitDir?: string): { ok: boolean; out: string } {
  const full = gitDir ? ['--git-dir', gitDir, '--work-tree', folder, ...args] : ['-C', folder, ...args];
  const r = safeSpawnSync('git', full, {
    cwd: folder,
    env: { ...process.env, ...ENV },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

export function initShadow(folder: string): string | null {
  if (!hasGit()) return null;
  fs.mkdirSync(folder, { recursive: true });
  const g = shadowGitDir(folder);
  if (!fs.existsSync(g)) {
    fs.mkdirSync(path.dirname(g), { recursive: true });
    try {
      if (safeSpawnSync('git', ['init', '--bare', g], { stdio: 'ignore', timeout: 20_000 }).status !== 0) return null;
    } catch {
      return null;
    }
    fs.mkdirSync(path.join(g, 'info'), { recursive: true });
    fs.writeFileSync(
      path.join(g, 'info', 'exclude'),
      ['node_modules/', '.flock/', 'dist/', 'build/', '.venv/', '__pycache__/', '.next/', '.cache/'].join('\n') + '\n',
    );
  }
  return g;
}

export function snapshot(folder: string, message: string): string | null {
  const g = initShadow(folder);
  if (!g) return null;
  run(folder, ['add', '-A'], g);
  const commit = run(folder, ['commit', '-q', '-m', message, '--allow-empty'], g);
  if (!commit.ok && !/nothing to commit/.test(commit.out)) return null;
  const head = run(folder, ['rev-parse', 'HEAD'], g);
  return head.ok ? head.out.split('\n').pop() || null : null;
}

/**
 * Put the folder back to a snapshot. When the after-turn snapshot is known, the
 * files that turn added are removed first, so nothing new is left behind.
 */
export function restore(folder: string, sha: string, afterSha?: string | null): boolean {
  const g = initShadow(folder);
  if (!g || !sha) return false;
  if (afterSha) {
    for (const file of addedFiles(folder, sha, afterSha)) {
      try { fs.rmSync(path.join(folder, file), { force: true }); } catch { /* ignore */ }
    }
  }
  const res = run(folder, ['read-tree', '-u', '--reset', sha], g);
  // read-tree needs the index to match the tree we jump to
  run(folder, ['add', '-A'], g);
  run(folder, ['commit', '-q', '-m', `undo to ${sha.slice(0, 7)}`], g);
  return res.ok;
}

/** Files that are in the after snapshot but not in the before snapshot. */
export function addedFiles(folder: string, beforeSha: string, afterSha: string): string[] {
  const g = initShadow(folder);
  if (!g) return [];
  const out = run(folder, ['diff-tree', '-r', '--no-commit-id', '--name-status', beforeSha, afterSha], g).out;
  return out
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((parts) => parts[0] === 'A' && Boolean(parts[1]))
    .map((parts) => parts[1]);
}

export function diffStat(folder: string, fromSha: string, toSha: string): string {
  const g = initShadow(folder);
  if (!g) return '';
  return run(folder, ['diff', '--stat', fromSha, toSha], g).out;
}

export function changedFiles(folder: string, sha: string): string[] {
  const g = initShadow(folder);
  if (!g) return [];
  const out = run(folder, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha], g).out;
  return out ? out.split('\n').filter(Boolean) : [];
}

export function isGitRepo(folder: string): boolean {
  if (!hasGit()) return false;
  return run(folder, ['rev-parse', '--is-inside-work-tree']).out.includes('true');
}

export function worktreeAdd(folder: string, dest: string, branch: string): boolean {
  if (!isGitRepo(folder)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = run(folder, ['worktree', 'add', '-b', branch, dest, 'HEAD']);
  return res.ok;
}

export function mergeBranch(folder: string, branch: string): { ok: boolean; out: string } {
  if (!isGitRepo(folder)) return { ok: false, out: 'Project folder is not a git repo.' };
  const res = run(folder, ['merge', '--no-edit', branch]);
  return { ok: res.ok, out: res.out };
}
