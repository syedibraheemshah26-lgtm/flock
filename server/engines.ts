import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { CliEngineId, EngineInfo, PermissionMode } from '../shared/types';

// Agents Flock can drive. Each one is a normal CLI that runs a whole turn from
// one prompt, so the same account stack, undo and failover work for all of them.
// Codex and OpenCode have free allowances on their own plans, which is why they
// sit next to Claude Code.

export interface TurnArgs {
  prompt: string;
  model: string;
  workdir: string;
  permission: PermissionMode;
}

export interface CliEngine {
  id: CliEngineId;
  label: string;
  command: string;
  install: string;
  free: string;
  /** The config folder this account keeps its sign-in in. */
  configDir: (accountDir: string) => string;
  /** Environment for a turn or a sign-in. */
  env: (configDir: string, token: string | null) => NodeJS.ProcessEnv;
  /** The command line, plus the text to write to stdin (empty for an argument). */
  args: (o: TurnArgs) => { args: string[]; stdin: string };
  loginArgs: string[];
  testArgs: () => string[];
  /** Shown in the app: how to sign in by hand. */
  hint: (configDir: string) => string;
  /** How to read the output. */
  parse: 'claude' | 'codex' | 'text';
  /** Models offered in the composer. */
  models: string[];
  defaultModel: string;
}

const HOME = process.env.FLOCK_HOME || path.join(os.homedir(), '.flock');

/** Find a CLI: FLOCK_<NAME>_BIN, then the project, then the PATH. */
export function engineBin(id: CliEngineId): string {
  const custom = process.env[`FLOCK_${id.toUpperCase()}_BIN`];
  if (custom) return custom;
  const names = id === 'claude' ? ['claude'] : id === 'codex' ? ['codex'] : ['opencode'];
  for (const name of names) {
    const local = path.join(process.cwd(), 'node_modules', '.bin', name);
    if (fs.existsSync(local)) return local;
  }
  return id === 'codex' ? 'codex' : id === 'opencode' ? 'opencode' : 'claude';
}

export const ENGINES: Record<CliEngineId, CliEngine> = {
  claude: {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    install: 'npm install -g @anthropic-ai/claude-code',
    free: 'Your Claude plan, with a 5-hour window per account',
    configDir: (dir) => path.join(dir, 'claude'),
    env: (configDir, token) => {
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
      if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
      delete env.CLAUDECODE;
      return env;
    },
    args: ({ prompt, model, permission }) => {
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', model || 'sonnet'];
      if (permission === 'bypass') args.push('--dangerously-skip-permissions');
      else args.push('--permission-mode', permission === 'default' ? 'default' : permission);
      return { args, stdin: prompt };
    },
    loginArgs: ['setup-token'],
    testArgs: () => ['-p', 'Reply with exactly: OK', '--output-format', 'json', '--model', 'haiku'],
    hint: (dir) => `CLAUDE_CONFIG_DIR=${dir} claude setup-token`,
    parse: 'claude',
    models: ['opus', 'sonnet', 'haiku'],
    defaultModel: 'sonnet',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    command: 'codex',
    install: 'npm install -g @openai/codex',
    free: 'ChatGPT plan limits, free allowance on some plans',
    configDir: (dir) => path.join(dir, 'codex'),
    env: (configDir, token) => {
      const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: configDir };
      if (token) env.CODEX_API_KEY = token;
      return env;
    },
    args: ({ prompt, model, workdir, permission }) => {
      const args = ['exec', '--json', '--skip-git-repo-check', '-C', workdir];
      const sandbox = permission === 'plan' || permission === 'default' ? 'read-only'
        : permission === 'acceptEdits' ? 'workspace-write' : 'danger-full-access';
      args.push('--sandbox', sandbox);
      if (model) args.push('-m', model);
      args.push(prompt);
      return { args, stdin: '' };
    },
    loginArgs: ['login'],
    testArgs: () => ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with exactly: OK'],
    hint: (dir) => `CODEX_HOME=${dir} codex login`,
    parse: 'codex',
    models: ['gpt-5-codex', 'gpt-5', 'o4-mini'],
    defaultModel: 'gpt-5-codex',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    install: 'npm install -g opencode-ai',
    free: 'Free daily models (Grok Code, Qwen3 Coder) on the OpenCode plan',
    configDir: (dir) => path.join(dir, 'opencode'),
    env: (configDir) => ({
      ...process.env,
      XDG_DATA_HOME: path.join(configDir, 'data'),
      XDG_CONFIG_HOME: path.join(configDir, 'config'),
      XDG_CACHE_HOME: path.join(configDir, 'cache'),
      XDG_STATE_HOME: path.join(configDir, 'state'),
    }),
    args: ({ prompt, model }) => {
      const args = ['run', '--standalone'];
      if (model && model.includes('/')) args.push('--model', model);
      args.push(prompt);
      return { args, stdin: '' };
    },
    loginArgs: ['auth', 'login'],
    testArgs: () => ['run', '--standalone', 'Reply with exactly: OK'],
    hint: (dir) => `XDG_DATA_HOME=${path.join(dir, 'data')} opencode auth login`,
    parse: 'text',
    models: ['opencode/grok-code', 'opencode/qwen3-coder', 'opencode/kimi-k2'],
    defaultModel: '',
  },
};

export const ENGINE_ORDER: CliEngineId[] = ['claude', 'codex', 'opencode'];

export function engine(id: CliEngineId): CliEngine {
  return ENGINES[id] || ENGINES.claude;
}

function versionOf(bin: string): string {
  try {
    const out = spawnSync(bin, ['--version'], { timeout: 4000, encoding: 'utf8' });
    if (out.error) return '';
    return String(out.stdout || out.stderr || '').trim().split('\n')[0].slice(0, 40);
  } catch {
    return '';
  }
}

let cache: { at: number; list: EngineInfo[] } = { at: 0, list: [] };

export function detectEngines(force = false): EngineInfo[] {
  if (!force && Date.now() - cache.at < 30_000) return cache.list;
  const list = ENGINE_ORDER.map((id) => {
    const e = ENGINES[id];
    const bin = engineBin(id);
    const version = versionOf(bin);
    return {
      id,
      label: e.label,
      command: bin,
      found: Boolean(version),
      version,
      free: e.free,
      install: e.install,
      login: e.hint(path.join(HOME, 'accounts', '<account>', id)),
    };
  });
  cache = { at: Date.now(), list };
  return list;
}

export function engineFound(id: CliEngineId): boolean {
  return detectEngines().find((e) => e.id === id)?.found || false;
}