import type { Chat } from '../shared/types';
import { api, timeAgo } from './api';
import { useUi } from './ui';

// The first screen. Three plain choices, then the setup steps that are still
// open. No jargon: an agent, an animation, a board.
export function HomeView() {
  const ui = useUi();
  const { state } = ui;
  const project = state.projects[0];
  const engines = state.engines.filter((e) => e.found);
  const ready = state.accounts.filter((a) => a.state === 'ready').length;
  const cooling = state.accounts.filter((a) => a.state === 'cooling').length;
  const shots = state.shots;
  const recent = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);

  const startAgent = async () => {
    if (!project) {
      ui.openPanel('project');
      return;
    }
    const chat = await api.post<Chat>('/api/chats', {
      projectId: project.id,
      title: 'New agent',
      engine: engines[0]?.id || 'demo',
      model: engines[0]?.id === 'claude' ? 'sonnet' : engines[0]?.id === 'codex' ? 'gpt-5-codex' : '',
    });
    ui.refresh();
    ui.openView({ kind: 'chat', id: chat.id });
  };

  const openBoard = () => {
    if (!project) return ui.openPanel('project');
    const canvas = state.canvases.find((c) => c.id === project.defaultCanvasId) || state.canvases.find((c) => c.projectId === project.id);
    if (canvas) ui.openView({ kind: 'canvas', id: canvas.id });
  };

  return (
    <div className="home">
      <header className="home-top">
        <div>
          <div className="home-eyebrow"><span className="spark" />Your workspace</div>
          <h1>What do you want to do?</h1>
          <p>
            {engines.length
              ? `Ready with ${engines.map((e) => e.label).join(', ')}.`
              : 'No agent program found yet. You can still try the demo agent.'}
          </p>
        </div>
        <span className={`badge home-ready ${ready ? 'ok' : 'warn'}`}>{ready} account{ready === 1 ? '' : 's'} ready{cooling ? ` · ${cooling} cooling` : ''}</span>
      </header>

      <div className="home-cards">
        <button className="home-card" onClick={() => void startAgent()}>
          <span className="home-card-top">
            <span className="home-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/><circle cx="12" cy="12" r="3.4"/></svg></span>
            <b>Build something with an agent</b>
          </span>
          <span className="home-card-text">Ask for a change. The agent edits files in your project folder. You can undo any turn with ↶.</span>
          <span className="home-go">Start an agent →</span>
        </button>

        <button className="home-card" onClick={() => ui.openView({ kind: 'studio', id: 'studio' })}>
          <span className="home-card-top">
            <span className="home-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 9-7 9-7-9 7-9Z"/><path d="M5 12h14"/></svg></span>
            <b>Make an animation</b>
          </span>
          <span className="home-card-text">Write one line about the shot, pick a look, and get a moving scene you can save as video.</span>
          <span className="home-go">{shots.length ? `Open the studio (${shots.length} shot${shots.length === 1 ? '' : 's'}) →` : 'Open the studio →'}</span>
        </button>

        <button className="home-card" onClick={openBoard}>
          <span className="home-card-top">
            <span className="home-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg></span>
            <b>Open your board</b>
          </span>
          <span className="home-card-text">All chats, notes and cards on one canvas. Drag them around and zoom out for the big picture.</span>
          <span className="home-go">Open the board →</span>
        </button>
      </div>

      <section className="home-setup">
        <h2>Set up</h2>
        <div className="setup-row">
          <span className={`dot ${engines.length ? 'ok' : 'warn'}`} />
          <div className="grow">
            <b>An agent program</b>
            <div className="hint">
              {engines.length
                ? engines.map((e) => `${e.label}${e.version && e.version !== 'installed' ? ` ${e.version}` : ''}`).join(' · ')
                : 'Install Claude Code, Codex or OpenCode once. Flock finds it by itself.'}
            </div>
          </div>
          <button className="btn tiny" onClick={() => ui.openPanel('engines')}>{engines.length ? 'Manage' : 'See how'}</button>
        </div>
        <div className="setup-row">
          <span className={`dot ${ready ? 'ok' : 'warn'}`} />
          <div className="grow">
            <b>Accounts</b>
            <div className="hint">
              {ready
                ? `${ready} ready${cooling ? `, ${cooling} cooling until a limit resets` : ''}. When one runs out, the next one carries on.`
                : 'Sign in with one account. Add more accounts to stack free daily limits.'}
            </div>
          </div>
          <button className="btn tiny" onClick={() => ui.openPanel('engines')}>{state.accounts.length ? 'Open' : 'Add one'}</button>
        </div>
        <div className="setup-row">
          <span className={`dot ${state.providers.length ? 'ok' : ''}`} />
          <div className="grow">
            <b>Your own model</b>
            <div className="hint">
              {state.providers.length
                ? `${state.providers.length} endpoint${state.providers.length === 1 ? '' : 's'} connected.`
                : 'Optional. Any OpenAI-compatible endpoint, such as Ollama or OpenRouter.'}
            </div>
          </div>
          <button className="btn tiny" onClick={() => ui.openPanel('providers')}>{state.providers.length ? 'Manage' : 'Add'}</button>
        </div>
      </section>

      {recent.length ? (
        <section className="home-recent">
          <h2>Pick up where you left off</h2>
          <div className="recent-row">
            {recent.map((c) => (
              <button key={c.id} className="recent-chip" onClick={() => ui.openView({ kind: 'chat', id: c.id })}>
                <span className={`dot ${c.status === 'running' ? 'run' : c.lastError ? 'err' : 'ok'}`} />
                <span className="name">{c.title}</span>
                <span className="when">{timeAgo(c.updatedAt)}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <footer className="home-foot">
        <button className="btn tiny ghost" onClick={() => ui.openPanel('help')}>How Flock works</button>
        <button className="btn tiny ghost" onClick={() => ui.openPanel('settings')}>Settings</button>
      </footer>
    </div>
  );
}