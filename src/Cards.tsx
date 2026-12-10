import { useEffect, useRef, useState } from 'react';
import { api, termBus, withToken } from './api';
import { md } from './md';
import { useUi } from './ui';

export function NoteBody({ noteId, full = false }: { noteId: string; full?: boolean }) {
  const ui = useUi();
  const note = ui.state.notes.find((n) => n.id === noteId);
  const [title, setTitle] = useState(note?.title || '');
  const [body, setBody] = useState(note?.body || '');
  const [preview, setPreview] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setTitle(note?.title || '');
    setBody(note?.body || '');
  }, [noteId]);

  if (!note) return <div className="empty">This note is gone.</div>;

  const save = (nextTitle: string, nextBody: string) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void api.patch(`/api/notes/${noteId}`, { title: nextTitle, body: nextBody }).then(() => ui.refresh());
    }, 500);
  };

  return (
    <div className="note-body">
      <div className="row" style={{ padding: '2px 10px 0', gap: 4 }}>
        <span className="badge">note</span>
        <div style={{ flex: 1 }} />
        <button className={`pill${preview ? ' on' : ''}`} onClick={() => setPreview((p) => !p)}>{preview ? 'Write' : 'Read'}</button>
      </div>
      <input
        className="note-title"
        value={title}
        placeholder="Title"
        onChange={(e) => { setTitle(e.target.value); save(e.target.value, body); }}
        style={full ? { fontSize: 17, padding: '12px 16px 4px' } : undefined}
      />
      {preview ? (
        <div className="note-preview prose" style={full ? { padding: '10px 16px', fontSize: 14 } : undefined} dangerouslySetInnerHTML={{ __html: md(body) }} />
      ) : (
        <textarea
          className="note-text"
          value={body}
          placeholder="Markdown. Files live in vault/notes."
          onChange={(e) => { setBody(e.target.value); save(title, e.target.value); }}
          style={full ? { padding: '8px 16px', fontSize: 13 } : undefined}
        />
      )}
    </div>
  );
}

export function HtmlCardBody({ cardId }: { cardId: string }) {
  const ui = useUi();
  const card = ui.state.cards.find((c) => c.id === cardId);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [html, setHtml] = useState('');

  useEffect(() => {
    if (!editing) return;
    void api.get<string>(`/api/cards/${cardId}/html`).then((h) => setHtml(typeof h === 'string' ? h : '')).catch(() => setHtml(''));
  }, [editing, cardId]);

  if (!card) return <div className="empty">This card is gone.</div>;

  return (
    <div className="note-body">
      <div className="row" style={{ padding: '4px 8px', gap: 4 }}>
        <span className="badge">html</span>
        <div style={{ flex: 1 }} />
        <button className="icon-btn" title="Reload the card" onClick={() => setReload((r) => r + 1)}>⟳</button>
        <button className="icon-btn" title={editing ? 'See the card' : 'Edit the HTML'} onClick={() => setEditing((v) => !v)}>{editing ? '👁' : '✎'}</button>
        <button className="icon-btn" title="Open as a tab" onClick={() => ui.openView({ kind: 'card', id: cardId })}>⤢</button>
      </div>
      {editing ? (
        <>
          <textarea
            className="note-text"
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            style={{ fontSize: 11.5 }}
          />
          <div className="row" style={{ padding: '0 8px 8px' }}>
            <button
              className="btn tiny primary"
              onClick={async () => {
                await api.patch(`/api/cards/${cardId}`, { html });
                setEditing(false);
                setReload((r) => r + 1);
                ui.refresh();
              }}
            >
              Save card
            </button>
            <button className="btn tiny ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <div className="iframe-wrap">
          <iframe
            key={reload}
            title={card.title}
            sandbox="allow-scripts allow-forms"
            src={withToken(`/api/cards/${cardId}/html?r=${reload}`)}
          />
        </div>
      )}
    </div>
  );
}

export function WebBody({ url }: { url: string }) {
  const [address, setAddress] = useState(url);
  const [current, setCurrent] = useState(url);
  const [reload, setReload] = useState(0);
  return (
    <div className="note-body">
      <div className="url-bar">
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { setCurrent(address); setReload((r) => r + 1); } }}
          placeholder="http://localhost:5173"
        />
        <button className="btn tiny" onClick={() => { setCurrent(address); setReload((r) => r + 1); }}>Go</button>
        <button className="icon-btn" title="Reload" onClick={() => setReload((r) => r + 1)}>⟳</button>
      </div>
      {current ? (
        <div className="iframe-wrap">
          <iframe key={reload} title="web" src={current} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" />
        </div>
      ) : <div className="empty">Type an address.</div>}
    </div>
  );
}

export function TerminalBody({ projectId }: { projectId: string }) {
  const ui = useUi();
  const project = ui.state.projects.find((p) => p.id === projectId);
  const [lines, setLines] = useState<string[]>([]);
  const [cmd, setCmd] = useState('');
  const [running, setRunning] = useState(false);
  const runId = useRef<string>('');
  const outRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handler = (id: string, chunk: string, done: boolean, code?: number) => {
      if (id !== runId.current) return;
      setLines((prev) => [...prev, chunk + (done ? `\n[exit ${code ?? 0}]\n` : '')]);
      if (done) { setRunning(false); runId.current = ''; }
    };
    termBus.handlers.add(handler);
    return () => { termBus.handlers.delete(handler); };
  }, []);

  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  }, [lines]);

  const run = async () => {
    if (!cmd.trim() || !project) return;
    setLines((prev) => [...prev, `$ ${cmd}\n`]);
    setRunning(true);
    try {
      const res = await api.post<{ runId: string }>('/api/exec', { projectId: project.id, cmd });
      runId.current = res.runId;
    } catch (err) {
      setLines((prev) => [...prev, `${String(err)}\n`]);
      setRunning(false);
    }
    setCmd('');
  };

  if (!project) return <div className="empty">No project.</div>;

  return (
    <div className="term">
      <div className="term-out" ref={outRef}>
        {lines.length === 0 ? `Commands run in ${project.folder}\n` : null}
        {lines.join('')}
      </div>
      <div className="term-in">
        <input
          value={cmd}
          placeholder={running ? 'running…' : 'ls -1'}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void run(); }}
        />
        <button className="btn tiny" disabled={running || !cmd.trim()} onClick={() => void run()}>Run</button>
      </div>
    </div>
  );
}
