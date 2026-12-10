import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, Chat, ChatMessage, Canvas, Project, ServerEvent } from '../shared/types';
import { api, openSocket, termBus, timeAgo } from './api';
import { CanvasView, FocusView } from './Canvas';
import { ChatPanel } from './Chat';
import { HtmlCardBody, NoteBody, TerminalBody, WebBody } from './Cards';
import { Palette, Panels } from './Panels';
import { SoloView } from './Solo';
import { useUi, viewKey, UiCtx, type PanelKind, type View } from './ui';

interface Tab {
  key: string;
  view: View;
  title: string;
  projectId?: string;
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeKey, setActiveKey] = useState('');
  const [splitKey, setSplitKey] = useState('');
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: string; text: string; level: 'info' | 'warn' | 'error' }[]>([]);
  const [sideOpen, setSideOpen] = useState(false);
  const [wsUp, setWsUp] = useState(true);
  const [projectId, setProjectId] = useState('');
  const refreshTimer = useRef<number | null>(null);
  const started = useRef(false);

  const refresh = useCallback(() => {
    if (refreshTimer.current) return;
    refreshTimer.current = window.setTimeout(async () => {
      refreshTimer.current = null;
      try {
        const next = await api.state();
        setState(next);
      } catch (err) {
        console.error(err);
      }
    }, 120);
  }, []);

  const toast = useCallback((text: string, level: 'info' | 'warn' | 'error' = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, text, level }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  const setChat = useCallback((chat: Chat) => {
    setState((s) => {
      if (!s) return s;
      const exists = s.chats.some((c) => c.id === chat.id);
      return { ...s, chats: exists ? s.chats.map((c) => (c.id === chat.id ? chat : c)) : [...s.chats, chat] };
    });
  }, []);

  const mergeStreamMessage = useCallback((chatId: string, message: ChatMessage) => {
    setState((s) => {
      if (!s) return s;
      return {
        ...s,
        chats: s.chats.map((c) => {
          if (c.id !== chatId) return c;
          const exists = c.messages.some((m) => m.id === message.id);
          return { ...c, messages: exists ? c.messages.map((m) => (m.id === message.id ? message : m)) : [...c.messages, message] };
        }),
      };
    });
  }, []);

  useEffect(() => {
    let alive = true;
    api.state().then((s) => { if (alive) setState(s); }).catch((e) => toast(String(e), 'error'));
    const stop = openSocket((event: ServerEvent) => {
      if (event.type === 'state') refresh();
      else if (event.type === 'chat') setChat(event.chat);
      else if (event.type === 'stream') mergeStreamMessage(event.chatId, event.message);
      else if (event.type === 'notice') toast(event.text, event.level === 'warn' ? 'warn' : event.level === 'error' ? 'error' : 'info');
      else if (event.type === 'term') termBus.emit(event.runId, event.chunk, event.done, event.code);
    }, setWsUp);
    return () => { alive = false; stop(); };
  }, [refresh, setChat, mergeStreamMessage, toast]);

  // Some proxies (and the phone remote) drop the WebSocket. Poll while it is down
  // so turns still stream, in 2 second steps.
  useEffect(() => {
    if (wsUp) return;
    const timer = window.setInterval(() => {
      api.state().then(setState).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [wsUp]);

  // First view: the main canvas of the first project.
  useEffect(() => {
    if (!state || started.current) return;
    started.current = true;
    const project = state.projects[0];
    if (!project) return;
    setProjectId(project.id);
    const canvas = state.canvases.find((c) => c.id === project.defaultCanvasId) || state.canvases.find((c) => c.projectId === project.id);
    if (canvas) {
      const key = `canvas:${canvas.id}`;
      setTabs([{ key, view: { kind: 'canvas', id: canvas.id }, title: canvas.name, projectId: project.id }]);
      setActiveKey(key);
    }
  }, [state]);

  // Theme + look.
  useEffect(() => {
    if (!state) return;
    const settings = state.settings;
    const apply = (mode: 'dark' | 'light') => {
      document.documentElement.dataset.theme = mode;
    };
    if (settings.theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      apply(mq.matches ? 'light' : 'dark');
      const on = (e: MediaQueryListEvent) => apply(e.matches ? 'light' : 'dark');
      mq.addEventListener('change', on);
      return () => mq.removeEventListener('change', on);
    }
    apply(settings.theme);
  }, [state?.settings.theme]);

  useEffect(() => {
    if (!state) return;
    document.documentElement.dataset.skin = state.settings.skin;
    document.documentElement.dataset.ui = state.settings.uiTheme || 'midnight';
    document.documentElement.style.setProperty('--card-opacity-pct', String(Math.round(state.settings.cardOpacity * 100)));
  }, [state?.settings.skin, state?.settings.uiTheme, state?.settings.cardOpacity]);

  const titleFor = useCallback((view: View, s: AppState): string => {
    switch (view.kind) {
      case 'canvas': return s.canvases.find((c) => c.id === view.id)?.name || 'Canvas';
      case 'chat': return s.chats.find((c) => c.id === view.id)?.title || 'Agent';
      case 'note': return s.notes.find((n) => n.id === view.id)?.title || 'Note';
      case 'card': return s.cards.find((c) => c.id === view.id)?.title || 'Card';
      case 'web': return view.meta || 'Web';
      case 'terminal': return 'Terminal';
      case 'focus': return view.meta ? `Focus · ${view.meta.split(',').length} agents` : 'Focus';
      case 'solo': return 'Solo';
      default: return 'View';
    }
  }, []);

  const openView = useCallback((view: View) => {
    if (!state) return;
    const key = viewKey(view);
    setTabs((t) => (t.some((x) => x.key === key) ? t : [...t, { key, view, title: titleFor(view, state), projectId: view.kind === 'canvas' ? state.canvases.find((c) => c.id === view.id)?.projectId : state.projects.find((p) => p.id === projectId)?.id }]));
    setActiveKey(key);
  }, [state, titleFor, projectId]);

  const closeView = useCallback((key: string) => {
    setTabs((t) => t.filter((x) => x.key !== key));
    setActiveKey((k) => (k === key ? '' : k));
    setSplitKey((k) => (k === key ? '' : k));
  }, []);

  // Refresh titles when data changes.
  useEffect(() => {
    if (!state) return;
    setTabs((t) => t.map((tab) => {
      const title = titleFor(tab.view, state);
      return tab.title === title ? tab : { ...tab, title };
    }));
  }, [state, titleFor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setPaletteOpen(false);
        setPanel(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ui = useMemo(() => ({
    state: state ?? ({} as AppState),
    refresh,
    openView,
    closeView,
    toast,
    setChat,
    openPanel: setPanel,
  }), [state, refresh, openView, closeView, toast, setChat]);

  if (!state) {
    return <div className="empty">Opening Flock…</div>;
  }

  const project = state.projects.find((p) => p.id === projectId) || state.projects[0];
  const active = tabs.find((t) => t.key === activeKey) || tabs[0];
  const split = tabs.find((t) => t.key === splitKey && t.key !== active?.key);

  return (
    <UiCtx.Provider value={ui}>
      <div className={`app${state.settings.canvasOnly ? ' canvas-only' : ''}`}>
        <Sidebar
          state={state}
          project={project}
          activeKey={active?.key}
          open={sideOpen}
          onClose={() => setSideOpen(false)}
          onPickProject={(p) => {
            setProjectId(p.id);
            const canvas = state.canvases.find((c) => c.id === p.defaultCanvasId) || state.canvases.find((c) => c.projectId === p.id);
            if (canvas) openView({ kind: 'canvas', id: canvas.id });
          }}
        />

        <div className="main">
          <div className="tabbar">
            <button className="icon-btn" title="Sidebar" onClick={() => setSideOpen((v) => !v)}>☰</button>
            {tabs.map((tab) => (
              <div
                key={tab.key}
                className={`tab${tab.key === active?.key ? ' active' : ''}`}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('text/flock-tab', tab.key)}
                onClick={() => setActiveKey(tab.key)}
                onAuxClick={(e) => { if (e.button === 1) closeView(tab.key); }}
              >
                <span>{tab.title}</span>
                {tab.key === splitKey ? <span className="badge accent" title="Also open in the second pane">⇥</span> : null}
                <button className="icon-btn x" onClick={(e) => { e.stopPropagation(); closeView(tab.key); }}>×</button>
              </div>
            ))}
            <div className="grow" />
            <button className="btn tiny ghost" title="One agent at a time, full window" onClick={() => openView({ kind: 'solo', id: 'solo' })}>Solo</button>
            <button className="btn tiny ghost" title="Find and go to anything (Ctrl+K)" onClick={() => setPaletteOpen(true)}>Find <span className="kbd">⌘K</span></button>
            <button
              className="btn tiny ghost"
              title="Show the active tab in a second pane"
              onClick={() => setSplitKey(active?.key || '')}
              disabled={!active}
            >
              Split
            </button>
            <button
              className="btn tiny ghost"
              title="Canvas only: hide the sidebar and tabs"
              onClick={() => { void api.patch('/api/settings', { canvasOnly: !state.settings.canvasOnly }).then(refresh); }}
            >
              {state.settings.canvasOnly ? 'Show UI' : 'Quiet'}
            </button>
          </div>

          <div
            className="panes"
            onDragOver={(e) => { if (e.dataTransfer.types.includes('text/flock-tab')) e.preventDefault(); }}
            onDrop={(e) => {
              const key = e.dataTransfer.getData('text/flock-tab');
              if (key) { e.preventDefault(); setSplitKey(key); }
            }}
          >
            <div className="pane">
              {active ? <ViewHost view={active.view} /> : <div className="empty">Open a canvas from the sidebar, or press <span className="kbd">⌘K</span>.</div>}
            </div>
            {split ? (
              <div className="pane">
                <div className="focus-bar">
                  <span className="badge accent">side by side</span>
                  <span style={{ color: 'var(--muted)' }}>{split.title}</span>
                  <div className="grow" />
                  <button className="icon-btn" onClick={() => setSplitKey('')} title="Close this pane">×</button>
                </div>
                <ViewHost view={split.view} />
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <Panels panel={panel} onClose={() => setPanel(null)} project={project} />
      {paletteOpen ? <Palette onClose={() => setPaletteOpen(false)} /> : null}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.level === 'warn' ? 'warn' : t.level === 'error' ? 'error' : ''}`}>{t.text}</div>
        ))}
      </div>
    </UiCtx.Provider>
  );
}

function ViewHost({ view }: { view: View }) {
  const ui = useUi();
  const { state } = ui;
  if (view.kind === 'canvas') {
    const canvas = state.canvases.find((c) => c.id === view.id);
    const project = state.projects.find((p) => p.id === canvas?.projectId);
    if (!canvas || !project) return <div className="empty">This canvas is gone.</div>;
    return <CanvasView canvas={canvas} project={project} />;
  }
  if (view.kind === 'solo') return <SoloView />;
  if (view.kind === 'focus') {
    const ids = (view.meta || '').split(',').filter(Boolean);
    const canvas = state.canvases.find((c) => c.id === view.id);
    return <FocusView canvas={canvas} chatIds={ids} />;
  }
  if (view.kind === 'chat') {
    const chat = state.chats.find((c) => c.id === view.id);
    if (!chat) return <div className="empty">This agent is gone.</div>;
    return (
      <div className="pane">
        <div className="focus-bar">
          <b>{chat.title}</b>
          <span className="badge">{chat.model}</span>
          <span className={`badge ${chat.status === 'running' ? 'accent' : ''}`}>{chat.status}</span>
          <div className="grow" />
          <span className="hint">in {state.projects.find((p) => p.id === chat.projectId)?.folder}</span>
        </div>
        <ChatPanel chatId={chat.id} full />
      </div>
    );
  }
  if (view.kind === 'note') {
    const note = state.notes.find((n) => n.id === view.id);
    if (!note) return <div className="empty">This note is gone.</div>;
    return (
      <div className="pane" style={{ background: 'var(--panel)' }}>
        <NoteBody noteId={note.id} full />
      </div>
    );
  }
  if (view.kind === 'card') {
    return (
      <div className="pane">
        <div className="focus-bar"><b>{state.cards.find((c) => c.id === view.id)?.title}</b><div className="grow" /></div>
        <HtmlCardBody cardId={view.id} />
      </div>
    );
  }
  if (view.kind === 'web') {
    return <WebBody url={view.meta || 'http://localhost:5173'} />;
  }
  return <TerminalBody projectId={state.projects.find((p) => p.id === view.id)?.id || ''} />;
}

function Sidebar(props: {
  state: AppState;
  project?: Project;
  activeKey?: string;
  open: boolean;
  onClose: () => void;
  onPickProject: (p: Project) => void;
}) {
  const ui = useUi();
  const { state, project } = props;
  const chats = state.chats.filter((c) => c.projectId === project?.id);
  const canvases = state.canvases.filter((c) => c.projectId === project?.id);
  const running = chats.filter((c) => c.status === 'running');
  const recents = chats.filter((c) => c.status !== 'running').sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);

  const newAgent = async (conductor = false) => {
    if (!project) return;
    const chat = await api.post<Chat>('/api/chats', { projectId: project.id, title: conductor ? 'Flock assistant' : 'New agent', isConductor: conductor });
    const canvas = state.canvases.find((c) => c.id === project.defaultCanvasId) || canvases[0];
    if (canvas) {
      const maxZ = canvas.cards.reduce((m, c) => Math.max(m, c.z), 0);
      const rightEdge = canvas.cards.reduce((m, c) => Math.max(m, c.x + c.w), 0);
      const cards = [...canvas.cards, {
        id: `c_${Math.random().toString(36).slice(2, 9)}`,
        kind: 'chat' as const,
        x: canvas.cards.length ? rightEdge + 40 : 60,
        y: 60,
        w: 440,
        h: 540,
        z: maxZ + 1,
        targetId: chat.id,
      }];
      await api.patch(`/api/canvases/${canvas.id}`, { cards });
    }
    ui.refresh();
    ui.openView({ kind: 'chat', id: chat.id });
  };

  return (
    <aside className={`side${props.open ? ' open' : ''}`}>
      <div className="brand">
        <div className="logo" />
        <div>Flock</div>
        <small>v{state.version}</small>
        <div style={{ flex: 1 }} />
        <span className={`badge ${state.runner === 'claude' ? 'ok' : 'warn'}`} title={state.runner === 'claude' ? 'Claude Code found' : 'No claude command found: the demo agent runs'}>
          {state.runner}
        </span>
      </div>

      <div className="side-scroll">
        <button
          className="side-solo"
          onClick={() => { ui.openView({ kind: 'solo', id: 'solo' }); props.onClose(); }}
          title="One agent at a time, with a rail of agents"
        >
          <span className="side-solo-mark">◐</span>
          <span>
            <b>Solo</b>
            <small>one agent at a time</small>
          </span>
        </button>

        <h4>Projects <button title="New project" onClick={() => ui.openPanel('project')}>+</button></h4>
        {state.projects.map((p) => (
          <button key={p.id} className={`side-item${p.id === project?.id ? ' active' : ''}`} onClick={() => { props.onPickProject(p); props.onClose(); }}>
            <span className="dot" />
            <span className="name">{p.name}</span>
          </button>
        ))}

        {project ? (
          <>
            <h4>Canvases <button title="New canvas" onClick={() => ui.openPanel('canvas')}>+</button></h4>
            {canvases.map((canvas: Canvas) => (
              <button
                key={canvas.id}
                className={`side-item${props.activeKey === `canvas:${canvas.id}` ? ' active' : ''}`}
                onClick={() => { ui.openView({ kind: 'canvas', id: canvas.id }); props.onClose(); }}
              >
                <span className="name">{canvas.name}</span>
                <span className="when">{canvas.cards.length}</span>
              </button>
            ))}

            <h4>Working now <button title="New agent" onClick={() => void newAgent()}>+</button></h4>
            {running.length === 0 ? <div className="hint" style={{ padding: '2px 8px' }}>Nothing running.</div> : null}
            {running.map((c) => (
              <button key={c.id} className="side-item" onClick={() => { ui.openView({ kind: 'chat', id: c.id }); props.onClose(); }}>
                <span className="dot run" />
                <span className="name">{c.title}</span>
              </button>
            ))}

            <h4>Just finished</h4>
            {recents.map((c) => (
              <button key={c.id} className="side-item" onClick={() => { ui.openView({ kind: 'chat', id: c.id }); props.onClose(); }}>
                <span className={`dot ${c.lastError ? 'err' : 'ok'}`} />
                <span className="name">{c.title}</span>
                <span className="when">{timeAgo(c.updatedAt)}</span>
              </button>
            ))}

            <h4>Notes <button title="New note" onClick={async () => { await api.post('/api/notes', { title: 'Note', body: '' }); ui.refresh(); }}>+</button></h4>
            {state.notes.map((n) => (
              <button key={n.id} className="side-item" onClick={() => { ui.openView({ kind: 'note', id: n.id }); props.onClose(); }}>
                <span className="name">{n.title}</span>
              </button>
            ))}

            <h4>Cards <button title="New card" onClick={async () => { await api.post('/api/cards', { title: 'Card', html: '<h2>New card</h2><p>Edit me in vault/cards.</p>' }); ui.refresh(); }}>+</button></h4>
            {state.cards.map((c) => (
              <button key={c.id} className="side-item" onClick={() => { ui.openView({ kind: 'card', id: c.id }); props.onClose(); }}>
                <span className="name">{c.title}</span>
              </button>
            ))}

            <h4>Assistant</h4>
            <button className="side-item" onClick={() => void newAgent(true)}>
              <span className="name">Start the Flock assistant</span>
            </button>
          </>
        ) : null}
      </div>

      <div className="side-foot">
        <button className="btn tiny" onClick={() => ui.openPanel('accounts')}>Accounts <span className={`badge ${state.accounts.some((a) => a.state === 'ready') ? 'ok' : 'warn'}`}>{state.accounts.filter((a) => a.state === 'ready').length}/{state.accounts.length}</span></button>
        <button className="btn tiny ghost" title="Settings" onClick={() => ui.openPanel('settings')}>⚙</button>
      </div>
    </aside>
  );
}
