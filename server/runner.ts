import crypto from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Account, Chat, ChatMessage, ServerEvent, Step, Usage } from '../shared/types';
import { parseLimit, type AccountStack } from './accounts';
import { providerEnv, toTurnProvider, type TurnProvider } from './brain';
import { conductorBrief, parseActions, runActions } from './conductor';
import { digestChat, runDemoTurn, truncate } from './demo';
import { restore, snapshot } from './git';
import { claudeBin, hasClaudeCli, newId, now, providerKey, type Vault } from './vault';
import { runOpenAiTurn } from './openai';
import { engine, engineBin, engineFound, isPhoneRuntime, PHONE_NO_SPAWN, safeSpawn, type CliEngine } from './engines';
import { extractHtml } from './studio';
import { graphSummary } from './graphify';
import { mapPrompt } from './projectmap';
import type { CliEngineId } from '../shared/types';

interface TurnRun {
  child?: ChildProcessWithoutNullStreams;
  stopped: boolean;
}

const TOOL_KIND: Record<string, Step['kind']> = {
  Read: 'read',
  NotebookRead: 'read',
  Write: 'write',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Bash: 'bash',
  BashOutput: 'bash',
  KillShell: 'bash',
  Grep: 'search',
  Glob: 'search',
  WebSearch: 'search',
  WebFetch: 'search',
  Task: 'subagent',
  Agent: 'subagent',
  TodoWrite: 'todo',
};

function labelFor(name: string, input: Record<string, unknown>): string {
  const p = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : '';
  const short = p ? path.basename(p) : '';
  switch (name) {
    case 'Read': return `Read ${short || p}`;
    case 'Write': return `Write ${short || p}`;
    case 'Edit':
    case 'MultiEdit': return `Edit ${short || p}`;
    case 'Bash': return `$ ${truncate(String(input.command || ''), 80)}`;
    case 'Grep': return `Search ${truncate(String(input.pattern || ''), 60)}`;
    case 'Glob': return `Find ${truncate(String(input.pattern || ''), 60)}`;
    case 'WebFetch': return `Fetch ${truncate(String(input.url || ''), 60)}`;
    case 'WebSearch': return `Web search ${truncate(String(input.query || ''), 60)}`;
    case 'Task':
    case 'Agent': return `Subagent: ${truncate(String(input.description || input.subagent_type || 'task'), 60)}`;
    case 'TodoWrite': return `Plan · ${Array.isArray(input.todos) ? input.todos.length : 0} steps`;
    case 'NotebookEdit': return `Edit notebook ${short}`;
    default: return name;
  }
}

function detailFor(name: string, input: Record<string, unknown>): string {
  if (name === 'Bash') return String(input.command || '');
  if (name === 'Read' || name === 'Write' || name === 'Edit') return String(input.file_path || input.path || '');
  if (name === 'Grep' || name === 'Glob') return JSON.stringify(input);
  try {
    return truncate(JSON.stringify(input), 400);
  } catch {
    return '';
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .join('\n');
  }
  return '';
}

export class Runner {
  /**
   * The custom provider that powers this chat, when one is chosen. A provider on
   * a CLI engine makes that CLI talk to your own endpoint.
   */
  private providerFor(chat: Chat): TurnProvider | null {
    if (!chat.providerId) return null;
    if (!chat.engine || chat.engine === 'openai' || chat.engine === 'demo') return null;
    const provider = this.vault.providers.find((p) => p.id === chat.providerId);
    if (!provider) return null;
    return toTurnProvider(provider);
  }

  /**
   * The custom model bound to one account. Such an account runs without a paid
   * sign-in: the CLI talks to the endpoint and the key comes from the vault.
   */
  private accountProvider(id: string): TurnProvider | null {
    if (!id || id === 'demo' || id === 'provider') return null;
    const account = this.accounts.get(id);
    if (!account?.providerId) return null;
    const provider = this.vault.providers.find((p) => p.id === account.providerId);
    return provider ? toTurnProvider(provider) : null;
  }

  private runs = new Map<string, TurnRun>();
  private streams = new Map<string, { message: ChatMessage; timer: NodeJS.Timeout | null }>();

  constructor(
    private vault: Vault,
    private accounts: AccountStack,
    private emit: (event: ServerEvent) => void,
  ) {}

  isRunning(chatId: string): boolean { return this.runs.has(chatId); }

  workdir(chat: Chat): string {
    const project = this.vault.project(chat.projectId);
    if (chat.ownCopy && chat.worktreePath) return chat.worktreePath;
    return project?.folder || process.cwd();
  }

  emitChat(chat: Chat): void {
    this.emit({ type: 'chat', chat });
  }

  private streamMessage(chat: Chat, message: ChatMessage, force = false): void {
    const key = `${chat.id}:${message.id}`;
    const entry = this.streams.get(key);
    chat.updatedAt = now();
    if (!entry) {
      this.emit({ type: 'stream', chatId: chat.id, message });
      return;
    }
    if (force) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      this.emit({ type: 'stream', chatId: chat.id, message });
      return;
    }
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      this.emit({ type: 'stream', chatId: chat.id, message });
    }, 60);
  }

  // --- public API ------------------------------------------------------------
  async send(chatId: string, text: string, files: string[] = []): Promise<void> {
    const chat = this.vault.chat(chatId);
    if (!chat) return;
    const clean = text.trim();
    if (!clean && files.length === 0) return;

    if (chat.status === 'running') {
      chat.queue.push(clean);
      this.vault.saveChat(chat);
      this.emitChat(chat);
      return;
    }

    const userMessage: ChatMessage = {
      id: newId('msg'),
      role: 'user',
      text: clean,
      at: now(),
      status: 'done',
      attachments: files,
    };
    chat.messages.push(userMessage);
    if (chat.title === 'New agent' || chat.title === 'First agent' || chat.title === 'Second agent') {
      chat.title = truncate(clean.replace(/\s+/g, ' '), 48) || chat.title;
    }
    this.vault.saveChat(chat);
    this.emitChat(chat);
    await this.turn(chat, clean, files);
  }

  stop(chatId: string): void {
    const run = this.runs.get(chatId);
    if (!run) return;
    run.stopped = true;
    try { run.child?.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => {
      try { run.child?.kill('SIGKILL'); } catch { /* ignore */ }
    }, 2000);
    const chat = this.vault.chat(chatId);
    if (chat) {
      const last = [...chat.messages].reverse().find((m) => m.status === 'running');
      if (last) {
        last.status = 'stopped';
        last.text = last.text || '';
      }
      chat.status = 'idle';
      this.vault.saveChat(chat);
      this.emitChat(chat);
    }
  }

  // --- one turn --------------------------------------------------------------
  private async turn(chat: Chat, text: string, files: string[]): Promise<void> {
    const workdir = this.workdir(chat);
    fs.mkdirSync(workdir, { recursive: true });

    chat.status = 'running';
    chat.lastError = null;
    this.vault.saveChat(chat);
    this.emitChat(chat);

    const preSha = snapshot(workdir, `before turn on ${chat.title}`);

    // A chat on a custom OpenAI-compatible model does not use the account stack.
    const engineId = chat.engine || (chat.providerId ? 'openai' : 'claude');
    const provider = engineId === 'openai' && chat.providerId
      ? this.vault.providers.find((p) => p.id === chat.providerId)
      : undefined;
    if (provider) {
      await this.providerTurn(chat, provider, text, files, preSha, workdir);
      return;
    }
    if (engineId === 'openai' && !chat.providerId) {
      chat.engine = 'claude';
    }
    const cliEngine: CliEngineId = chat.engine === 'demo' ? 'claude' : (chat.engine as CliEngineId) || 'claude';
    const forceDemo = chat.engine === 'demo';

    // The demo engine needs no account at all.
    const demoCandidate: Account = {
      id: 'demo', label: 'Demo agent', plan: 'demo', engine: 'claude', priority: -1,
      enabled: true, state: 'ready', resetAt: null, lastUsedAt: null, lastError: null,
      turns: 0, inputTokens: 0, outputTokens: 0, configDir: '', hasToken: false,
    };
    // A custom provider is the brain. The CLI still runs, so it needs a home
    // folder; give it a throwaway account when the user has none ready.
    const brain = this.providerFor(chat);
    const brainCandidate: Account = brain ? { ...demoCandidate, id: 'provider', label: brain.name, engine: cliEngine, configDir: path.join(this.vault.root, 'provider-homes', cliEngine) } : demoCandidate;
    const stack = forceDemo ? [] : this.accounts.candidates(chat, cliEngine);
    // With a custom provider the provider is the only candidate: a paid
    // account must never silently take over (and never get marked limited
    // or needs-login for the provider's errors).
    const candidates: Account[] = forceDemo ? [demoCandidate] : brain ? [brainCandidate] : stack;
    if (candidates.length === 0) {
      const why = this.accounts.diagnose(chat, cliEngine);
      const msg: ChatMessage = { id: newId('msg'), role: 'system', text: why, at: now(), status: 'error' };
      chat.messages.push(msg);
      chat.status = 'idle';
      chat.lastError = why;
      this.vault.saveChat(chat);
      this.emitChat(chat);
      this.finish(chat, false);
      return;
    }

    let prompt = await this.buildPrompt(chat, text, files);
    let switchedFrom: string | null = null;
    let gotReply = false;

    for (let attempt = 0; attempt < candidates.length; attempt += 1) {
      const account = candidates[attempt];
      // An account may bring its own model. Then its errors never mark a paid
      // account as limited or logged out.
      const accountBrain = brain || this.accountProvider(account.id);
      const freshSession = attempt > 0 || this.countDoneTurns(chat) === 0;
      if (attempt > 0) {
        // A different account cannot resume the old session id.
        chat.sessionId = crypto.randomUUID();
        prompt = `${digestChat(chat)}\n\n---\n\nContinue the work. The last request was:\n\n${text}`;
        switchedFrom = chat.accountId || switchedFrom;
        chat.accountId = account.id;
        this.vault.saveChat(chat);
        this.emitChat(chat);
      }

      const message: ChatMessage = {
        id: newId('msg'),
        role: 'assistant',
        text: '',
        at: now(),
        status: 'running',
        steps: [],
        accountId: account.id,
        accountLabel: account.label,
        model: chat.model,
        turnGit: preSha,
        switchedFromAccountId: switchedFrom || undefined,
      };
      chat.messages.push(message);
      this.streams.set(`${chat.id}:${message.id}`, { message, timer: null });
      this.vault.saveChat(chat);
      this.emitChat(chat);

      const result = await this.execTurn(chat, account, prompt, message, workdir, freshSession, cliEngine, forceDemo);

      if (result.limit) {
        this.streams.delete(`${chat.id}:${message.id}`);
        message.status = 'limit';
        message.error = result.error || 'Usage limit reached.';
        if (!accountBrain) this.accounts.markLimited(account, message.error, result.resetAt);
        chat.accountId = account.id;
        this.vault.saveChat(chat);
        this.emitChat(chat);

        const next = brain ? [] : this.accounts.candidates(chat, cliEngine).filter((a) => a.id !== account.id);
        if (!chat.autoSwitch || next.length === 0) {
          chat.status = 'idle';
          chat.lastError = next.length === 0 ? this.accounts.diagnose(chat, cliEngine) : 'Limit reached and auto-switch is off.';
          this.vault.saveChat(chat);
          this.emitChat(chat);
          this.emit({
            type: 'notice',
            level: 'warn',
            text: next.length === 0
              ? `${account.label} hit its limit. ${this.accounts.diagnose(chat, cliEngine)}`
              : `${account.label} hit its limit. Auto-switch is off for this chat.`,
          });
          this.finish(chat, false);
          return;
        }
        this.emit({ type: 'notice', level: 'warn', text: `${account.label} hit its limit. Switching to ${next[0].label} and carrying on.` });
        continue;
      }

      this.streams.delete(`${chat.id}:${message.id}`);

      if (result.ok) {
        message.status = 'done';
        message.postGit = snapshot(workdir, `after turn on ${chat.title}`);
        message.usage = result.usage;
        message.accountLabel = account.label;
        chat.accountId = account.id;
        gotReply = true;
        this.accounts.markUsed(account, result.usage);
        this.vault.bumpStats(result.usage, result.lines);
        this.vault.saveChat(chat);
        this.emitChat(chat);
        break;
      }

      // Not a limit: report the error and stop.
      message.status = 'error';
      message.error = result.error || 'The agent stopped with an error.';
      chat.lastError = message.error;
      // A provider turn has no paid account to blame: a bad provider key is
      // fixed in Custom models, not by marking an account needs-login.
      if (!accountBrain && /not logged in|invalid api key|unauthori[sz]ed|please run \/login|oauth/i.test(message.error)) {
        this.accounts.markNeedsLogin(account, message.error);
      }
      chat.status = 'idle';
      this.vault.saveChat(chat);
      this.emitChat(chat);
      this.finish(chat, false);
      return;
    }

    chat.status = 'idle';
    this.vault.saveChat(chat);
    this.emitChat(chat);

    if (gotReply) {
      await this.afterTurn(chat);
      this.finish(chat, true);
    } else {
      this.finish(chat, false);
    }
  }

  /** One turn on a custom OpenAI-compatible provider. */
  private async providerTurn(
    chat: Chat,
    provider: { id: string; name: string; baseUrl: string; model: string },
    text: string,
    files: string[],
    preSha: string | null,
    workdir: string,
  ): Promise<void> {
    const message: ChatMessage = {
      id: newId('msg'),
      role: 'assistant',
      text: '',
      at: now(),
      status: 'running',
      steps: [],
      accountLabel: provider.name,
      model: provider.model,
      turnGit: preSha,
    };
    chat.messages.push(message);
    this.streams.set(`${chat.id}:${message.id}`, { message, timer: null });
    this.vault.saveChat(chat);
    this.emitChat(chat);

    const run: TurnRun = { stopped: false };
    this.runs.set(chat.id, run);
    const history = chat.messages
      .filter((m) => m.id !== message.id && (m.role === 'user' || m.role === 'assistant') && (m.text || '').trim())
      .slice(-12)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }));

    const result = await runOpenAiTurn({
      baseUrl: provider.baseUrl,
      apiKey: providerKey(provider.id),
      model: provider.model,
      workdir,
      permission: chat.permission,
      prompt: await this.buildPrompt(chat, text, files),
      history,
      maxSteps: chat.maxSteps,
      onText: (chunk) => {
        message.text += chunk;
        this.streamMessage(chat, message);
      },
      onStep: (step) => {
        message.steps = [...(message.steps || []), step];
        this.streamMessage(chat, message, true);
      },
      onStepOutput: (id, output, ok) => {
        const step = (message.steps || []).find((s) => s.id === id);
        if (step) {
          step.output = output;
          step.ok = ok;
        }
        this.streamMessage(chat, message, true);
      },
      shouldStop: () => Boolean(this.runs.get(chat.id)?.stopped),
    });

    this.runs.delete(chat.id);
    this.streams.delete(`${chat.id}:${message.id}`);

    if (result.ok) {
      message.status = 'done';
      message.postGit = snapshot(workdir, `after turn on ${chat.title}`);
      message.usage = result.usage;
      this.vault.bumpStats(result.usage, result.lines);
      chat.status = 'idle';
      this.vault.saveChat(chat);
      this.emitChat(chat);
      await this.afterTurn(chat);
      this.finish(chat, true);
      return;
    }

    message.status = result.limit ? 'limit' : 'error';
    message.error = result.error || 'The provider stopped with an error.';
    chat.status = 'idle';
    chat.lastError = message.error;
    this.vault.saveChat(chat);
    this.emitChat(chat);
    if (result.limit) {
      this.emit({ type: 'notice', level: 'warn', text: `${provider.name} is rate limited or out of credit. Pick another model in the composer.` });
    }
    this.finish(chat, false);
  }

  private countDoneTurns(chat: Chat): number {
    return chat.messages.filter((m) => m.role === 'assistant' && m.status === 'done').length;
  }

  private async buildPrompt(chat: Chat, text: string, files: string[]): Promise<string> {
    const bits: string[] = [];
    if (chat.isConductor) bits.push(conductorBrief(this.vault, chat));
    for (const skill of chat.skills) {
      const body = this.vault.skillBody(skill);
      if (body) bits.push(`# Skill: ${skill}\n\n${body}`);
    }
    const project = this.vault.project(chat.projectId);
    // The map is small and local, so the agent can find a file without
    // reading many others. The first turn gets the whole map. Later turns
    // only get its path, because the agent already saw it.
    if (project?.folder) {
      const section = await mapPrompt(project.folder, this.countDoneTurns(chat) === 0);
      if (section) bits.push(section);
    }
    const summary = project?.folder ? graphSummary(project.folder) : null;
    if (summary) {
      bits.push([
        '# Project map (Graphify)',
        '',
        `A code graph exists at ${summary.path}.`,
        `Nodes: ${summary.nodes}, edges: ${summary.edges}, communities: ${summary.communities}.`,
        summary.topNodes.length ? `Top nodes: ${summary.topNodes.join(', ')}.` : '',
        '',
        'Use this graph to answer structural questions (what calls what, what breaks if X changes) instead of re-reading files.',
        'Query it with grep/jq over graph.json, or run `graphify query "..."`. Only read a source file when you are about to edit it.',
      ].filter(Boolean).join('\n'));
    }
    if (files.length) bits.push(`# Files the user attached\n\n${files.join('\n')}`);
    bits.push(text);
    return bits.join('\n\n---\n\n');
  }

  // --- after a turn: queue, flows, conductor, bell ---------------------------
  private async afterTurn(chat: Chat): Promise<void> {
    // A studio chat turns its reply into the shot it was asked to make.
    if (chat.studioShotId) {
      const shot = this.vault.shot(chat.studioShotId);
      const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.status === 'done');
      const html = last ? extractHtml(last.text) : '';
      if (shot && html) {
        shot.html = html;
        shot.chatId = chat.id;
        this.vault.saveShot(shot);
        this.emit({ type: 'state' });
      }
    }

    if (chat.isConductor) {
      const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.status === 'done');
      const actions = last ? parseActions(last.text) : [];
      if (actions.length) {
        const results = await runActions(this.vault, this, chat, actions);
        chat.messages.push({
          id: newId('msg'),
          role: 'system',
          text: results.join('\n'),
          at: now(),
          status: 'done',
        });
        this.vault.saveChat(chat);
        this.emitChat(chat);
      }
    }

    if (chat.flowTo) {
      const next = this.vault.chat(chat.flowTo);
      const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.status === 'done');
      if (next && last) {
        const payload = `From "${chat.title}":\n\n${last.text}`;
        if (next.status === 'running') next.queue.push(payload);
        else this.vault.saveChat(next);
        this.vault.saveChat(next);
        this.emitChat(next);
        if (next.status !== 'running') void this.send(next.id, payload);
      }
    }

    if (chat.queue.length) {
      const nextText = chat.queue.shift()!;
      this.vault.saveChat(chat);
      this.emitChat(chat);
      void this.send(chat.id, nextText);
    }
  }

  private finish(chat: Chat, ok: boolean): void {
    if (chat.bell && ok) {
      this.emit({ type: 'notice', text: `${chat.title} is done.`, level: 'info' });
    }
  }

  // --- one agent process -----------------------------------------------------
  private async execTurn(
    chat: Chat,
    account: { id: string; label: string; configDir: string },
    prompt: string,
    message: ChatMessage,
    workdir: string,
    freshSession: boolean,
    cliEngine: CliEngineId = 'claude',
    forceDemo = false,
  ): Promise<{ ok: boolean; limit: boolean; error?: string; resetAt: number | null; usage: Usage; lines: number }> {
    const def = engine(cliEngine);
    // A custom provider is a real brain: never fall back to the fake demo
    // turn just because no paid account exists. The provider can come from the
    // chat or from the account that runs this turn. If the CLI binary is
    // missing, the spawn below fails with a clear "install it" message.
    const hasProvider = !!this.providerFor(chat) || !!this.accountProvider(account.id);
    const demo = forceDemo || process.env.FLOCK_RUNNER === 'demo'
      || (!hasProvider && (cliEngine === 'claude' ? !hasClaudeCli() && !engineFound('claude') : !engineFound(cliEngine)));
    if (!demo && def.parse !== 'claude') {
      return this.execCliTurn(chat, def, account, prompt, message, workdir);
    }
    if (demo) {
      // Test seam: FLOCK_DEMO_LIMIT=<account label> makes that account report a limit.
      if (process.env.FLOCK_DEMO_LIMIT && process.env.FLOCK_DEMO_LIMIT === account.label) {
        return { ok: false, limit: true, error: '5-hour limit reached · resets in 30 minutes', resetAt: now() + 30 * 60_000, usage: { inputTokens: 0, outputTokens: 0 }, lines: 0 };
      }
      let stopped = false;
      const run: TurnRun = { stopped: false };
      this.runs.set(chat.id, run);
      const result = await runDemoTurn({
        prompt,
        workdir,
        chatTitle: chat.title,
        accountLabel: account.label,
        isConductor: chat.isConductor,
        onText: (chunk) => {
          message.text += chunk;
          this.streamMessage(chat, message);
        },
        onStep: (step) => {
          message.steps = [...(message.steps || []), step];
          this.streamMessage(chat, message, true);
        },
        onStepOutput: (id, output) => {
          const step = (message.steps || []).find((s) => s.id === id);
          if (step) step.output = output;
          this.streamMessage(chat, message, true);
        },
        shouldStop: () => {
          stopped = run.stopped;
          return stopped || !!this.runs.get(chat.id)?.stopped;
        },
      });
      this.runs.delete(chat.id);
      if (stopped) return { ok: false, limit: false, error: 'Stopped by you.', resetAt: null, usage: { inputTokens: 0, outputTokens: 0 }, lines: 0 };
      return { ok: result.ok, limit: false, usage: result.usage, lines: result.lines, resetAt: null };
    }

    return new Promise((resolve) => {
      // A custom provider on Claude Code arrives through the environment. It
      // can come from the chat or from the account that runs this turn.
      const provider = this.providerFor(chat) || this.accountProvider(account.id);
      const built = def.args({ prompt, model: chat.model, workdir, permission: chat.permission, configDir: account.configDir, provider });
      const args = built.args;
      if (freshSession) args.push('--session-id', chat.sessionId);
      else args.push('--resume', chat.sessionId);
      const env = { ...(provider ? providerEnv(def.id, provider, providerKey(provider.id)) : {}), ...this.accounts.env(account as never), ...(built.env || {}) };
      if (provider) Object.assign(env, providerEnv(def.id, provider, providerKey(provider.id)));
      const child = safeSpawn(cliEngine === 'claude' ? engineBin('claude') : claudeBin(), args, { cwd: workdir, env });
      if (!child) { resolve({ ok: false, limit: false, error: isPhoneRuntime() ? PHONE_NO_SPAWN : 'Could not start the agent command.', resetAt: null, usage: { inputTokens: 0, outputTokens: 0 }, lines: 0 }); return; }
      const run: TurnRun = { child, stopped: false };
      this.runs.set(chat.id, run);

      let buffer = '';
      let stderr = '';
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      let lines = 0;
      let toolIndex = new Map<string, Step>();
      let resultText = '';
      let isError = false;
      let subtype = '';

      const addStep = (step: Step) => {
        message.steps = [...(message.steps || []), step];
        this.streamMessage(chat, message, true);
        if ((message.steps || []).length > chat.maxSteps) {
          message.error = `Stopped after ${chat.maxSteps} steps (the step budget for this chat).`;
          run.stopped = true;
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
        }
      };

      const handle = (event: Record<string, unknown>) => {
        const type = String(event.type || '');
        if (type === 'system' && event.subtype === 'init') {
          if (typeof event.session_id === 'string') chat.sessionId = event.session_id;
          return;
        }
        if (type === 'assistant') {
          const msg = event.message as { content?: unknown; usage?: Record<string, number>; model?: string } | undefined;
          if (msg?.usage) {
            usage = {
              inputTokens: usage.inputTokens + (msg.usage.input_tokens || 0),
              outputTokens: usage.outputTokens + (msg.usage.output_tokens || 0),
              cacheReadTokens: (usage.cacheReadTokens || 0) + (msg.usage.cache_read_input_tokens || 0),
            };
          }
          if (msg?.model) message.model = msg.model;
          const blocks = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : [];
          for (const block of blocks) {
            if (block.type === 'text' && typeof block.text === 'string') {
              message.text += (message.text ? '\n\n' : '') + block.text;
              this.streamMessage(chat, message);
            } else if (block.type === 'tool_use') {
              const name = String(block.name || 'tool');
              const input = (block.input || {}) as Record<string, unknown>;
              const step: Step = {
                id: String(block.id || newId('step')),
                kind: TOOL_KIND[name] || 'think',
                label: labelFor(name, input),
                detail: detailFor(name, input),
                at: now(),
                ok: true,
              };
              if (name === 'Write' && typeof input.content === 'string') lines += input.content.split('\n').length;
              if (name === 'Edit' && typeof input.new_string === 'string') lines += input.new_string.split('\n').length;
              toolIndex.set(step.id, step);
              addStep(step);
            } else if (block.type === 'thinking') {
              const step: Step = { id: newId('step'), kind: 'think', label: 'Thinking', detail: truncate(String(block.thinking || ''), 300), at: now(), ok: true };
              addStep(step);
            }
          }
          return;
        }
        if (type === 'user') {
          const msg = event.message as { content?: unknown } | undefined;
          const blocks = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : [];
          for (const block of blocks) {
            if (block.type !== 'tool_result') continue;
            const target = toolIndex.get(String(block.tool_use_id || ''));
            const output = textOf(block.content);
            if (target) {
              target.output = truncate(output, 4000);
              target.ok = !block.is_error;
              this.streamMessage(chat, message, true);
            }
          }
          return;
        }
        if (type === 'result') {
          subtype = String(event.subtype || '');
          isError = Boolean(event.is_error) || subtype.startsWith('error');
          resultText = String(event.result || '');
          const u = event.usage as Record<string, number> | undefined;
          if (u) {
            usage = {
              inputTokens: u.input_tokens || usage.inputTokens,
              outputTokens: u.output_tokens || usage.outputTokens,
              cacheReadTokens: u.cache_read_input_tokens || usage.cacheReadTokens,
              costUsd: typeof event.total_cost_usd === 'number' ? event.total_cost_usd : undefined,
            };
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        let idx = buffer.indexOf('\n');
        while (idx >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) {
            try {
              handle(JSON.parse(line) as Record<string, unknown>);
            } catch {
              message.text += line;
              this.streamMessage(chat, message);
            }
          }
          idx = buffer.indexOf('\n');
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr = truncate(stderr + chunk.toString(), 4000);
      });

      child.on('error', (err) => {
        this.runs.delete(chat.id);
        const hint = provider
          ? `Claude Code is not installed yet, so your custom model has nothing to run on. Install Claude Code in Agents, then try again. (${err.message})`
          : `Could not start Claude: ${err.message}`;
        resolve({ ok: false, limit: false, error: hint, resetAt: null, usage, lines });
      });

      child.stdin.write(prompt);
      child.stdin.end();

      child.on('close', (code) => {
        this.runs.delete(chat.id);
        const haystack = `${resultText}\n${stderr}\n${message.text}`;
        const limit = parseLimit(`${resultText}\n${stderr}`);

        if (run.stopped) {
          resolve({ ok: false, limit: false, error: message.error || 'Stopped.', resetAt: null, usage, lines });
          return;
        }
        if (limit.limited) {
          resolve({ ok: false, limit: true, error: limit.reason, resetAt: limit.resetAt, usage, lines });
          return;
        }
        if (code === 0 && !isError) {
          // The CLI sometimes only reports the error text in the result body.
          if (/session|no conversation found/i.test(resultText) && !freshSession) {
            resolve({ ok: false, limit: false, error: 'That Claude session was gone, so the next turn starts a new one.', resetAt: null, usage, lines });
            return;
          }
          resolve({ ok: true, limit: false, resetAt: null, usage, lines });
          return;
        }
        const errText = (resultText || stderr || message.text || `Claude exited with code ${code}`).slice(-1200);
        resolve({ ok: false, limit: false, error: errText, resetAt: null, usage, lines });
      });
    });
  }

  /** Codex, OpenCode and any other CLI: JSON lines or plain text. */
  private execCliTurn(
    chat: Chat,
    def: CliEngine,
    account: { id: string; label: string; configDir: string },
    prompt: string,
    message: ChatMessage,
    workdir: string,
  ): Promise<{ ok: boolean; limit: boolean; error?: string; resetAt: number | null; usage: Usage; lines: number }> {
    return new Promise((resolve) => {
      const hadTurns = this.countDoneTurns(chat) > 0;
      const body = hadTurns ? `${digestChat(chat)}\n\n---\n\n${prompt}` : prompt;
      // A custom provider can be the brain of this CLI engine. It can come
      // from the chat or from the account that runs this turn.
      const provider = this.providerFor(chat) || this.accountProvider(account.id);
      const built = def.args({
        prompt: body,
        model: chat.model,
        workdir,
        permission: chat.permission,
        configDir: account.configDir,
        provider,
      });
      const env = provider
        ? { ...this.accounts.env(account as never), ...providerEnv(def.id, provider, providerKey(provider.id)) }
        : this.accounts.env(account as never);
      const child = safeSpawn(engineBin(def.id), built.args, { cwd: workdir, env: { ...env, ...(built.env || {}) } });
      if (!child) { resolve({ ok: false, limit: false, error: isPhoneRuntime() ? PHONE_NO_SPAWN : `Could not start ${def.label}. Install it with: ${def.install}`, resetAt: null, usage: { inputTokens: 0, outputTokens: 0 }, lines: 0 }); return; }
      const run: TurnRun = { child, stopped: false };
      this.runs.set(chat.id, run);

      let buffer = '';
      let stderr = '';
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      let lines = 0;
      let failed = '';
      const toolSteps = new Map<string, Step>();

      const addStep = (step: Step) => {
        message.steps = [...(message.steps || []), step];
        this.streamMessage(chat, message, true);
      };

      const handle = (event: Record<string, unknown>) => {
        const type = String(event.type || '');
        const item = (event.item || {}) as Record<string, unknown>;
        if (type === 'thread.started' && typeof event.thread_id === 'string') {
          chat.sessionId = event.thread_id;
          return;
        }
        if (type === 'turn.completed') {
          const u = event.usage as Record<string, number> | undefined;
          if (u) {
            usage = {
              inputTokens: usage.inputTokens + (u.input_tokens || 0),
              outputTokens: usage.outputTokens + (u.output_tokens || 0),
              cacheReadTokens: (usage.cacheReadTokens || 0) + (u.cached_input_tokens || 0),
            };
          }
          return;
        }
        if (type === 'turn.failed' || type === 'error') {
          const err = (event.error || {}) as Record<string, unknown>;
          failed = String(err.message || event.message || 'The engine stopped.');
          return;
        }
        if (!type.startsWith('item.')) return;
        const kind = String(item.type || '');
        const id = String(item.id || newId('step'));
        if (kind === 'agent_message') {
          if (type === 'item.completed' && typeof item.text === 'string') {
            message.text += (message.text ? '\n\n' : '') + item.text;
            this.streamMessage(chat, message);
          }
          return;
        }
        if (kind === 'command_execution') {
          const cmd = String(item.command || '');
          const existing = toolSteps.get(id);
          if (!existing && type === 'item.started') {
            const step: Step = { id, kind: 'bash', label: `$ ${truncate(cmd, 80)}`, detail: cmd, at: now(), ok: true };
            toolSteps.set(id, step);
            addStep(step);
            return;
          }
          if (existing && type === 'item.completed') {
            existing.output = truncate(String(item.aggregated_output || item.output || ''), 4000);
            existing.ok = Number(item.exit_code ?? 0) === 0;
            this.streamMessage(chat, message, true);
          }
          return;
        }
        if (kind === 'file_change' || kind === 'patch_apply') {
          const changes = Array.isArray(item.changes) ? item.changes.length : 1;
          lines += changes * 10;
          const step: Step = { id, kind: 'edit', label: `Edit ${changes} file${changes === 1 ? '' : 's'}`, detail: truncate(JSON.stringify(item.changes || item), 300), at: now(), ok: true };
          addStep(step);
          return;
        }
        if (kind === 'reasoning') {
          const text = String(item.text || item.summary || '');
          if (text) addStep({ id, kind: 'think', label: 'Thinking', detail: truncate(text, 300), at: now(), ok: true });
          return;
        }
        if (kind === 'mcp_tool_call' || kind === 'web_search') {
          addStep({ id, kind: 'search', label: kind === 'web_search' ? 'Web search' : `Tool ${String(item.tool || '')}`, detail: truncate(JSON.stringify(item.arguments || item.query || ''), 240), at: now(), ok: true });
        }
      };

      const plain = (text: string) => {
        const clean = text.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '');
        if (!clean.trim()) return;
        message.text += clean;
        this.streamMessage(chat, message);
      };

      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        if (def.parse === 'codex') {
          let idx = buffer.indexOf('\n');
          while (idx >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) {
              try { handle(JSON.parse(line) as Record<string, unknown>); } catch { plain(line); }
            }
            idx = buffer.indexOf('\n');
          }
        } else {
          const rest = buffer;
          buffer = '';
          plain(rest);
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr = truncate(stderr + chunk.toString(), 6000);
      });

      child.on('error', (err) => {
        this.runs.delete(chat.id);
        resolve({ ok: false, limit: false, error: `Could not start ${def.label}: ${err.message}. Install it with: ${def.install}`, resetAt: null, usage, lines });
      });

      if (built.stdin) {
        child.stdin.write(built.stdin);
      }
      child.stdin.end();

      child.on('close', (code) => {
        this.runs.delete(chat.id);
        if (buffer.trim()) {
          try { handle(JSON.parse(buffer) as Record<string, unknown>); } catch { plain(buffer); }
        }
        if (run.stopped) {
          resolve({ ok: false, limit: false, error: message.error || 'Stopped.', resetAt: null, usage, lines });
          return;
        }
        const limit = parseLimit(`${message.text}\n${stderr}\n${failed}`);
        if (limit.limited) {
          resolve({ ok: false, limit: true, error: limit.reason, resetAt: limit.resetAt, usage, lines });
          return;
        }
        if (!failed && code === 0 && message.text.trim()) {
          resolve({ ok: true, limit: false, resetAt: null, usage, lines });
          return;
        }
        const errText = (failed || stderr || message.text || `${def.label} exited with code ${code}`).slice(-1200);
        resolve({ ok: false, limit: false, error: errText, resetAt: null, usage, lines });
      });
    });
  }

  // --- undo ------------------------------------------------------------------
  async undo(chatId: string): Promise<{ ok: boolean; text: string }> {
    const chat = this.vault.chat(chatId);
    if (!chat) return { ok: false, text: 'Unknown chat.' };
    const withGit = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.turnGit);
    if (!withGit?.turnGit) return { ok: false, text: 'Nothing to undo yet.' };
    const ok = restore(this.workdir(chat), withGit.turnGit, withGit.postGit);
    if (!ok) return { ok: false, text: 'Could not restore the files. Is git installed?' };
    chat.messages.push({
      id: newId('msg'),
      role: 'system',
      text: `Undid the turn that started at ${new Date(withGit.at).toLocaleTimeString()}. Every file it changed is back.`,
      at: now(),
      status: 'done',
    });
    for (const m of chat.messages) if (m.role === 'assistant' && m.turnGit === withGit.turnGit) m.turnGit = null;
    this.vault.saveChat(chat);
    this.emitChat(chat);
    return { ok: true, text: 'Turn undone.' };
  }
}
