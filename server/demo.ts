import path from 'node:path';
import type { Chat, ChatMessage, Step, Usage } from '../shared/types';
import { newId, now, type Vault } from './vault';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DemoResult {
  ok: boolean;
  usage: Usage;
  lines: number;
  text: string;
}

/**
 * The demo agent. It runs when no `claude` command is on the machine (or with
 * FLOCK_RUNNER=demo). It writes real files, so the canvas, undo, snapshots and
 * account switching can all be seen working without an account.
 */
export async function runDemoTurn(opts: {
  prompt: string;
  workdir: string;
  chatTitle: string;
  accountLabel: string;
  isConductor: boolean;
  onText: (chunk: string) => void;
  onStep: (step: Step) => void;
  onStepOutput: (stepId: string, output: string) => void;
  shouldStop: () => boolean;
}): Promise<DemoResult> {
  const steps = 6;
  let outputTokens = 0;
  const say = async (text: string) => {
    for (const word of text.match(/\S+\s*/g) || []) {
      if (opts.shouldStop()) return;
      opts.onText(word);
      outputTokens += 1;
      await sleep(12);
    }
  };

  const addStep = (s: Omit<Step, 'id' | 'at'>): Step => {
    const step: Step = { ...s, id: newId('step'), at: now() };
    opts.onStep(step);
    return step;
  };

  const file = path.join(opts.workdir, 'flock-demo.md');
  await sleep(120);

  const read = addStep({ kind: 'read', label: 'Read flock-demo.md', detail: file, ok: true });
  await sleep(80);
  opts.onStepOutput(read.id, 'No such file yet. The demo agent makes it.');

  await say('On it. I will look at the folder, write a small file and check it.\n\n');
  if (opts.shouldStop()) return { ok: false, usage: { inputTokens: 0, outputTokens }, lines: 0, text: '' };

  const todo = addStep({ kind: 'todo', label: 'Plan · 3 steps', detail: '1. Read the folder\n2. Write notes\n3. Check the result', ok: true });
  await sleep(60);

  const bash = addStep({ kind: 'bash', label: '$ ls -1', detail: 'ls -1', ok: true });
  await sleep(80);
  opts.onStepOutput(bash.id, 'flock-demo.md\n(other files untouched)');

  const body = `# Flock demo\n\n## Request\n\n${opts.prompt}\n\n## Notes\n\n- Ran on account: ${opts.accountLabel}\n- Turn at: ${new Date().toISOString()}\n- Steps: ${steps}\n`;
  const write = addStep({ kind: 'write', label: 'Write flock-demo.md', detail: `${body.split('\n').length} lines`, ok: true });
  await sleep(100);
  try {
    const fs = await import('node:fs');
    fs.mkdirSync(opts.workdir, { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
    opts.onStepOutput(write.id, `Wrote ${body.length} bytes to ${file}`);
  } catch (err) {
    opts.onStepOutput(write.id, `Could not write: ${String(err)}`);
  }

  if (opts.isConductor) {
    await say('Here is what I can do. Ask me to start an agent, list the agents or read one.\n\n');
    const listStep = addStep({ kind: 'result', label: 'Flock actions', detail: 'list', ok: true });
    opts.onStepOutput(listStep.id, 'list');
  } else {
    await say(
      `Done. I wrote \`flock-demo.md\` in the project folder with your request inside.\n\n` +
        `This is the demo agent: it runs because the \`claude\` command is not on this machine. ` +
        `Install Claude Code, then add an account in the Accounts panel, and this chat runs Claude for real.\n`,
    );
  }

  return { ok: true, usage: { inputTokens: 120 + opts.prompt.length, outputTokens }, lines: body.split('\n').length, text: '' };
}

export function demoTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  return clean.length > 48 ? `${clean.slice(0, 45)}…` : clean || 'New agent';
}

export function digestChat(chat: Chat, messages = 12): string {
  const parts = chat.messages
    .filter((m) => m.role !== 'system')
    .slice(-messages)
    .map((m) => {
      const steps = (m.steps || [])
        .slice(-25)
        .map((s) => `  - ${s.label}${s.ok === false ? ' (failed)' : ''}`)
        .join('\n');
      const text = (m.text || '').slice(0, 1200);
      return `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${text}${steps ? `\n  Steps:\n${steps}` : ''}`;
    });
  return [
    '# Context carried over from another Claude account',
    '',
    'The previous account hit its usage limit. Carry on with the same work, in the same folder.',
    '',
    '## Conversation so far',
    '',
    parts.join('\n\n'),
  ].join('\n');
}

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function messageSummary(m: ChatMessage): string {
  return m.text.replace(/\s+/g, ' ').trim().slice(0, 160);
}
