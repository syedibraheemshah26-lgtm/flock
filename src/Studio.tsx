import { useEffect, useMemo, useRef, useState } from 'react';
import type { StudioShot } from '../shared/types';
import { api } from './api';
import { ChatPanel } from './Chat';
import { useUi } from './ui';

type StudioEngine = 'claude' | 'codex' | 'opencode' | 'deepseek' | 'demo';

const ENGINES: { id: StudioEngine; label: string; models: string[] }[] = [
  { id: 'claude', label: 'Claude Code', models: ['sonnet', 'opus', 'haiku'] },
  { id: 'codex', label: 'Codex', models: ['gpt-5-codex', 'gpt-5', 'o4-mini'] },
  { id: 'opencode', label: 'OpenCode', models: ['', 'opencode/grok-code', 'opencode/qwen3-coder'] },
  { id: 'deepseek', label: 'DeepSeek Harness', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  { id: 'demo', label: 'Demo agent', models: [''] },
];

// The animation studio: one shot on the left, the stage in the middle, and the
// agent that makes it on the right. Shots are plain HTML documents, so they can
// be previewed, saved and recorded without any other tool.
export function StudioView() {
  const ui = useUi();
  const { state } = ui;
  const shots = state.shots;
  const [shotId, setShotId] = useState('');
  const [styleId, setStyleId] = useState(state.styles[0]?.id || '');
  const [engine, setEngine] = useState<StudioEngine>('claude');
  const [model, setModel] = useState('sonnet');
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [renderOpen, setRenderOpen] = useState(false);
  const [where, setWhere] = useState<'cloud' | 'local'>('cloud');
  const [ghRepo, setGhRepo] = useState(state.settings.githubRepo || '');
  const [ghBranch, setGhBranch] = useState(state.settings.githubBranch || 'main');
  const [ghToken, setGhToken] = useState('');
  const [ghSeconds, setGhSeconds] = useState(String(state.settings.renderSeconds || 8));
  const [newStyle, setNewStyle] = useState(false);
  const [styleName, setStyleName] = useState('');
  const [styleNote, setStyleNote] = useState('');
  const frame = useRef<HTMLIFrameElement | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);

  const shot: StudioShot | undefined = shots.find((s) => s.id === shotId) || shots[0];
  const style = state.styles.find((s) => s.id === (shot?.styleId || styleId)) || state.styles[0];
  const chat = shot?.chatId ? state.chats.find((c) => c.id === shot.chatId) : undefined;
  const running = Boolean(chat && chat.status === 'running');

  useEffect(() => {
    if (shot && shot.id !== shotId) setShotId(shot.id);
  }, [shot, shotId]);
  useEffect(() => {
    if (shot?.styleId) setStyleId(shot.styleId);
  }, [shot?.id, shot?.styleId]);
  useEffect(() => {
    const found = state.engines.find((e) => e.found);
    setEngine(found ? found.id : 'demo');
  }, [state.engines.map((e) => `${e.id}:${e.found}`).join(',')]);
  useEffect(() => {
    const models = ENGINES.find((e) => e.id === engine)?.models || [''];
    setModel(models[0]);
  }, [engine]);

  const makeShot = async () => {
    const created = await api.post<StudioShot>('/api/studio/shots', { title: 'New shot', styleId });
    setShotId(created.id);
    ui.refresh();
  };

  const generate = async () => {
    if (!shot || !request.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/studio/shots/${shot.id}/generate`, { request, styleId, engine, model });
      setRequest('');
      ui.refresh();
    } catch (err) {
      ui.toast(String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveHtml = () => {
    if (!shot) return;
    const blob = new Blob([shot.html], { type: 'text/html' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${shot.title.replace(/\s+/g, '-').toLowerCase()}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const startRecording = async () => {
    if (!shot) return;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 60 },
        audio: false,
      });
      chunks.current = [];
      const rec = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm',
        videoBitsPerSecond: 12_000_000,
      });
      rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(chunks.current, { type: 'video/webm' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${shot.title.replace(/\s+/g, '-').toLowerCase()}.webm`;
        a.click();
        URL.revokeObjectURL(a.href);
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
      };
      rec.start(250);
      recorder.current = rec;
      setRecording(true);
      ui.toast('Recording. Choose this window, then press Stop when the loop ends.');
    } catch {
      ui.toast('Screen recording was not allowed. Save the HTML and record it elsewhere.', 'warn');
    }
  };

  const stopRecording = () => {
    recorder.current?.stop();
    recorder.current = null;
  };

  const saveGithub = async () => {
    try {
      await api.patch('/api/settings', {
        githubRepo: ghRepo.trim(),
        githubBranch: ghBranch.trim() || 'main',
        renderSeconds: Number(ghSeconds) || 8,
        ...(ghToken.trim() ? { githubToken: ghToken.trim() } : {}),
      });
      setGhToken('');
      ui.refresh();
      ui.toast('Saved. The token stays on the server.');
    } catch (err) {
      ui.toast(String(err), 'error');
    }
  };

  const renderOnCloud = async () => {
    if (!shot) return;
    try {
      const res = await api.post<{ ok: boolean; text: string }>(`/api/studio/shots/${shot.id}/render`, { where: 'cloud' });
      ui.toast(res.text, res.ok ? 'info' : 'warn');
      ui.refresh();
    } catch (err) {
      ui.toast(String(err), 'error');
    }
  };

  const pickWhere = async (next: 'cloud' | 'local') => {
    setWhere(next);
    if (!shot) return;
    await api.post(`/api/studio/shots/${shot.id}/render`, { where: next });
    ui.refresh();
  };

  const addStyle = async () => {
    if (!styleName.trim()) return;
    const created = await api.post<{ id: string }>('/api/studio/styles', { name: styleName, note: styleNote });
    setStyleName('');
    setStyleNote('');
    setNewStyle(false);
    setStyleId(created.id);
    ui.refresh();
  };

  const removeShot = async () => {
    if (!shot) return;
    await api.del(`/api/studio/shots/${shot.id}`);
    setShotId('');
    ui.refresh();
  };

  const srcDoc = useMemo(() => shot?.html || '', [shot?.html]);
  const runningStyle = state.engines.find((e) => e.id === engine);

  return (
    <div className="studio">
      <aside className="studio-rail">
        <div className="studio-rail-head">
          <b>Shots</b>
          <button className="btn tiny" onClick={() => void makeShot()}>+ New</button>
        </div>
        <div className="studio-shots">
          {shots.length === 0 ? <div className="hint" style={{ padding: 10 }}>No shots yet.</div> : null}
          {shots.map((s) => (
            <button
              key={s.id}
              className={`studio-shot${s.id === shot?.id ? ' active' : ''}`}
              onClick={() => setShotId(s.id)}
            >
              <span className="studio-shot-dot" style={{ background: (state.styles.find((x) => x.id === s.styleId)?.palette || ['#555'])[1] }} />
              <span className="name">{s.title}</span>
              {s.html ? <span className="badge ok">ready</span> : <span className="badge warn">empty</span>}
            </button>
          ))}
        </div>
        <div className="studio-rail-foot">
          <span className="hint">Shots live in your vault: <code>vault/shots</code></span>
        </div>
      </aside>

      <section className="studio-main">
        <header className="studio-head">
          <input
            className="studio-title"
            value={shot?.title || ''}
            onChange={async (e) => {
              if (!shot) return;
              await api.patch(`/api/studio/shots/${shot.id}`, { title: e.target.value });
              ui.refresh();
            }}
            placeholder="Shot name"
          />
          <select
            className="pill"
            value={style?.id || ''}
            title="Style for this shot"
            onChange={async (e) => {
              setStyleId(e.target.value);
              if (shot) {
                await api.patch(`/api/studio/shots/${shot.id}`, { styleId: e.target.value });
                ui.refresh();
              }
            }}
          >
            <optgroup label="Styles">
              {state.styles.filter((s) => !s.custom).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </optgroup>
            {state.styles.some((s) => s.custom) ? (
              <optgroup label="Your styles">
                {state.styles.filter((s) => s.custom).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </optgroup>
            ) : null}
          </select>
          <button className="pill" onClick={() => setNewStyle((v) => !v)} title="Add your own style">+ Style</button>
          <div className="grow" />
          <button className="btn tiny" onClick={saveHtml} disabled={!shot?.html}>Save HTML</button>
          {shot?.mp4 ? <a className="btn tiny" href={`/api/studio/shots/${shot.id}/video`} download>MP4</a> : null}
          <button
            className={`btn tiny${renderOpen ? '' : ' primary'}`}
            onClick={() => setRenderOpen((v) => !v)}
            title="Make a video from this shot"
          >
            Render{shot?.renderStatus === 'running' || shot?.renderStatus === 'queued' ? ' ●' : ''}
          </button>
          <button className={`btn tiny ghost${chatOpen ? ' on' : ''}`} onClick={() => setChatOpen((v) => !v)} title="Show the agent">
            Agent
          </button>
          <button className="btn tiny danger" onClick={() => void removeShot()} disabled={!shot} title="Delete this shot">Delete</button>
        </header>

        {renderOpen ? (
          <div className="studio-render">
            <div className="render-options">
              <button
                className={`render-opt${where === 'cloud' ? ' on' : ''}`}
                onClick={() => void pickWhere('cloud')}
              >
                <b>Cloud render · GitHub</b>
                <span>
                  Runs on GitHub, not on this PC, in the repository you name below: it holds the render job and keeps
                  the MP4 too, so the video stays when your PC stops. It takes one to three minutes, and the token needs
                  the Contents, Actions and Workflows rights on that repository.
                </span>
              </button>
              <button
                className={`render-opt${where === 'local' ? ' on' : ''}`}
                onClick={() => void pickWhere('local')}
              >
                <b>This device</b>
                <span>
                  Records the stage in this browser, with the CPU of this PC. Quick and private. Keep the window open:
                  if the app or the PC stops before you press Stop, the recording is gone.
                </span>
              </button>
            </div>

            {where === 'cloud' ? (
              <div className="render-body">
                <div className="studio-style-form">
                  <input placeholder="Render repo: owner/name" value={ghRepo} onChange={(e) => setGhRepo(e.target.value)} />
                  <input placeholder="Branch" value={ghBranch} onChange={(e) => setGhBranch(e.target.value)} />
                  <input
                    placeholder={state.hasGithubToken ? 'Token saved · paste a new one to replace it' : 'GitHub token (repo + workflow rights)'}
                    value={ghToken}
                    type="password"
                    onChange={(e) => setGhToken(e.target.value)}
                  />
                  <input className="narrow" placeholder="Seconds" value={ghSeconds} onChange={(e) => setGhSeconds(e.target.value)} />
                  <button className="btn tiny primary" onClick={() => void saveGithub()} disabled={!ghRepo.trim()}>Save GitHub settings</button>
                </div>
                <div className="render-row">
                  <button
                    className="btn tiny primary"
                    onClick={() => void renderOnCloud()}
                    disabled={!shot?.html || shot?.renderStatus === 'running' || shot?.renderStatus === 'queued'}
                  >
                    {shot?.renderStatus === 'running' || shot?.renderStatus === 'queued' ? 'Rendering…' : 'Render on GitHub'}
                  </button>
                  {shot?.mp4 ? (
                    <>
                      <a className="btn tiny" href={`/api/studio/shots/${shot.id}/video`} download>Download MP4</a>
                      <a className="hint" href={`/api/studio/shots/${shot.id}/video`} target="_blank" rel="noreferrer">Open in a new tab</a>
                    </>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="render-row">
                {recording ? (
                  <button className="btn tiny danger" onClick={stopRecording}>Stop ●</button>
                ) : (
                  <button className="btn tiny primary" onClick={() => void startRecording()} disabled={!shot?.html}>Record now</button>
                )}
                <span className="hint">Uses this PC. The browser asks which window to record: choose this tab.</span>
              </div>
            )}

            {shot?.renderMessage ? (
              <div className={`render-note${shot.renderStatus === 'failed' ? ' bad' : shot.renderStatus === 'done' ? ' good' : ''}`}>
                {shot.renderMessage}
              </div>
            ) : null}
          </div>
        ) : null}

        {newStyle ? (
          <div className="studio-style-form">
            <input placeholder="Style name" value={styleName} onChange={(e) => setStyleName(e.target.value)} />
            <input placeholder="How it looks and moves" value={styleNote} onChange={(e) => setStyleNote(e.target.value)} />
            <button className="btn tiny primary" onClick={() => void addStyle()}>Add style</button>
            <button className="btn tiny ghost" onClick={() => setNewStyle(false)}>Cancel</button>
          </div>
        ) : null}

        <div className="studio-stage">
          {srcDoc ? (
            <iframe
              ref={frame}
              title={shot?.title || 'shot'}
              srcDoc={srcDoc}
              sandbox="allow-scripts"
            />
          ) : (
            <div className="studio-empty">
              <h2>Make a shot</h2>
              <p>Describe the animation. The agent writes one HTML file, styled to the look you pick.</p>
            </div>
          )}
        </div>

        <div className="studio-prompt">
          <textarea
            placeholder="What happens? e.g. “a chart draws itself, then the total counts up”"
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void generate();
            }}
          />
          <div className="studio-prompt-row">
            <select className="pill" value={engine} onChange={(e) => setEngine(e.target.value as StudioEngine)}>
              {ENGINES.map((e) => {
                const found = state.engines.find((x) => x.id === e.id)?.found;
                return <option key={e.id} value={e.id}>{e.label}{e.id !== 'demo' && !found ? ' (not installed)' : ''}</option>;
              })}
            </select>
            <select className="pill" value={model} onChange={(e) => setModel(e.target.value)}>
              {(ENGINES.find((e) => e.id === engine)?.models || ['']).map((m) => (
                <option key={m || 'default'} value={m}>{m || 'engine default'}</option>
              ))}
            </select>
            <div className="grow" />
            <span className="hint">{running ? 'working…' : '⌘↵ to make it'}</span>
            <button className="btn tiny primary" onClick={() => void generate()} disabled={busy || !request.trim() || !shot}>
              {busy ? 'Sending…' : shot?.html ? 'Change it' : 'Make it'}
            </button>
          </div>
          <div className="hint" style={{ padding: '2px 2px 0' }}>
            {style?.name}: {style?.note} {runningStyle && !runningStyle.found ? `· ${runningStyle.install}` : ''}
          </div>
        </div>
      </section>

      {chatOpen && chat ? (
        <aside className="studio-chat">
          <div className="studio-rail-head">
            <b>Agent</b>
            <div className="grow" />
            <button className="icon-btn" onClick={() => setChatOpen(false)}>×</button>
          </div>
          <ChatPanel chatId={chat.id} full />
        </aside>
      ) : null}

    </div>
  );
}