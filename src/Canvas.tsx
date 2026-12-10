import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Canvas, CanvasCard, Chat, Note, Project } from '../shared/types';
import { api } from './api';
import { ChatPanel } from './Chat';
import { HtmlCardBody, NoteBody, TerminalBody, WebBody } from './Cards';
import { useUi, viewKey } from './ui';

const SNAP = 8;
const snap = (n: number) => Math.round(n / SNAP) * SNAP;

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'drag'; sx: number; sy: number; ids: string[]; origins: Record<string, { x: number; y: number }> }
  | { kind: 'resize'; id: string; sx: number; sy: number; ow: number; oh: number }
  | { kind: 'marquee'; sx: number; sy: number; x: number; y: number };

export function CanvasView({ canvas, project }: { canvas: Canvas; project: Project }) {
  const ui = useUi();
  const { state } = ui;
  const [cards, setCards] = useState<CanvasCard[]>(canvas.cards);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [selected, setSelected] = useState<string[]>([]);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const interacting = useRef(false);
  const pendingSave = useRef<number | null>(null);

  gestureRef.current = gesture;

  useEffect(() => {
    if (interacting.current) return;
    setCards(canvas.cards);
  }, [canvas.id, canvas.updatedAt, canvas.cards]);

  const persist = useCallback((next: CanvasCard[]) => {
    setCards(next);
    if (pendingSave.current) window.clearTimeout(pendingSave.current);
    pendingSave.current = window.setTimeout(() => {
      pendingSave.current = null;
      void api.patch(`/api/canvases/${canvas.id}`, { cards: next });
    }, 220);
  }, [canvas.id]);

  const toCanvas = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left - pan.x) / zoom, y: (clientY - rect.top - pan.y) / zoom };
  }, [pan, zoom]);

  // --- gestures --------------------------------------------------------------
  useEffect(() => {
    if (!gesture) return;
    const onMove = (e: PointerEvent) => {
      const g = gestureRef.current;
      if (!g) return;
      if (g.kind === 'pan') {
        setPan({ x: g.ox + (e.clientX - g.sx), y: g.oy + (e.clientY - g.sy) });
      } else if (g.kind === 'drag') {
        const dx = (e.clientX - g.sx) / zoom;
        const dy = (e.clientY - g.sy) / zoom;
        setCards((cur) => cur.map((c) => (g.ids.includes(c.id) ? { ...c, x: snap((g.origins[c.id]?.x ?? c.x) + dx), y: snap((g.origins[c.id]?.y ?? c.y) + dy) } : c)));
      } else if (g.kind === 'resize') {
        const dw = (e.clientX - g.sx) / zoom;
        const dh = (e.clientY - g.sy) / zoom;
        setCards((cur) => cur.map((c) => (c.id === g.id ? { ...c, w: Math.max(260, snap(g.ow + dw)), h: Math.max(150, snap(g.oh + dh)) } : c)));
      } else if (g.kind === 'marquee') {
        const now = toCanvas(e.clientX, e.clientY);
        setMarquee({ x: Math.min(g.sx, now.x), y: Math.min(g.sy, now.y), w: Math.abs(now.x - g.sx), h: Math.abs(now.y - g.sy) });
      }
    };
    const onUp = (e: PointerEvent) => {
      const g = gestureRef.current;
      if (g?.kind === 'marquee' && marquee) {
        const hit = cards.filter((c) => c.x + c.w > marquee.x && c.x < marquee.x + marquee.w && c.y + c.h > marquee.y && c.y < marquee.y + marquee.h).map((c) => c.id);
        setSelected(e.shiftKey ? Array.from(new Set([...selected, ...hit])) : hit);
      }
      if ((g?.kind === 'drag' || g?.kind === 'resize') && cards) persist(cards);
      setGesture(null);
      setMarquee(null);
      window.setTimeout(() => { interacting.current = false; }, 60);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [gesture, cards, selected, marquee, zoom, persist, toCanvas]);

  const startPan = (e: React.PointerEvent) => {
    interacting.current = true;
    setGesture({ kind: 'pan', sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y });
  };

  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button === 1 || e.altKey || e.metaKey) {
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    const p = toCanvas(e.clientX, e.clientY);
    interacting.current = true;
    setSelected([]);
    setGesture({ kind: 'marquee', sx: p.x, sy: p.y, x: p.x, y: p.y });
    setMarquee({ x: p.x, y: p.y, w: 0, h: 0 });
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;
      const next = Math.min(2, Math.max(0.25, zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const scale = next / zoom;
      setPan({ x: cx - (cx - pan.x) * scale, y: cy - (cy - pan.y) * scale });
      setZoom(next);
      return;
    }
    setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
  };

  // --- fit / arrange ---------------------------------------------------------
  const fit = useCallback(() => {
    if (!cards.length || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const minX = Math.min(...cards.map((c) => c.x));
    const minY = Math.min(...cards.map((c) => c.y));
    const maxX = Math.max(...cards.map((c) => c.x + c.w));
    const maxY = Math.max(...cards.map((c) => c.y + c.h));
    const next = Math.min(1.4, Math.max(0.25, Math.min((rect.width - 60) / (maxX - minX), (rect.height - 60) / (maxY - minY))));
    setZoom(next);
    setPan({ x: 30 - minX * next, y: 30 - minY * next });
  }, [cards]);

  useLayoutEffect(() => { if (cards.length) fit(); /* first paint */ }, [canvas.id]);

  const arrange = () => {
    const ids = selected.length ? selected : cards.map((c) => c.id);
    const cols = 3;
    let i = 0;
    const next = cards.map((c) => {
      if (!ids.includes(c.id)) return c;
      const col = i % cols;
      const row = Math.floor(i / cols);
      i += 1;
      return { ...c, x: 40 + col * 460, y: 40 + row * 600 };
    });
    persist(next);
    ui.toast(`Arranged ${i} card${i === 1 ? '' : 's'}.`);
  };

  const addCard = async (kind: 'chat' | 'note' | 'card' | 'web' | 'terminal') => {
    const maxZ = cards.reduce((m, c) => Math.max(m, c.z), 0) + 1;
    // Place a new card to the right of everything already on the canvas.
    const rightEdge = cards.reduce((m, c) => Math.max(m, c.x + c.w), 0);
    const base = { id: `c_${Math.random().toString(36).slice(2, 9)}`, x: cards.length ? rightEdge + 40 : 60, y: 60, w: 440, h: 540, z: maxZ };
    if (kind === 'chat') {
      const chat = await api.post<Chat>('/api/chats', { projectId: project.id, title: 'New agent' });
      persist([...cards, { ...base, kind, targetId: chat.id }]);
      ui.refresh();
    } else if (kind === 'note') {
      const note = await api.post<Note>('/api/notes', { title: 'Note', body: '' });
      persist([...cards, { ...base, kind, w: 360, h: 260, targetId: note.id }]);
      ui.refresh();
    } else if (kind === 'card') {
      const card = await api.post<{ id: string }>('/api/cards', { title: 'Card', html: '<h2>Live card</h2><p>This is a file in your vault.</p>' });
      persist([...cards, { ...base, kind, w: 380, h: 280, targetId: card.id }]);
      ui.refresh();
    } else if (kind === 'web') {
      const url = window.prompt('Web page address', 'http://localhost:3000');
      if (!url) return;
      persist([...cards, { ...base, kind, w: 520, h: 420, targetId: url, url }]);
    } else {
      persist([...cards, { ...base, kind: 'terminal', w: 520, h: 280, targetId: project.id }]);
    }
  };

  const removeCard = (id: string) => persist(cards.filter((c) => c.id !== id));

  const startDrag = (e: React.PointerEvent, card: CanvasCard) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    const ids = selected.includes(card.id) ? selected : [card.id];
    if (!selected.includes(card.id)) setSelected([card.id]);
    const origins: Record<string, { x: number; y: number }> = {};
    for (const c of cards) if (ids.includes(c.id)) origins[c.id] = { x: c.x, y: c.y };
    interacting.current = true;
    setGesture({ kind: 'drag', sx: e.clientX, sy: e.clientY, ids, origins });
  };

  const chatById = (id?: string) => state.chats.find((c) => c.id === id);
  const flows = cards
    .map((c) => ({ card: c, chat: c.kind === 'chat' ? chatById(c.targetId) : undefined }))
    .filter((f) => f.chat?.flowTo)
    .map((f) => {
      const target = cards.find((c) => c.kind === 'chat' && c.targetId === f.chat!.flowTo);
      return target ? { from: f.card, to: target, chatId: f.chat!.id } : null;
    })
    .filter((x): x is { from: CanvasCard; to: CanvasCard; chatId: string } => Boolean(x));

  return (
    <div
      ref={wrapRef}
      className={`canvas-wrap${gesture?.kind === 'pan' ? ' panning' : ''}`}
      onPointerDown={onBackgroundDown}
      onWheel={onWheel}
      style={{
        backgroundImage: canvas.wallpaper && canvas.wallpaper !== 'none' && canvas.wallpaper.startsWith('http')
          ? `url(${canvas.wallpaper})`
          : undefined,
        backgroundSize: 'cover',
      }}
    >
      <div className="canvas-layer" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        {flows.map((f) => {
          const x1 = f.from.x + f.from.w / 2;
          const y1 = f.from.y + 40;
          const x2 = f.to.x + f.to.w / 2;
          const y2 = f.to.y + 40;
          const len = Math.hypot(x2 - x1, y2 - y1);
          const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
          return (
            <div
              key={`${f.from.id}-${f.to.id}`}
              className="flow-line"
              title="Flow: this reply goes to the next agent. Click to remove."
              style={{ left: x1, top: y1, width: len, transform: `rotate(${angle}deg)` }}
              onPointerDown={(e) => {
                e.stopPropagation();
                void api.patch(`/api/chats/${f.chatId}`, { flowTo: null }).then(() => ui.refresh());
              }}
            />
          );
        })}

        {cards.map((card) => (
          <CardFrame
            key={card.id}
            card={card}
            selected={selected.includes(card.id)}
            onHeadDown={(e) => startDrag(e, card)}
            onSelect={(e) => {
              if (e.shiftKey) setSelected((s) => (s.includes(card.id) ? s.filter((x) => x !== card.id) : [...s, card.id]));
              else setSelected([card.id]);
            }}
            onResizeStart={(e) => {
              e.stopPropagation();
              interacting.current = true;
              setGesture({ kind: 'resize', id: card.id, sx: e.clientX, sy: e.clientY, ow: card.w, oh: card.h });
            }}
            onRemove={() => removeCard(card.id)}
            onOpen={() => {
              if (card.kind === 'chat') ui.openView({ kind: 'chat', id: card.targetId || '' });
              else if (card.kind === 'note') ui.openView({ kind: 'note', id: card.targetId || '' });
              else if (card.kind === 'card') ui.openView({ kind: 'card', id: card.targetId || '' });
              else if (card.kind === 'web') ui.openView({ kind: 'web', id: card.id, meta: card.url });
              else ui.openView({ kind: 'terminal', id: project.id });
            }}
          />
        ))}
      </div>

      {marquee ? (
        <div
          className="marquee"
          style={{
            left: marquee.x * zoom + pan.x,
            top: marquee.y * zoom + pan.y,
            width: marquee.w * zoom,
            height: marquee.h * zoom,
          }}
        />
      ) : null}

      <div className="canvas-toolbar" onPointerDown={(e) => e.stopPropagation()}>
        <button className="btn tiny primary" onClick={() => void addCard('chat')}>+ Agent</button>
        <button className="btn tiny" onClick={() => void addCard('note')}>+ Note</button>
        <button className="btn tiny" onClick={() => void addCard('card')}>+ Card</button>
        <button className="btn tiny" onClick={() => void addCard('web')}>+ Web</button>
        <button className="btn tiny" onClick={() => void addCard('terminal')}>+ Terminal</button>
        <span style={{ width: 1, height: 18, background: 'var(--line)' }} />
        <button className="btn tiny ghost" onClick={arrange} title="Tidy the selected cards, or all of them">Arrange</button>
        <button
          className="btn tiny ghost"
          title="Show the selected agents full screen"
          onClick={() => {
            const ids = (selected.length ? selected : cards.filter((c) => c.kind === 'chat').map((c) => c.id));
            const chats = cards.filter((c) => ids.includes(c.id) && c.kind === 'chat').map((c) => c.targetId || '').filter(Boolean);
            if (!chats.length) {
              ui.toast('Select one or more agent cards first.', 'warn');
              return;
            }
            ui.openView({ kind: 'focus', id: canvas.id, meta: chats.join(',') });
          }}
        >
          Focus
        </button>
        <button
          className="btn tiny ghost"
          title="Save this selection as a focus view"
          onClick={async () => {
            const ids = cards.filter((c) => selected.includes(c.id)).map((c) => c.id);
            if (!ids.length) {
              ui.toast('Select the cards to keep in this focus.', 'warn');
              return;
            }
            const name = window.prompt('Name this focus', `Focus ${state.focuses.length + 1}`);
            if (!name) return;
            await api.post('/api/focuses', { name, projectId: project.id, canvasId: canvas.id, cardIds: ids, layout: 'strip' });
            ui.refresh();
            ui.toast(`Saved focus "${name}".`);
          }}
        >
          Save focus
        </button>
        <span style={{ width: 1, height: 18, background: 'var(--line)' }} />
        <button className="btn tiny ghost" onClick={() => setZoom((z) => Math.max(0.25, z * 0.9))}>−</button>
        <span className="zoom">{Math.round(zoom * 100)}%</span>
        <button className="btn tiny ghost" onClick={() => setZoom((z) => Math.min(2, z * 1.1))}>+</button>
        <button className="btn tiny ghost" onClick={fit}>Fit</button>
        <button className="btn tiny ghost" onClick={() => ui.openPanel('canvas')}>Canvas…</button>
      </div>
    </div>
  );
}

function CardFrame(props: {
  card: CanvasCard;
  selected: boolean;
  onHeadDown: (e: React.PointerEvent) => void;
  onSelect: (e: React.PointerEvent) => void;
  onResizeStart: (e: React.PointerEvent) => void;
  onRemove: () => void;
  onOpen: () => void;
}) {
  const ui = useUi();
  const { card } = props;
  const chat = card.kind === 'chat' ? ui.state.chats.find((c) => c.id === card.targetId) : undefined;
  const note = card.kind === 'note' ? ui.state.notes.find((n) => n.id === card.targetId) : undefined;
  const file = card.kind === 'card' ? ui.state.cards.find((c) => c.id === card.targetId) : undefined;
  const title = chat?.title || note?.title || file?.title || (card.kind === 'web' ? card.url || 'Web page' : card.kind === 'terminal' ? 'Terminal' : 'Card');

  return (
    <section
      className={`card${props.selected ? ' selected' : ''}`}
      style={{ left: card.x, top: card.y, width: card.w, height: card.h, zIndex: card.z }}
      onPointerDown={(e) => { e.stopPropagation(); props.onSelect(e); }}
    >
      <header className="card-head" onPointerDown={props.onHeadDown}>
        <span className="card-title" title={title}>{title}</span>
        {chat ? (
          <>
            <span className={`badge ${chat.status === 'running' ? 'accent' : chat.lastError ? 'err' : ''}`}>
              {chat.status === 'running' ? 'working' : chat.lastError ? 'error' : 'idle'}
            </span>
            <span className="badge" title="Account that runs this chat">{accountLabel(ui.state, chat) || 'no account'}</span>
          </>
        ) : null}
        <button className="icon-btn" title="Open as a tab" onClick={(e) => { e.stopPropagation(); props.onOpen(); }}>⤢</button>
        <button className="icon-btn" title="Remove from canvas" onClick={(e) => { e.stopPropagation(); props.onRemove(); }}>−</button>
      </header>
      <div className="card-body">
        {card.kind === 'chat' && chat ? <ChatPanel chatId={chat.id} /> : null}
        {card.kind === 'note' && note ? <NoteBody noteId={note.id} /> : null}
        {card.kind === 'card' && file ? <HtmlCardBody cardId={file.id} /> : null}
        {card.kind === 'web' ? <WebBody url={card.url || ''} /> : null}
        {card.kind === 'terminal' ? <TerminalBody projectId={card.targetId || ''} /> : null}
        {card.kind === 'chat' && !chat ? <div className="empty">Agent is gone.</div> : null}
      </div>
      <div className="resize" onPointerDown={props.onResizeStart} />
    </section>
  );
}

export function accountLabel(state: { accounts: { id: string; label: string; state: string }[]; chats: Chat[] }, chat: Chat): string {
  const id = chat.accountId || state.chats.find((c) => c.id === chat.id)?.accountId;
  if (!id) return '';
  const a = state.accounts.find((x) => x.id === id);
  return a ? a.label : '';
}

export function FocusView({ canvas, chatIds }: { canvas?: Canvas; chatIds: string[] }) {
  const ui = useUi();
  const [layout, setLayout] = useState<'stage' | 'strip' | 'wall'>('strip');
  const chats = chatIds.map((id) => ui.state.chats.find((c) => c.id === id)).filter((c): c is Chat => Boolean(c));

  if (!chats.length) return <div className="empty">This focus has no agents left.</div>;

  return (
    <>
      <div className="focus-bar">
        <span className="badge accent">{chats.length} agent{chats.length === 1 ? '' : 's'}</span>
        <div className="grow" />
        <span className="hint">layout</span>
        {(['stage', 'strip', 'wall'] as const).map((l) => (
          <button key={l} className={`btn tiny ${layout === l ? 'primary' : 'ghost'}`} onClick={() => setLayout(l)}>{l}</button>
        ))}
        {canvas ? (
          <button
            className="btn tiny ghost"
            onClick={async () => {
              const name = window.prompt('Name this focus', `Focus ${ui.state.focuses.length + 1}`);
              if (!name) return;
              await api.post('/api/focuses', { name, projectId: canvas.projectId, canvasId: canvas.id, cardIds: [], layout });
              ui.refresh();
            }}
          >
            Save
          </button>
        ) : null}
        <button className="btn tiny ghost" onClick={() => ui.openPanel('settings')}>Look</button>
      </div>
      <div className={`focus-grid ${layout}`}>
        {chats.map((chat) => (
          <div className="focus-cell" key={chat.id} title={`Chat key ${viewKey({ kind: 'chat', id: chat.id })}`}>
            <div className="focus-bar">
              <b>{chat.title}</b>
              <span className={`badge ${chat.status === 'running' ? 'accent' : ''}`}>{chat.status}</span>
              <div className="grow" />
              <button className="icon-btn" title="Open as a tab" onClick={() => ui.openView({ kind: 'chat', id: chat.id })}>⤢</button>
            </div>
            <ChatPanel chatId={chat.id} />
          </div>
        ))}
      </div>
    </>
  );
}
