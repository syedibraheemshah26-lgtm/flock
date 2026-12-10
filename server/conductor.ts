import type { Chat } from '../shared/types';
import type { Runner } from './runner';
import { truncate } from './demo';
import type { Vault } from './vault';

// The conductor: a chat that is always there and drives the other agents. It
// answers like any agent but may also print a fenced `flock` JSON block. The
// server runs only the actions it knows, so a stray idea cannot do damage.

export interface ConductorAction {
  action: 'start' | 'list' | 'read' | 'stop' | 'note' | 'switch_account';
  title?: string;
  prompt?: string;
  chat?: string;
  text?: string;
  account?: string;
}

export function conductorBrief(vault: Vault, self: Chat): string {
  const agents = vault.chats
    .filter((c) => !c.isConductor && c.id !== self.id)
    .map((c) => `- ${c.title} [${c.id}] ${c.status}${c.accountId ? '' : ' (no account yet)'}${c.messages.length ? ` · last: ${truncate(c.messages[c.messages.length - 1].text, 90)}` : ''}`)
    .join('\n');
  return [
    'You are Flock, the always-on assistant inside the Flock workspace.',
    'You do not edit code yourself. You start and check the other agents.',
    '',
    'To act, end your reply with one fenced block like this:',
    '```flock',
    '{"actions":[{"action":"start","title":"Fix the header","prompt":"Fix the header layout"}],}',
    '```',
    'Actions:',
    '- start {title, prompt}',
    '- list',
    '- read {chat}  (title or id)',
    '- stop {chat}',
    '- switch_account {chat, account}  (account label)',
    '- note {title, text}',
    '',
    'Agents now:',
    agents || '(none yet)',
  ].join('\n');
}

export function parseActions(reply: string): ConductorAction[] {
  const out: ConductorAction[] = [];
  const blocks = reply.match(/```(?:flock|json)?\s*([\s\S]*?)```/g) || [];
  for (const raw of blocks) {
    const body = raw.replace(/^```(?:flock|json)?/, '').replace(/```$/, '').trim();
    if (!body.includes('"action"')) continue;
    try {
      const parsed = JSON.parse(body) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && 'actions' in parsed
          ? (parsed as { actions: unknown }).actions
          : [parsed];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && typeof item === 'object' && typeof (item as { action?: unknown }).action === 'string') {
          out.push(item as ConductorAction);
        }
      }
    } catch {
      /* a broken block is ignored */
    }
  }
  return out.slice(0, 6);
}

export async function runActions(
  vault: Vault,
  runner: Runner,
  self: Chat,
  actions: ConductorAction[],
): Promise<string[]> {
  const results: string[] = [];
  const find = (needle?: string) => {
    if (!needle) return undefined;
    const q = needle.toLowerCase();
    const own = vault.chats.filter((c) => c.id !== self.id);
    return own.find((c) => c.id === needle) || own.find((c) => c.title.toLowerCase() === q) || own.find((c) => c.title.toLowerCase().includes(q));
  };

  for (const action of actions) {
    switch (action.action) {
      case 'start': {
        const project = vault.project(self.projectId);
        if (!project) {
          results.push('start: no project.');
          break;
        }
        const chat = vault.createChat(project.id, action.title || 'New agent', {
          permission: self.permission,
          model: self.model,
          accountId: self.accountId,
          autoSwitch: self.autoSwitch,
        });
        const canvas = vault.canvases.find((c) => c.id === project.defaultCanvasId) || vault.canvases.find((c) => c.projectId === project.id);
        if (canvas) {
          const maxZ = canvas.cards.reduce((m, c) => Math.max(m, c.z), 0);
          canvas.cards.push({ id: `c_${Math.random().toString(36).slice(2, 9)}`, kind: 'chat', x: 40 + canvas.cards.length * 30, y: 40 + canvas.cards.length * 24, w: 420, h: 520, z: maxZ + 1, targetId: chat.id });
          vault.saveCanvas(canvas);
        }
        if (action.prompt) void runner.send(chat.id, action.prompt);
        results.push(`start: "${chat.title}" is running${action.prompt ? '' : ' (empty)'}.`);
        break;
      }
      case 'list': {
        const agents = vault.chats
          .filter((c) => c.id !== self.id)
          .map((c) => `${c.title} — ${c.status}${c.messages.length ? ` · ${truncate(c.messages[c.messages.length - 1].text, 80)}` : ''}`);
        results.push(`list: ${agents.length ? `\n${agents.join('\n')}` : 'no agents yet'}.`);
        break;
      }
      case 'read': {
        const chat = find(action.chat);
        if (!chat) {
          results.push(`read: no agent called "${action.chat}".`);
          break;
        }
        const last = [...chat.messages].reverse().find((m) => m.role === 'assistant');
        results.push(`read "${chat.title}": ${last ? truncate(last.text || '(no text)', 700) : 'no reply yet'}.`);
        break;
      }
      case 'stop': {
        const chat = find(action.chat);
        if (!chat) {
          results.push(`stop: no agent called "${action.chat}".`);
          break;
        }
        runner.stop(chat.id);
        results.push(`stop: "${chat.title}" stopped.`);
        break;
      }
      case 'switch_account': {
        const chat = find(action.chat);
        const account = vault.accounts.find((a) => a.label.toLowerCase() === (action.account || '').toLowerCase());
        if (!chat || !account) {
          results.push('switch_account: chat or account not found.');
          break;
        }
        chat.accountId = account.id;
        chat.pinAccount = true;
        vault.saveChat(chat);
        results.push(`switch_account: "${chat.title}" now uses ${account.label}.`);
        break;
      }
      case 'note': {
        const note = vault.createNote(action.title || 'Note', action.text || '');
        results.push(`note: "${note.title}" saved.`);
        break;
      }
      default:
        results.push(`unknown action: ${String((action as { action?: string }).action)}`);
    }
  }
  return results;
}
