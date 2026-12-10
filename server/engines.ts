import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(
  typeof __filename === 'string' ? __filename : import.meta.url,
);
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { CliEngineId, EngineInfo, PermissionMode } from '../shared/types';
import { providerModel, type TurnProvider, writeCodexProvider, writeDeepseekProvider, writeOpencodeProvider } from './brain';

// Agents Flock can drive. Each one is a normal CLI that runs a whole turn from
// one prompt, so the same account stack, undo and failover work for all of them.
// Codex and OpenCode have free allowances on their own plans, which is why they
// sit next to Claude Code.

export interface TurnArgs {
  prompt: string;
  model: string;
  workdir: string;
  permission: PermissionMode;
  /** The account folder: some engines keep their own settings here. */
  configDir: string;
  /** A custom OpenAI-compatible endpoint as the brain, when one is chosen. */
  provider?: TurnProvider | null;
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
  args: (o: TurnArgs) => { args: string[]; stdin: string; env?: NodeJS.ProcessEnv };
  loginArgs: string[];
  testArgs: () => string[];
  /** Shown in the app: how to sign in by hand. */
  hint: (configDir: string) => string;
  /** How to read the output. */
  parse: 'claude' | 'codex' | 'text';
  /** Models offered in the composer. */
  models: string[];
  defaultModel: string;
  /** Packages for the Install button. Empty means: no one-click install. */
  packages: string[];
  /** A short warning next to the Install button. */
  note: string;
}

const HOME = process.env.FLOCK_HOME || path.join(os.homedir(), '.flock');

/** Where engine packages get installed. On a phone this is the app's own folder; on a desktop it is the project folder. */
export function installDir(): string {
  return process.env.FLOCK_INSTALL_DIR || process.cwd();
}

/** Find a CLI: FLOCK_<NAME>_BIN, then the project, then the PATH. */
export function engineBin(id: CliEngineId): string {
  const custom = process.env[`FLOCK_${id.toUpperCase()}_BIN`];
  if (custom) return custom;
  const names = id === 'claude' ? ['claude'] : id === 'codex' ? ['codex'] : id === 'deepseek' ? ['dsh'] : ['opencode'];
  for (const name of names) {
    const local = path.join(installDir(), 'node_modules', '.bin', name);
    if (fs.existsSync(local)) return local;
  }
  return names[0];
}

/**
 * DeepSeek Harness picks its model from the profile config, not from a flag, so
 * a small overlay file carries the model the chat asked for. The overlay is
 * written only when the model changes.
 */
export function modelPatch(configDir: string, model: string): string | null {
  if (!model) return null;
  const file = path.join(configDir, 'flock-model.yml');
  const body = `# Written by Flock: the model this account uses.\n- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: ${model}\n`;
  try {
    fs.mkdirSync(configDir, { recursive: true });
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== body) fs.writeFileSync(file, body, 'utf8');
    return file;
  } catch {
    return null;
  }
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
    args: ({ prompt, model, permission, provider }) => {
      // A custom endpoint arrives through the environment, not through flags.
      const chosen = provider ? providerModel('claude', provider) : model || 'sonnet';
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', chosen];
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
    packages: ['@anthropic-ai/claude-code'],
    note: '',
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
    args: ({ prompt, model, workdir, permission, provider, configDir }) => {
      const args = ['exec', '--json', '--skip-git-repo-check', '-C', workdir];
      const sandbox = permission === 'plan' || permission === 'default' ? 'read-only'
        : permission === 'acceptEdits' ? 'workspace-write' : 'danger-full-access';
      args.push('--sandbox', sandbox);
      const chosen = provider ? providerModel('codex', provider) : model;
      if (chosen) args.push('-m', chosen);
      args.push(prompt);
      if (provider) writeCodexProvider(configDir, provider);
      return { args, stdin: '' };
    },
    loginArgs: ['login'],
    testArgs: () => ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with exactly: OK'],
    hint: (dir) => `CODEX_HOME=${dir} codex login`,
    parse: 'codex',
    models: ['gpt-5-codex', 'gpt-5', 'o4-mini'],
    defaultModel: 'gpt-5-codex',
    packages: ['@openai/codex'],
    note: '',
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
    args: ({ prompt, model, provider, configDir }) => {
      const args = ['run', '--standalone'];
      const chosen = provider ? providerModel('opencode', provider) : model;
      if (chosen) args.push('--model', chosen);
      args.push(prompt);
      if (provider) writeOpencodeProvider(path.join(configDir, 'config'), provider);
      return { args, stdin: '' };
    },
    loginArgs: ['auth', 'login'],
    testArgs: () => ['run', '--standalone', 'Reply with exactly: OK'],
    hint: (dir) => `XDG_DATA_HOME=${path.join(dir, 'data')} opencode auth login`,
    parse: 'text',
    models: ['opencode/grok-code', 'opencode/qwen3-coder', 'opencode/kimi-k2'],
    defaultModel: '',
    packages: ['opencode-ai'],
    note: 'The free daily models need an OpenCode sign-in.',
  },
  // DeepSeek Harness: an agent CLI from DeepSeek. It runs a whole turn in one
  // shot with `dsh headless`, and it takes your own DeepSeek API key.
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek Harness',
    command: 'dsh',
    install: 'npm install -g @deepseek-ai/dsh',
    free: 'Your own DeepSeek API key, paid per token',
    configDir: (dir) => path.join(dir, 'deepseek'),
    env: (configDir, token) => {
      const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: configDir };
      if (token) env.DEEPSEEK_API_KEY = token;
      return env;
    },
    args: ({ prompt, model, permission, configDir, provider }) => {
      // --patch must follow the profile name, and the harness reads options in
      // order, so the overlay goes first.
      const args = ['headless'];
      const patch = provider ? writeDeepseekProvider(configDir, provider) : modelPatch(configDir, model);
      if (patch) args.push('--patch', patch);
      // Headless asks before it writes, so a turn would wait forever. "never" ends that.
      args.push('--approval-policy', 'never');
      args.push('--permission-mode', permission === 'plan' || permission === 'default' ? 'read-only' : 'workspace-write');
      args.push(prompt);
      return { args, stdin: '' };
    },
    loginArgs: ['--version'],
    testArgs: () => ['headless', '--approval-policy', 'never', '--permission-mode', 'read-only', 'Reply with exactly: OK'],
    hint: () => 'The harness signs in with an API key. Paste the key into this account, then press Test.',
    parse: 'text',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    defaultModel: 'deepseek-flash',
    packages: ['@deepseek-ai/dsh'],
    note: 'Needs Node.js 24.9 or newer. The harness is a developer preview, so expect changes.',
  },
};

export const ENGINE_ORDER: CliEngineId[] = ['claude', 'codex', 'opencode', 'deepseek'];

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
      packages: e.packages,
      note: e.note,
    };
  });
  cache = { at: Date.now(), list };
  return list;
}

export function engineFound(id: CliEngineId): boolean {
  return detectEngines().find((e) => e.id === id)?.found || false;
}

export function findNpmCli(): string | null {
  const candidates = [
    process.env.FLOCK_NPM_CLI,
    path.join(installDir(), 'npm', 'bin', 'npm-cli.js'),
    path.join(installDir(), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return null;
}

export function hasNpmBinary(): boolean {
  try {
    const out = spawnSync('npm', ['--version'], { timeout: 3000, encoding: 'utf8' });
    return !out.error;
  } catch {
    return false;
  }
}

/** Run npm in-process (needed on phones, where child_process is unavailable). */
export function runNpmInProcess(cliPath: string, args: string[], cwd: string, onLine: (line: string) => void): Promise<{ code: number; error?: string }> {
  return new Promise((resolve) => {
    const prevCwd = process.cwd();
    const prevArgv = process.argv.slice();
    const prevExit = process.exit;
    let resolved = false;
    let restoreOut = () => {};
    let restoreErr = () => {};
    const done = (code: number, error?: string) => {
      if (resolved) return;
      resolved = true;
      process.exit = prevExit;
      process.argv = prevArgv;
      try { process.chdir(prevCwd); } catch { /* ignore */ }
      restoreOut();
      restoreErr();
      resolve({ code, error });
    };
    try { process.chdir(cwd); } catch { /* ignore */ }
    process.argv = ['node', cliPath, ...args];
    const patch = (stream: NodeJS.WriteStream) => {
      const orig = stream.write.bind(stream);
      let buf = '';
      stream.write = ((chunk: any, enc?: any, cb?: any) => {
        buf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(enc || 'utf8');
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) onLine(line);
        }
        if (cb) cb();
        return true;
      }) as typeof stream.write;
      return () => { stream.write = orig; if (buf.trim()) onLine(buf); };
    };
    restoreOut = patch(process.stdout);
    restoreErr = patch(process.stderr);
    process.exit = ((code?: number) => { process.exitCode = code || process.exitCode; }) as typeof process.exit;
    let ret: any;
    try {
      const cliModulePath = path.join(path.dirname(cliPath), '..', 'lib', 'cli.js');
      try { delete require.cache[require.resolve(cliModulePath)]; } catch { /* ignore */ }
      const cliFn = require(cliModulePath);
      ret = cliFn(process);
    } catch (e: any) {
      done(1, e && e.message);
      return;
    }
    const finalize = () => {
      if (resolved) return;
      try { (process as any).emit('exit', process.exitCode || 0); } catch { /* ignore */ }
      done(Number(process.exitCode) || 0);
    };
    if (ret && typeof ret.then === 'function') {
      ret.then(finalize, (e: any) => done(1, e && e.message));
    } else {
      finalize();
    }
  });
}