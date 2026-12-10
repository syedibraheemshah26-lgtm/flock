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
  // The studio sends its own brief. The demo agent answers with a real shot, so
  // the whole studio works before any account is connected.
  if (opts.prompt.includes('You are the Flock animation studio')) {
    return runStudioDemo(opts);
  }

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

async function runStudioDemo(opts: {
  prompt: string;
  accountLabel: string;
  onText: (chunk: string) => void;
  onStep: (step: Step) => void;
  onStepOutput: (stepId: string, output: string) => void;
  shouldStop: () => boolean;
}): Promise<DemoResult> {
  const request = (opts.prompt.match(/Request:\s*([\s\S]*)$/)?.[1] || 'A short animated title').trim().slice(0, 120);
  const styleName = (opts.prompt.match(/Style:\s*([^.\n]+)/)?.[1] || 'Minimal Mono').trim();
  const palette = (opts.prompt.match(/Palette:\s*([^\n]+)/)?.[1] || '#0b0b0c, #ffffff, #ff4d2e, #8b8b8f, #f5f5f4')
    .split(',').map((c) => c.trim()).filter(Boolean);
  const [bg = '#0b0b0c', fg = '#ffffff', accent = '#ff4d2e', muted = '#8b8b8f'] = palette;
  const words = request.replace(/[<>"`]/g, '').split(/\s+/).slice(0, 9).join(' ');

  const step: Step = { id: newId('step'), kind: 'think', label: `Plan a shot in ${styleName}`, at: now(), ok: true };
  opts.onStep(step);
  await sleep(90);
  opts.onStepOutput(step.id, `Request: ${words}\nPalette: ${palette.join(' ')}\nLength: 8s, looped`);
  if (opts.shouldStop()) return { ok: false, usage: { inputTokens: 0, outputTokens: 0 }, lines: 0, text: '' };

  opts.onText('Here is the shot. It loops at 8 seconds.\n\n```html\n');
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:${bg};overflow:hidden;font-family:ui-sans-serif,system-ui,sans-serif}
  .stage{position:absolute;inset:0;display:grid;place-items:center;color:${fg}}
  .card{text-align:center;padding:0 8%}
  .kicker{font-size:1.6vmin;letter-spacing:.34em;text-transform:uppercase;color:${accent};opacity:0;animation:up .7s .1s forwards}
  h1{font-size:7.4vmin;line-height:1.02;letter-spacing:-.03em;margin:.35em 0 0;font-weight:600}
  h1 span{display:inline-block;opacity:0;transform:translateY(.6em);animation:up .8s forwards}
  .rule{width:12vmin;height:.35vmin;background:${accent};margin:1.6em auto 0;transform:scaleX(0);transform-origin:left;animation:grow 1.1s 1.1s forwards}
  .sub{font-size:1.9vmin;color:${muted};margin-top:1.2em;opacity:0;animation:up .9s 1.5s forwards}
  .dot{position:absolute;width:1.2vmin;height:1.2vmin;border-radius:50%;background:${accent};animation:drift 8s linear infinite}
  @keyframes up{to{opacity:1;transform:none}}
  @keyframes grow{to{transform:scaleX(1)}}
  @keyframes drift{0%{transform:translate(0,0);opacity:.15}50%{opacity:.5}100%{transform:translate(6vmin,-4vmin);opacity:.15}}
</style></head><body><div class="stage"><span class="dot" style="left:14%;top:22%"></span><span class="dot" style="right:16%;bottom:24%;animation-delay:2s"></span>
<div class="card"><div class="kicker">${styleName}</div><h1>${words.split(' ').map((w, i) => `<span style="animation-delay:${0.25 + i * 0.07}s">${w}</span>`).join(' ')}</h1>
<div class="rule"></div><div class="sub">Made in the Flock studio · demo agent</div></div></div></body></html>`;
  for (const chunk of html.match(/[\s\S]{1,220}/g) || []) {
    if (opts.shouldStop()) break;
    opts.onText(chunk);
    await sleep(6);
  }
  opts.onText('\n```\n\nThe demo agent wrote this shot. Connect Claude Code, Codex or OpenCode for a full turn.\n');
  return { ok: true, usage: { inputTokens: 200, outputTokens: html.length / 4 }, lines: html.split('\n').length, text: '' };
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
