import { useEffect, useMemo, useState } from 'react';
import type { Chat } from '../shared/types';
import { api } from './api';
import { ChatPanel } from './Chat';
import { useUi } from './ui';

const initials = (text: string) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || '?';

/**
 * Solo: one agent at a time, with room to work. The rail on the left holds the
 * agents of this project; the window holds the one you picked.
 */
export function SoloView() {
  const ui = useUi();
  const { state } = ui;
  const [projectId, setProjectId] = useState(() => localStorage.getItem('flock.solo.project') || state.projects[0]?.id || '');
  const [chatId, setChatId] = useState<string | null>(() => localStorage.getItem('flock.solo.chat'));

  const project = state.projects.find((p) => p.id === projectId) || state.projects[0];
  const chats = useMemo(
    () => state.chats.filter((c) => c.projectId === project?.id).sort((a, b) => b.updatedAt - a.updatedAt),
    [state.chats, project?.id],
  );
  const chat = state.chats.find((c) => c.id === chatId);

  useEffect(() => {
    if (project?.id) localStorage.setItem('flock.solo.project', project.id);
  }, [project?.id]);

  useEffect(() => {
    if (!chats.length) {
      setChatId(null);
      return;
    }
    if (!chatId || !chats.some((c) => c.id === chatId)) setChatId(chats[0].id);
  }, [chats, chatId]);

  useEffect(() => {
    if (chatId) localStorage.setItem('flock.solo.chat', chatId);
  }, [chatId]);

  const newAgent = async () => {
    if (!project) return;
    const created = await api.post<Chat>('/api/chats', { projectId: project.id, title: 'New agent', permission: chat?.permission || 'acceptEdits' });
    ui.refresh();
    setChatId(created.id);
  };

  const account = state.accounts.find((a) => a.id === chat?.accountId);
  const provider = state.providers.find((p) => p.id === chat?.providerId);
  const cooling = state.accounts.filter((a) => a.state === 'cooling');

  return (
    <div className="solo">
      <div className="solo-rail">
        <div className="solo-rail-head" title="Project">
          <select
            value={project?.id || ''}
            onChange={(e) => { setProjectId(e.target.value); setChatId(null); }}
            aria-label="Project"
          >
            {state.projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div className="solo-list">
          {chats.map((c) => (
            <button
              key={c.id}
              className={`solo-avatar${c.id === chatId ? ' active' : ''}`}
              title={`${c.title}${c.lastError ? ' · needs a hand' : ''}`}
              onClick={() => setChatId(c.id)}
            >
              <span>{initials(c.title)}</span>
              <i className={c.status === 'running' ? 'run' : c.lastError ? 'err' : 'ok'} />
            </button>
          ))}
        </div>
        <button className="solo-avatar add" title="New agent" onClick={() => void newAgent()}>+</button>
        <div className="grow" />
        <button className="solo-avatar ghost" title="Back to the canvas" onClick={() => { const canvas = state.canvases.find((c) => c.id === project?.defaultCanvasId) || state.canvases.find((c) => c.projectId === project?.id); if (canvas) ui.openView({ kind: 'canvas', id: canvas.id }); }}>
          ▦
        </button>
      </div>

      <div className="solo-main">
        <div className="solo-head">
          <div className="solo-title">
            <b>{chat?.title || 'Solo'}</b>
            <div className="hint">
              {provider ? `${provider.name} · ${provider.model}` : `Claude Code · ${chat?.model || 'sonnet'}`}
              {account ? ` · ${account.label}` : ''}
              {chat?.status === 'running' ? ' · working' : ''}
            </div>
          </div>
          <div className="grow" />
          {cooling.length ? (
            <button
              className="btn tiny"
              title="Use the account that frees up first, now"
              onClick={async () => {
                await api.post(`/api/accounts/${cooling[0].id}/resume`);
                ui.refresh();
                ui.toast(`${cooling[0].label} is ready again.`);
              }}
            >
              {cooling.length} cooling · wake {cooling[0].label}
            </button>
          ) : null}
          <button className="btn tiny" onClick={() => ui.openPanel('providers')}>Models</button>
          <button className="btn tiny" onClick={() => ui.openPanel('accounts')}>Accounts</button>
          <button className="btn tiny primary" onClick={() => void newAgent()}>New agent</button>
        </div>

        {chat ? (
          <div className="solo-chat">
            <ChatPanel chatId={chat.id} full />
          </div>
        ) : (
          <div className="solo-empty">
            <div className="solo-empty-inner">
              <h2>One agent, one job.</h2>
              <p className="hint">
                Solo keeps a single agent in front of you. It runs Claude Code on your account stack, or any
                OpenAI-compatible model you add. When an account hits its limit, the next one carries on by itself.
              </p>
              <button className="btn primary" onClick={() => void newAgent()}>Start an agent</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
