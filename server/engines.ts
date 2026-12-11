import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(
  typeof __filename === 'string' ? __filename : import.meta.url,
);
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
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

/**
 * Where engine packages get installed and found. The fixed shared folder wins:
 * FLOCK_RUNTIME_DIR (Termux sets $HOME/.flock/engines; the phone app sets
 * <app files>/.flock/engines). It survives cwd changes and app updates, so an
 * engine installed once is detected on every later start, in Termux and in
 * the downloaded app alike.
 */
export function installDir(): string {
  return process.env.FLOCK_RUNTIME_DIR || process.env.FLOCK_INSTALL_DIR || process.cwd();
}

/** Every folder that may hold installed engines, best first. */
export function runtimeDirs(): string[] {
  const dirs = [
    process.env.FLOCK_RUNTIME_DIR,
    path.join(HOME, 'engines'),
    process.env.FLOCK_INSTALL_DIR,
    process.cwd(),
    process.env.FLOCK_HOME ? path.join(process.env.FLOCK_HOME, 'engines') : '',
    process.env.PREFIX ? path.join(process.env.PREFIX, 'lib', 'node_modules') : '',
    '/sdcard/Flock/engines',
  ].filter(Boolean) as string[];
  return [...new Set(dirs)];
}

/**
 * True inside the phone app. The phone build sets FLOCK_INSTALL_DIR (and the
 * workflow writes FLOCK_PHONE=1 into main.js); the desktop app never does, so
 * this is a safe phone check. On a phone, child_process is unavailable in
 * nodejs-mobile, so anything that spawns a process must be skipped or it can
 * kill the whole embedded server.
 */
export function isPhoneRuntime(): boolean {
  if (process.env.FLOCK_DESKTOP === '1') return false;
  return process.env.FLOCK_PHONE === '1' || Boolean(process.env.FLOCK_INSTALL_DIR);
}

/**
 * True in Termux. Android has no glibc, so Claude Code 2.1.113 and later (a
 * native glibc binary) cannot start there. Flock installs 2.1.112, the last
 * release that is plain JavaScript.
 */
export function isTermux(): boolean {
  if (process.platform === 'android') return true;
  if (process.env.TERMUX_VERSION) return true;
  if ((process.env.PREFIX || '').includes('com.termux')) return true;
  try { return fs.existsSync('/data/data/com.termux/files/usr'); } catch { return false; }
}

/** The Claude Code version that still runs in Termux. */
export const CLAUDE_TERMUX_VERSION = '2.1.112';

export const PHONE_NO_SPAWN = 'This needs a desktop computer. Phones cannot run this command here, so Flock skipped it instead of closing the app.';

/** spawnSync that never runs on a phone and never throws. */
export function safeSpawnSync(cmd: string, args: string[], opts?: Record<string, unknown>):
  { status: number | null; stdout: string; stderr: string; error?: Error } {
  if (isPhoneRuntime()) return { status: 1, stdout: '', stderr: '', error: new Error(PHONE_NO_SPAWN) };
  try {
    const r: any = spawnSync(cmd, args, opts as never);
    return { status: r.status ?? 1, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error };
  } catch (e: any) {
    return { status: 1, stdout: '', stderr: '', error: e };
  }
}

/** spawn that returns null on a phone or when the process cannot start. Never throws. */
export function safeSpawn(cmd: string, args: string[], opts?: Record<string, unknown>): import('node:child_process').ChildProcessWithoutNullStreams | null {
  if (isPhoneRuntime()) return null;
  try { return spawn(cmd, args, opts as never) as import('node:child_process').ChildProcessWithoutNullStreams; } catch { return null; }
}

const ENGINE_PACKAGES: Record<CliEngineId, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  opencode: 'opencode-ai',
  deepseek: '@deepseek-ai/dsh',
};

/** The locally installed CLI path in any runtime folder, or null. */
export function localEngineBin(id: CliEngineId): string | null {
  const name = id === 'claude' ? 'claude' : id === 'codex' ? 'codex' : id === 'deepseek' ? 'dsh' : 'opencode';
  for (const dir of runtimeDirs()) {
    const local = path.join(dir, 'node_modules', '.bin', name);
    try { if (fs.existsSync(local)) return local; } catch { /* ignore */ }
  }
  return null;
}

/** Version of a locally installed engine, read from its package.json (no spawn). */
function localEngineVersion(id: CliEngineId): string {
  for (const dir of runtimeDirs()) {
    try {
      const pkg = path.join(dir, 'node_modules', ...ENGINE_PACKAGES[id].split('/'), 'package.json');
      const data = JSON.parse(fs.readFileSync(pkg, 'utf8')) as { version?: string };
      if (data.version) return data.version;
    } catch { /* try the next folder */ }
  }
  return '';
}

/** Find a CLI: FLOCK_<NAME>_BIN, then any runtime folder, then the PATH name. */
export function engineBin(id: CliEngineId): string {
  const custom = process.env[`FLOCK_${id.toUpperCase()}_BIN`];
  if (custom) return custom;
  const local = localEngineBin(id);
  if (local) return local;
  return id === 'claude' ? 'claude' : id === 'codex' ? 'codex' : id === 'deepseek' ? 'dsh' : 'opencode';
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
    free: 'Claude plan with a 5-hour window per account — or your own custom model, no paid account needed',
    configDir: (dir) => path.join(dir, 'claude'),
    env: (configDir, token) => {
      const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_CONFIG_DIR: configDir };
      if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
      // Termux installs the last JavaScript release. Pin it: an update would
      // pull the glibc binary and the CLI would stop starting.
      if (isTermux()) env.DISABLE_AUTOUPDATER = '1';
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

/**
 * Ask a CLI for its version. A failed start prints a message on stderr (for
 * example "Error: claude native binary not installed"); that message is kept
 * apart as `issue` and is never shown as a version. A broken program still
 * counts as installed, so the app can offer a reinstall instead of hiding the
 * button.
 */
function versionOf(bin: string): { version: string; issue: string } {
  // On a phone there is no child_process: spawning here is what made the app
  // die. Read the version from the installed package instead.
  if (isPhoneRuntime()) return { version: '', issue: '' };
  try {
    const out = safeSpawnSync(bin, ['--version'], { timeout: 6000, encoding: 'utf8' });
    if (out.error) return { version: '', issue: '' };
    const stdout = String(out.stdout || '').trim();
    const stderr = String(out.stderr || '').trim();
    const firstOut = stdout.split('\n')[0].trim();
    const firstErr = stderr.split('\n')[0].trim();
    // A real --version line is short text ("2.1.341 (Claude Code)"). Some CLIs
    // print a whole JSON event instead; never show that in the UI badge.
    if (out.status === 0 && firstOut) {
      if (firstOut.startsWith('{') || firstOut.startsWith('[')) return { version: 'installed', issue: '' };
      return { version: firstOut.slice(0, 40), issue: '' };
    }
    // Some CLIs answer on stderr with a good exit code.
    if (out.status === 0 && /\d+\.\d+/.test(firstErr)) return { version: firstErr.slice(0, 40), issue: '' };
    const issue = (firstErr || firstOut).replace(/^error:\s*/i, '').slice(0, 200);
    return { version: '', issue };
  } catch {
    return { version: '', issue: '' };
  }
}

let cache: { at: number; list: EngineInfo[] } = { at: 0, list: [] };

export function detectEngines(force = false): EngineInfo[] {
  if (!force && Date.now() - cache.at < 30_000) return cache.list;
  const phone = isPhoneRuntime();
  const list = ENGINE_ORDER.map((id) => {
    const e = ENGINES[id];
    const bin = engineBin(id);
    // An engine counts as installed when its files sit in the shared folder,
    // even when --version cannot run (phone) or answers nothing. This is
    // what makes a Termux install show up in the downloaded app later.
    const localVersion = localEngineVersion(id);
    const check = phone ? { version: '', issue: '', asked: false } : { ...versionOf(bin), asked: true };
    const version = phone ? localVersion : check.version || localVersion;
    const issue = check.asked && !check.version && localEngineBin(id) ? check.issue : '';
    const found = phone ? Boolean(localEngineBin(id) || localVersion) : Boolean(version || localEngineBin(id));
    // Say plainly what this device can run. The client shows it in the card.
    const advice = id === 'claude' && isTermux() && !phone
      ? `Android has no build of Claude Code 2.1.113 or later. Flock installs ${CLAUDE_TERMUX_VERSION}, the last version that runs in Termux, and turns off its auto-update.`
      : '';
    return {
      id,
      label: e.label,
      command: bin,
      found,
      version,
      issue,
      free: e.free,
      install: e.install,
      login: e.hint(path.join(HOME, 'accounts', '<account>', id)),
      packages: e.packages,
      note: e.note,
      advice,
    };
  });
  cache = { at: Date.now(), list };
  return list;
}

export function engineFound(id: CliEngineId): boolean {
  return detectEngines().find((e) => e.id === id)?.found || false;
}

export function findNpmCli(): string | null {
  const prefix = process.env.PREFIX || '';
  const candidates = [
    process.env.FLOCK_NPM_CLI,
    process.env.FLOCK_INSTALL_DIR ? path.join(process.env.FLOCK_INSTALL_DIR, 'npm', 'bin', 'npm-cli.js') : '',
    path.join(installDir(), 'npm', 'bin', 'npm-cli.js'),
    path.join(installDir(), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(process.cwd(), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    prefix ? path.join(prefix, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js') : '',
    '/data/data/com.termux/files/usr/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return null;
}

export function hasNpmBinary(): boolean {
  // On a phone there is no child_process, so an npm binary can never run.
  // Always use the in-process npm there.
  if (isPhoneRuntime()) return false;
  try {
    const out = safeSpawnSync('npm', ['--version'], { timeout: 3000, encoding: 'utf8' });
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
    const prevExitCode = process.exitCode;
    let resolved = false;
    let restoreOut = () => {};
    let restoreErr = () => {};
    const timers: ReturnType<typeof setTimeout>[] = [];
    const done = (code: number, error?: string) => {
      if (resolved) return;
      resolved = true;
      process.exit = prevExit;
      process.argv = prevArgv;
      process.exitCode = prevExitCode;
      try { process.chdir(prevCwd); } catch { /* ignore */ }
      restoreOut();
      restoreErr();
      for (const t of timers) clearTimeout(t);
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
    // Never let npm exit the app. Swallow the exit call and remember the code.
    let installExitCode = 0;
    const realExit = prevExit;
    process.exit = ((code?: number) => {
      installExitCode = Number(code) || 0;
      process.exitCode = prevExitCode;
      // Do not call the real exit: on a phone that closes the whole app.
      void realExit;
    }) as typeof process.exit;
    // A late unhandled rejection from npm must not crash the embedded server.
    const onUnhandled = () => { /* npm reported through its own promise */ };
    try { process.on('unhandledRejection', onUnhandled); } catch { /* ignore */ }
    const timeout = setTimeout(() => done(124, 'The install took too long and was stopped.'), 15 * 60 * 1000);
    timers.push(timeout);
    let ret: any;
    try {
      const cliModulePath = path.join(path.dirname(cliPath), '..', 'lib', 'cli.js');
      try { delete require.cache[require.resolve(cliModulePath)]; } catch { /* ignore */ }
      const cliFn = require(cliModulePath);
      ret = cliFn(process);
    } catch (e: any) {
      try { process.removeListener('unhandledRejection', onUnhandled); } catch { /* ignore */ }
      done(1, e && e.message);
      return;
    }
    const finalize = () => {
      if (resolved) return;
      try { process.removeListener('unhandledRejection', onUnhandled); } catch { /* ignore */ }
      // Restore exit code before resolving, so later done() keeps it clean.
      process.exitCode = prevExitCode;
      done(installExitCode || 0);
    };
    if (ret && typeof ret.then === 'function') {
      ret.then(finalize, (e: any) => done(1, e && e.message));
    } else {
      finalize();
    }
  });
}