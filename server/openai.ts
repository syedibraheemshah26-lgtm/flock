import fs from 'node:fs';
import path from 'node:path';
import { isPhoneRuntime, PHONE_NO_SPAWN, safeSpawnSync } from './engines';
import type { PermissionMode, Step, Usage } from '../shared/types';
import { newId, now } from './vault';

// An agent loop for any OpenAI-compatible endpoint (OpenRouter, Groq, Together,
// LM Studio, Ollama, vLLM, a gateway of your own). The model gets five tools that
// run in the project folder: list, read, write, edit, command.

export interface OpenAiOptions {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  workdir: string;
  permission: PermissionMode;
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  maxSteps: number;
  onText: (chunk: string) => void;
  onStep: (step: Step) => void;
  onStepOutput: (stepId: string, output: string, ok: boolean) => void;
  shouldStop: () => boolean;
}

export interface OpenAiResult {
  ok: boolean;
  limit: boolean;
  error?: string;
  usage: Usage;
  lines: number;
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

const SYSTEM = `You are an autonomous coding agent working inside one project folder.
You have tools: list_files, read_file, write_file, edit_file, run_command.
Work in small steps. Look before you change. Use run_command for tests, builds and git.
Answer in short, plain sentences. When the work is done, say what you changed and how you checked it.`;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files in the project.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'Folder, default the project root' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write a whole file. Makes folders as needed.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace one exact piece of text in a file.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } }, required: ['path', 'old', 'new'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in the project folder.',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
  },
];

const MAX_OUT = 4000;

function safePath(workdir: string, rel: string): string | null {
  const root = path.resolve(workdir);
  const full = path.resolve(root, rel || '.');
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) return null;
  return full;
}

function listFiles(root: string, rel: string): string {
  const full = safePath(root, rel || '.');
  if (!full) return 'That path is outside the project.';
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.flock', '.venv', '__pycache__']);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length > 400 || depth > 4) return;
    let items: fs.Dirent[] = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (skip.has(item.name)) continue;
      const p = path.join(dir, item.name);
      if (item.isDirectory()) walk(p, depth + 1);
      else out.push(path.relative(root, p));
    }
  };
  walk(full, 0);
  return out.length ? out.sort().join('\n') : 'No files.';
}

function runTool(name: string, args: Record<string, string>, workdir: string, permission: PermissionMode): { text: string; ok: boolean; stepKind: Step['kind']; label: string; lines: number } {
  const readOnly = permission === 'plan';
  switch (name) {
    case 'list_files': {
      return { text: listFiles(workdir, args.path || '.'), ok: true, stepKind: 'read', label: `List ${args.path || '.'}`, lines: 0 };
    }
    case 'read_file': {
      const full = safePath(workdir, args.path || '');
      if (!full) return { text: 'That path is outside the project.', ok: false, stepKind: 'read', label: `Read ${args.path}`, lines: 0 };
      try {
        return { text: fs.readFileSync(full, 'utf8').slice(0, 20000), ok: true, stepKind: 'read', label: `Read ${args.path}`, lines: 0 };
      } catch (err) {
        return { text: `Could not read it: ${String(err)}`, ok: false, stepKind: 'read', label: `Read ${args.path}`, lines: 0 };
      }
    }
    case 'write_file': {
      if (readOnly) return { text: 'Read only mode: writing is not allowed for this chat.', ok: false, stepKind: 'write', label: `Write ${args.path}`, lines: 0 };
      const full = safePath(workdir, args.path || '');
      if (!full) return { text: 'That path is outside the project.', ok: false, stepKind: 'write', label: `Write ${args.path}`, lines: 0 };
      try {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, args.content || '', 'utf8');
        const lines = (args.content || '').split('\n').length;
        return { text: `Wrote ${full} (${lines} lines).`, ok: true, stepKind: 'write', label: `Write ${args.path}`, lines };
      } catch (err) {
        return { text: `Could not write it: ${String(err)}`, ok: false, stepKind: 'write', label: `Write ${args.path}`, lines: 0 };
      }
    }
    case 'edit_file': {
      if (readOnly) return { text: 'Read only mode: editing is not allowed for this chat.', ok: false, stepKind: 'edit', label: `Edit ${args.path}`, lines: 0 };
      const full = safePath(workdir, args.path || '');
      if (!full) return { text: 'That path is outside the project.', ok: false, stepKind: 'edit', label: `Edit ${args.path}`, lines: 0 };
      try {
        const body = fs.readFileSync(full, 'utf8');
        if (!args.old || !body.includes(args.old)) return { text: 'That text is not in the file. Read it again first.', ok: false, stepKind: 'edit', label: `Edit ${args.path}`, lines: 0 };
        const next = body.replace(args.old, args.new ?? '');
        fs.writeFileSync(full, next, 'utf8');
        return { text: `Edited ${full}.`, ok: true, stepKind: 'edit', label: `Edit ${args.path}`, lines: (args.new || '').split('\n').length };
      } catch (err) {
        return { text: `Could not edit it: ${String(err)}`, ok: false, stepKind: 'edit', label: `Edit ${args.path}`, lines: 0 };
      }
    }
    case 'run_command': {
      const command = args.command || '';
      if (readOnly && /(>|rm |mv |cp |sed -i|git (commit|push|reset))/i.test(command)) {
        return { text: 'Read only mode: that command can change files.', ok: false, stepKind: 'bash', label: `$ ${command.slice(0, 70)}`, lines: 0 };
      }
      if (isPhoneRuntime()) return { text: PHONE_NO_SPAWN, ok: false, stepKind: 'bash', label: `$ ${command.slice(0, 70)}`, lines: 0 };
      const res = safeSpawnSync('bash', ['-lc', command], { cwd: workdir, encoding: 'utf8', timeout: 120_000 });
      const out = `${res.stdout || ''}${res.stderr || ''}`.trim().slice(-MAX_OUT);
      return { text: out || `Exit ${res.status ?? 0} with no output.`, ok: (res.status ?? 0) === 0, stepKind: 'bash', label: `$ ${command.slice(0, 70)}`, lines: 0 };
    }
    default:
      return { text: `Unknown tool ${name}.`, ok: false, stepKind: 'think', label: String(name), lines: 0 };
  }
}

function endpoint(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

function limitFrom(text: string): boolean {
  return /(insufficient|quota|credit|usage limit|rate.?limit|too many requests|429|out of tokens)/i.test(text);
}

export async function runOpenAiTurn(opts: OpenAiOptions): Promise<OpenAiResult> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let lines = 0;
  const messages: ChatMessage[] = [
    { role: 'system', content: `${SYSTEM}\n\nProject folder: ${opts.workdir}\nPermission: ${opts.permission}` },
    ...opts.history.slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 3000) })),
    { role: 'user', content: opts.prompt },
  ];
  const toolSchema = opts.permission === 'plan'
    ? TOOLS.filter((t) => ['list_files', 'read_file', 'run_command'].includes(t.function.name))
    : TOOLS;

  for (let step = 0; step < Math.max(4, opts.maxSteps); step += 1) {
    if (opts.shouldStop()) return { ok: false, limit: false, error: 'Stopped by you.', usage, lines };

    let body: {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string } | string;
    };
    try {
      const res = await fetch(endpoint(opts.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: opts.model, messages, tools: toolSchema, tool_choice: 'auto', temperature: 0.2 }),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      if (!res.ok) {
        const message = text.slice(0, 900) || `HTTP ${res.status}`;
        return { ok: false, limit: limitFrom(message) || res.status === 429, error: message, usage, lines };
      }
      body = JSON.parse(text) as typeof body;
    } catch (err) {
      const message = String(err);
      return { ok: false, limit: limitFrom(message), error: `Could not reach ${endpoint(opts.baseUrl)}: ${message}`, usage, lines };
    }

    if (body.error) {
      const message = typeof body.error === 'string' ? body.error : body.error.message || 'Provider error';
      return { ok: false, limit: limitFrom(message), error: message, usage, lines };
    }

    const choice = body.choices?.[0]?.message;
    if (!choice) return { ok: false, limit: false, error: 'The provider sent no message.', usage, lines };

    usage.inputTokens += body.usage?.prompt_tokens || 0;
    usage.outputTokens += body.usage?.completion_tokens || 0;

    if (choice.content) {
      opts.onText(`${choice.content}${choice.tool_calls?.length ? '\n\n' : ''}`);
    }

    const calls = choice.tool_calls || [];
    if (!calls.length) return { ok: true, limit: false, usage, lines };

    messages.push({ role: 'assistant', content: choice.content || '', tool_calls: calls });

    for (const call of calls) {
      if (opts.shouldStop()) return { ok: false, limit: false, error: 'Stopped by you.', usage, lines };
      let args: Record<string, string> = {};
      try {
        args = JSON.parse(call.function.arguments || '{}') as Record<string, string>;
      } catch {
        args = {};
      }
      const name = call.function.name;
      const stepId = call.id || newId('step');
      const result = runTool(name, args, opts.workdir, opts.permission);
      lines += result.lines;
      opts.onStep({
        id: stepId,
        kind: result.stepKind,
        label: result.label,
        detail: args.path || args.command || '',
        output: result.text.slice(0, MAX_OUT),
        at: now(),
        ok: result.ok,
      });
      messages.push({ role: 'tool', tool_call_id: call.id, content: result.text.slice(0, MAX_OUT) });
    }
  }

  return { ok: true, limit: false, usage, lines };
}
