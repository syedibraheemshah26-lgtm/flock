import { useEffect, useMemo, useRef, useState } from 'react';
import type { Account, Canvas, Project } from '../shared/types';
import { api, timeAgo, tokens } from './api';
import { useUi, type PanelKind, type View } from './ui';

export function Panels({ panel, onClose, project }: { panel: PanelKind | null; onClose: () => void; project?: Project }) {
  if (!panel) return null;
  const title =
    panel === 'engines' ? 'Agents' :
    panel === 'accounts' ? 'Accounts' :
    panel === 'settings' ? 'Settings' :
    panel === 'remote' ? 'Remote control' :
    panel === 'trash' ? 'Deleted items' :
    panel === 'project' ? 'New project' :
    panel === 'canvas' ? 'Canvas' :
    panel === 'skills' ? 'Skills' :
    panel === 'providers' ? 'Custom models' : 'How Flock works';

  return (
    <div className="modal-back" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog">
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          {panel === 'engines' ? <EnginesPanel /> : null}
          {panel === 'accounts' ? <AccountsPanel /> : null}
          {panel === 'settings' ? <SettingsPanel project={project} /> : null}
          {panel === 'remote' ? <RemotePanel /> : null}
          {panel === 'trash' ? <TrashPanel /> : null}
          {panel === 'project' ? <ProjectPanel onDone={onClose} /> : null}
          {panel === 'canvas' ? <CanvasPanel onDone={onClose} project={project} /> : null}
          {panel === 'skills' ? <SkillsPanel /> : null}
          {panel === 'providers' ? <ProvidersPanel /> : null}
          {panel === 'help' ? <HelpPanel /> : null}
        </div>
      </div>
    </div>
  );
}

// One place for every agent: which CLIs are installed, the accounts that run
// them, and the custom models. Three small tabs instead of three panels.
function EnginesPanel() {
  const [tab, setTab] = useState<'engines' | 'accounts' | 'models'>('engines');
  const ui = useUi();
  const { state } = ui;
  return (
    <>
      <div className="seg-row">
        <button className={`seg${tab === 'engines' ? ' on' : ''}`} onClick={() => setTab('engines')}>Engines</button>
        <button className={`seg${tab === 'accounts' ? ' on' : ''}`} onClick={() => setTab('accounts')}>Accounts <span className="badge">{state.accounts.length}</span></button>
        <button className={`seg${tab === 'models' ? ' on' : ''}`} onClick={() => setTab('models')}>Custom models <span className="badge">{state.providers.length}</span></button>
      </div>
      {tab === 'engines' ? <EnginesTab onGoModels={() => setTab('models')} /> : tab === 'accounts' ? <AccountsPanel /> : <ProvidersPanel />}
    </>
  );
}

function EnginesTab({ onGoModels }: { onGoModels: () => void }) {
  const ui = useUi();
  const { state } = ui;
  const [message, setMessage] = useState('');
  const [installing, setInstalling] = useState('');
  const [confirmInstall, setConfirmInstall] = useState<string | null>(null);
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [removeFor, setRemoveFor] = useState<string | null>(null);
  const [dlProgress, setDlProgress] = useState<number | null>(null);
  const [dlLabel, setDlLabel] = useState('');

  const providerName = (id?: string | null) => state.providers.find((p) => p.id === id)?.name || 'custom model';

  // A plan account needs a sign-in. A model account does not: it is ready as
  // soon as it exists, and the CLI talks to the endpoint with that model's key.
  const addAccount = async (engine: string, providerId?: string) => {
    try {
      const body: Record<string, string> = { engine };
      if (providerId) body.providerId = providerId;
      const account = await api.post<Account>('/api/accounts', body);
      setAddingFor(null);
      ui.refresh();
      setMessage(providerId
        ? `Added ${account.label}. It is ready: this account runs on ${providerName(providerId)}. No sign-in needed.`
        : `Added ${account.label}. Press Sign in on that account.`);
    } catch (err) {
      setMessage(String(err));
    }
  };

  const removeAccount = async (a: Account) => {
    try {
      await api.del(`/api/accounts/${a.id}`);
      setRemoveFor(null);
      ui.refresh();
      setMessage(`Removed ${a.label}. Its config folder stays on disk.`);
    } catch (err) {
      setMessage(String(err));
    }
  };

  const runInstall = async (e: { id: string; label: string }) => {
    setConfirmInstall(null);
    setInstalling(e.id);
    setDlProgress(null);
    setDlLabel(`Downloading ${e.label}`);
    setMessage(`Installing ${e.label}... This can take a minute. Keep the app open.`);
    const lines: string[] = [];
    try {
      const headers: Record<string, string> = {};
      try { const dt = localStorage.getItem('flock_device_token'); if (dt) headers['x-flock-device-token'] = dt; } catch { /* ignore */ }
      const res = await fetch(`/api/engines/${e.id}/install`, { method: 'POST', headers });
      if (!res.ok) {
        // The server sends a short JSON reason here, for example "Another
        // install is still running". Show that as a normal sentence, not JSON.
        let reason = `the server answered ${res.status}`;
        try {
          const body = await res.json() as { text?: string; error?: string };
          if (body?.text) reason = body.text;
          else if (body?.error) reason = body.error;
        } catch { /* not JSON */ }
        setMessage(`Install did not start: ${reason}\n\nClose Flock and type flock again if it stays blocked.`);
        return;
      }
      if (!res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        if (line.startsWith('__RESULT__')) {
          try {
            const r = JSON.parse(line.slice('__RESULT__'.length));
            setMessage(r.text || '');
            if (r.ok) ui.refresh();
          } catch { /* ignore */ }
        } else if (line.trim().startsWith('{')) {
          // Never show a JSON reply as a log line.
          try {
            const r = JSON.parse(line) as { text?: string };
            if (r.text) setMessage(r.text);
          } catch { /* real log line that starts with { */ lines.push(line); setMessage(lines.slice(-12).join('\n')); }
        } else {
          lines.push(line);
          setMessage(lines.slice(-12).join('\n'));
          // npm --loglevel http prints "GET 200 .../pkg.tgz 12345 ms (cache skip)".
          const m = /\((cache skip|cache hit|cache miss)\)/.test(line) ? line.match(/(\d+)\s*ms/) : null;
          if (m) {
            setDlProgress((p) => Math.min(92, (p ?? 4) + 9));
            const pkg = line.match(/\/([^/\s]+)\.tgz/)?.[1];
            setDlLabel(pkg ? `Downloaded ${pkg.replace(/[-.]tgz.*$/, '')}` : `Downloading ${e.label}`);
          } else if (/added \d+ package/.test(line)) {
            setDlProgress(96);
            setDlLabel('Finishing install');
          }
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          handleLine(line);
        }
      }
      if (buf.trim()) handleLine(buf);
    } catch (err) {
      setMessage(`Install did not finish: ${String(err)}. The app is still open. Try again, or install on the desktop app.`);
    } finally {
      setInstalling('');
      setDlProgress(null);
      setDlLabel('');
    }
  };

  const iconFor = (id: string) => {
    if (id === 'codex') return <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M12 8v8M9 11l3-3 3 3" />;
    if (id === 'opencode') return <path d="M4 17l6-6-6-6M12 19h8" />;
    if (id === 'deepseek') return <path d="M12 3a9 9 0 1 0 9 9M12 3v4M12 3l4 3M21 12l-4 1" />;
    return <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM5 15l.9 2.6L8.5 18.5l-2.6.9L5 22l-.9-2.6L1.5 18.5l2.6-.9L5 15Z" />;
  };

  return (
    <>
      <div className="hint panel-intro">
        Install an agent once. Then add an account: sign in to a plan, or use one of your own models.
        When one account hits its limit, the next ready one carries on.
      </div>
      {installing ? (
        <div className="progress-row">
          <div className="progress" role="progressbar" aria-label={`${state.engines.find((x) => x.id === installing)?.label || 'Install'} download progress`}>
            <div className={`progress-fill${dlProgress !== null ? '' : ' indeterminate'}`} style={dlProgress !== null ? { width: `${dlProgress}%` } : undefined} />
          </div>
          <div className="progress-label">
            <span>{dlLabel || 'Downloading…'}{dlProgress !== null ? ` · ${dlProgress}%` : ''}</span>
            <span className="hint">Keep the app open</span>
          </div>
        </div>
      ) : null}
      {message ? <pre className="install-log">{message}</pre> : null}
      {state.engines.map((e) => {
        const mine = state.accounts.filter((a) => (a.engine || 'claude') === e.id);
        const ready = mine.filter((a) => a.state === 'ready').length;
        const busy = installing === e.id;
        return (
          <div className={`panel-card engine-card${e.found ? '' : ' is-missing'}`} key={e.id}>
            <div className="engine-head">
              <span className="engine-icon">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{iconFor(e.id)}</svg>
              </span>
              <div className="engine-meta">
                <span className="engine-title">
                  <b>{e.label}</b>
                  <span className={`badge ${e.found ? 'ok' : 'warn'}`}>{e.found ? 'installed' : 'not installed'}</span>
                  {e.version && e.version !== 'installed' ? <span className="badge quiet">{e.version}</span> : null}
                </span>
                <span className="engine-desc">{e.free}</span>
              </div>
            </div>

            {e.advice ? (
              <div className="engine-advice">
                <b>Termux note</b>
                <span>{e.advice}</span>
              </div>
            ) : null}

            {e.issue ? (
              <div className="engine-issue">
                <b>It is installed, but it does not start.</b>
                <code>{e.issue}</code>
                <span>{e.advice ? 'Press Reinstall below to install the Termux version again.' : 'Press Reinstall below to download it again.'}</span>
              </div>
            ) : null}

            <div className="engine-status">
              <span className={`dot state-${ready ? 'ready' : 'paused'}`} />
              <span>{ready} of {mine.length} account{mine.length === 1 ? '' : 's'} ready</span>
            </div>

            {confirmInstall === e.id ? (
              <div className="install-confirm" role="dialog" aria-label={`Install ${e.label}`}>
                <b>{e.found ? `Reinstall ${e.label}?` : `Install ${e.label}?`}</b>
                <div className="hint">This downloads the agent into this app. It may take a minute. Keep the app open.</div>
                <div className="install-confirm-actions">
                  <button className="btn" onClick={() => setConfirmInstall(null)}>Cancel</button>
                  <button className="btn primary" disabled={busy} onClick={() => void runInstall(e)}>{busy ? 'Installing…' : (e.found ? 'Reinstall now' : 'Install now')}</button>
                </div>
              </div>
            ) : busy ? (
              <div className="install-running">Installing {e.label}… Keep the app open.</div>
            ) : (
              <button
                className={`btn engine-install-btn ${e.found ? '' : 'primary'}`}
                onClick={() => setConfirmInstall(e.id)}
              >
                {e.found ? `Reinstall ${e.label}` : `Install ${e.label}`}
              </button>
            )}

            {mine.map((a) => (
              <div className="row acct-row" key={a.id}>
                <span className={`dot state-${a.state}`} />
                <span className="acct-name">{a.label}</span>
                <span className={`badge ${a.state === 'ready' ? 'ok' : a.state === 'cooling' ? 'warn' : 'err'}`}>{a.state}</span>
                {a.providerId ? <span className="badge quiet" title={a.providerId}>{providerName(a.providerId)}</span> : null}
                <div className="grow" />
                {a.providerId ? null : (
                  <button className="btn tiny" onClick={async () => {
                    const res = await api.post<{ ok: boolean; url?: string; text: string }>(`/api/accounts/${a.id}/login`);
                    setMessage(res.url ? `Open this link: ${res.url}` : res.text);
                  }}>Sign in</button>
                )}
                <button className="btn tiny" onClick={async () => {
                  const res = a.providerId
                    ? await api.post<{ ok: boolean; text: string }>(`/api/providers/${a.providerId}/test`)
                    : await api.post<{ ok: boolean; text: string }>(`/api/accounts/${a.id}/test`);
                  setMessage(`${a.label}: ${res.text}`);
                  ui.refresh();
                }}>Test</button>
                {removeFor === a.id ? (
                  <>
                    <button className="btn tiny danger" onClick={() => void removeAccount(a)}>Delete it</button>
                    <button className="btn tiny" onClick={() => setRemoveFor(null)}>Keep</button>
                  </>
                ) : (
                  <button className="btn tiny ghost" onClick={() => setRemoveFor(a.id)}>Remove</button>
                )}
              </div>
            ))}

            {addingFor === e.id ? (
              <div className="add-account">
                <b>How does this account run?</b>
                <button className="add-option" onClick={() => void addAccount(e.id)}>
                  <span className="add-option-title">Sign in to a plan</span>
                  <span className="hint">Uses the {e.label} plan of one account. Needs a sign-in.</span>
                </button>
                {state.providers.map((p) => (
                  <button className="add-option" key={p.id} onClick={() => void addAccount(e.id, p.id)}>
                    <span className="add-option-title">Use {p.name}</span>
                    <span className="hint">Your own API and key. No {e.label} account and no sign-in.</span>
                  </button>
                ))}
                {state.providers.length ? null : (
                  <button className="add-option" onClick={onGoModels}>
                    <span className="add-option-title">Add a custom model first</span>
                    <span className="hint">Any OpenAI or Anthropic endpoint: OpenRouter, a gateway, Ollama.</span>
                  </button>
                )}
                <button className="btn tiny ghost" onClick={() => setAddingFor(null)}>Cancel</button>
              </div>
            ) : (
              <button className="btn tiny engine-add" disabled={!e.found} onClick={() => setAddingFor(e.id)}>
                + Add account
              </button>
            )}

            <details className="engine-more">
              <summary>Advanced</summary>
              <div className="hint">Install by hand: <code>{e.install}</code></div>
              {e.id === 'claude' && e.advice ? <div className="hint">In Termux: <code>npm install -g @anthropic-ai/claude-code@2.1.112</code></div> : null}
              {e.note ? <div className="hint">{e.note}</div> : null}
              <div className="hint">Sign in by hand: <code>{e.login}</code></div>
            </details>
          </div>
        );
      })}
    </>
  );
}

function AccountsPanel() {
  const ui = useUi();
  const { state } = ui;
  const [label, setLabel] = useState('');
  const [engine, setEngine] = useState<string>('claude');
  const [model, setModel] = useState('');
  const [token, setToken] = useState('');
  const [message, setMessage] = useState('');
  const [tokenFor, setTokenFor] = useState<string | null>(null);
  const [removeFor, setRemoveFor] = useState<string | null>(null);
  const [pasteValue, setPasteValue] = useState('');
  const [qrFor, setQrFor] = useState<string | null>(null);

  const add = async () => {
    const account = await api.post<Account>('/api/accounts', {
      label, plan: 'Free', token: token || undefined, engine,
      providerId: model || undefined,
    });
    setLabel('');
    setToken('');
    setModel('');
    ui.refresh();
    setMessage(`Added ${account.label}. ${account.state === 'ready' ? 'It is ready.' : 'Sign in now, or paste a token.'}`);
  };

  return (
    <>
      <div className="panel-card">
        <div className="grid2">
          <div className="field">
            <label>Engine</label>
            <select value={engine} onChange={(e) => setEngine(e.target.value)}>
              {state.engines.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Label</label>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Work Max, free account 2…" />
          </div>
        </div>
        <div className="field">
          <label>Runs on</label>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">A plan account (sign in)</option>
            {state.providers.map((p) => <option key={p.id} value={p.id}>Your model: {p.name}</option>)}
          </select>
        </div>
        {model ? null : (
          <div className="field">
            <label>Paste a token (optional)</label>
            <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="sk-ant-oat…  (stored in the account's own config dir)" type="password" />
          </div>
        )}
        <div className="row">
          <button className="btn primary" onClick={() => void add()}>Add account</button>
          <span className="hint">Each account keeps its own config folder, so the sign-ins stay apart.</span>
        </div>
      </div>

      {message ? <div className="hint">{message}</div> : null}

      {state.accounts.length === 0 ? (
        <div className="hint">
          No accounts yet. Add one, then press Sign in: Flock runs <code>claude setup-token</code> inside that
          account's config dir and shows you the link to open.
        </div>
      ) : null}

      {state.accounts.map((account, index) => (
        <div className="panel-card" key={account.id}>
          <div className="acct">
            <span className={`dot state-${account.state}`} />
            <div className="meta">
              <b>{account.label}</b> <span className="badge">{account.engine || 'claude'}</span>{' '}
              <span className={`badge ${account.state === 'ready' ? 'ok' : account.state === 'cooling' ? 'warn' : 'err'}`}>{account.state}</span>{' '}
              {account.providerId ? <span className="badge quiet">{state.providers.find((p) => p.id === account.providerId)?.name || 'custom model'}</span> : null}
              <div>
                priority {index + 1} · {account.turns} turns · {tokens(account.outputTokens)} out · last used {account.lastUsedAt ? timeAgo(account.lastUsedAt) : 'never'}
                {account.resetAt ? ` · back at ${new Date(account.resetAt).toLocaleTimeString()}` : ''}
              </div>
              {account.lastError ? <div style={{ color: 'var(--danger)' }}>{account.lastError}</div> : null}
            </div>
          </div>
          <div className="row">
            {account.providerId ? null : (
              <button className="btn tiny" onClick={async () => {
                const res = await api.post<{ ok: boolean; url?: string; text: string }>(`/api/accounts/${account.id}/login`);
                if (res.url) { setQrFor(res.url); setMessage(`Open this link and sign in: ${res.url}`); }
                else setMessage(res.text || 'No sign-in link came back.');
                ui.refresh();
              }}>Sign in</button>
            )}
            <button className="btn tiny" onClick={async () => {
              const res = account.providerId
                ? await api.post<{ ok: boolean; text: string }>(`/api/providers/${account.providerId}/test`)
                : await api.post<{ ok: boolean; text: string }>(`/api/accounts/${account.id}/test`);
              setMessage(`${account.label}: ${res.text}`);
              ui.refresh();
            }}>Test</button>
            {account.providerId ? null : (
              <button className="btn tiny" onClick={() => { setTokenFor(account.id); setPasteValue(''); }}>Paste token</button>
            )}
            <button className="btn tiny" onClick={async () => {
              await api.patch(`/api/accounts/${account.id}`, { state: account.state === 'paused' ? 'ready' : 'paused', enabled: account.state !== 'paused' });
              ui.refresh();
            }}>{account.state === 'paused' ? 'Unpause' : 'Pause'}</button>
            <button className="btn tiny" onClick={async () => {
              await api.post(`/api/accounts/${account.id}/resume`);
              ui.refresh();
            }}>Clear cooldown</button>
            <div style={{ flex: 1 }} />
            <button className="btn tiny ghost" onClick={async () => {
              const ids = state.accounts.map((a) => a.id);
              if (index === 0) return;
              [ids[index - 1], ids[index]] = [ids[index], ids[index - 1]];
              await api.post('/api/accounts/reorder', { ids });
              ui.refresh();
            }}>↑</button>
            <button className="btn tiny ghost" onClick={async () => {
              const ids = state.accounts.map((a) => a.id);
              if (index === ids.length - 1) return;
              [ids[index + 1], ids[index]] = [ids[index], ids[index + 1]];
              await api.post('/api/accounts/reorder', { ids });
              ui.refresh();
            }}>↓</button>
            {removeFor === account.id ? (
              <>
                <button className="btn tiny danger" onClick={async () => {
                  await api.del(`/api/accounts/${account.id}`);
                  setRemoveFor(null);
                  ui.refresh();
                  setMessage(`Removed ${account.label}. Its config folder stays on disk.`);
                }}>Delete it</button>
                <button className="btn tiny" onClick={() => setRemoveFor(null)}>Keep</button>
              </>
            ) : (
              <button className="btn tiny danger" onClick={() => setRemoveFor(account.id)}>Remove</button>
            )}
          </div>
          {tokenFor === account.id ? (
            <div className="row">
              <input
                value={pasteValue}
                onChange={(e) => setPasteValue(e.target.value)}
                placeholder="sk-ant-oat…"
                style={{ flex: 1, background: 'var(--bg-2)', border: '1px solid var(--line)', borderRadius: 8, padding: '6px 8px' }}
              />
              <button className="btn tiny primary" onClick={async () => {
                await api.post(`/api/accounts/${account.id}/token`, { token: pasteValue });
                setTokenFor(null);
                ui.refresh();
                setMessage('Token saved in ' + account.configDir);
              }}>Save</button>
            </div>
          ) : null}
        </div>
      ))}

      {qrFor ? (
        <div className="panel-card">
          <div className="hint">Sign in link</div>
          <div className="row"><code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{qrFor}</code></div>
          <button className="btn tiny ghost" onClick={() => setQrFor(null)}>Hide</button>
        </div>
      ) : null}

      <div className="hint">
        Order matters: Flock runs the first ready account. When a turn hits its usage limit, that account cools
        down until its reset time and the next ready account carries the chat on, with a digest of the work so far.
      </div>
    </>
  );
}

const THEMES = [
  { id: 'forest', name: 'Forest', bg: '#0c1712', panel: '#13241b', accent: '#7fe0a8' },
  { id: 'meadow', name: 'Meadow', bg: '#f2f8f0', panel: '#ffffff', accent: '#3fa873' },
  { id: 'sage', name: 'Sage', bg: '#101613', panel: '#19211d', accent: '#9fd8b4' },
  { id: 'mint-light', name: 'Mint light', bg: '#eef7ef', panel: '#ffffff', accent: '#57b98a' },
  { id: 'midnight', name: 'Midnight', bg: '#0b0d12', panel: '#151922', accent: '#7fe0a8' },
  { id: 'graphite', name: 'Graphite', bg: '#101214', panel: '#1a1d21', accent: '#e2e8f0' },
  { id: 'dusk', name: 'Dusk', bg: '#141020', panel: '#1e1630', accent: '#c084fc' },
  { id: 'neon', name: 'Neon', bg: '#05060f', panel: '#0e1124', accent: '#22d3ee' },
  { id: 'daylight', name: 'Daylight', bg: '#f4f6fb', panel: '#ffffff', accent: '#57b98a' },
  { id: 'paper', name: 'Paper', bg: '#f1ebdf', panel: '#fffdf7', accent: '#9fd8b4' },
];

function ProvidersPanel() {
  const ui = useUi();
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [wire, setWire] = useState<'openai' | 'anthropic'>('openai');
  const [vision, setVision] = useState(true);
  const [message, setMessage] = useState('');

  const add = async () => {
    try {
      await api.post('/api/providers', { name, baseUrl, model, apiKey: apiKey || undefined, wire, vision });
      setName(''); setBaseUrl(''); setModel(''); setApiKey(''); setWire('openai'); setVision(true);
      ui.refresh();
      setMessage('Model added. Pick it in any chat’s model menu.');
    } catch (err) {
      setMessage(String(err));
    }
  };

  return (
    <>
      <div className="hint">
        Any endpoint with your own address and key works here: OpenRouter, Groq, Together,
        LM Studio, Ollama (<code>http://localhost:11434/v1</code>), vLLM or your own pooled gateway.
        <b>To run this as an agent:</b> press <b>+ Add account</b> on an engine in the Engines tab and pick
        this model. That account needs no sign-in. You can also pick the model in a chat's model menu and
        Flock drives it directly with five tools (list, read, write, edit, run a command).
        When you remove a model here, every account that used it loses the link and asks for a sign-in.
      </div>

      {ui.state.providers.map((p) => (
        <div className="panel-card" key={p.id}>
          <div className="row">
            <b>{p.name}</b>
            <span className="badge">{p.model}</span>
            <span className={`badge ${p.hasKey ? 'ok' : 'warn'}`}>{p.hasKey ? 'key saved' : 'no key'}</span>
            <span className="badge">{p.wire === 'anthropic' ? 'Anthropic shape' : 'OpenAI shape'}</span>
            {p.vision ? null : <span className="badge">text only</span>}
            <div style={{ flex: 1 }} />
            <button className="btn tiny" onClick={async () => {
              const res = await api.post<{ ok: boolean; text: string }>(`/api/providers/${p.id}/test`);
              setMessage(`${p.name}: ${res.ok ? 'answered' : 'failed'} · ${res.text}`);
            }}>Test</button>
            <button className="btn tiny danger" onClick={async () => {
              const res = await api.del<{ ok: boolean; text: string }>(`/api/providers/${p.id}`);
              ui.refresh();
              setMessage(res.text || `${p.name} removed.`);
            }}>Remove</button>
          </div>
          <div className="hint">{p.baseUrl}</div>
        </div>
      ))}

      <div className="panel-card">
        <div className="grid2">
          <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="OpenRouter · Llama" /></div>
          <div className="field"><label>Model id</label><input value={model} onChange={(e) => setModel(e.target.value)} placeholder="meta-llama/llama-3.3-70b-instruct" /></div>
        </div>
        <div className="field"><label>Base URL</label><input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://openrouter.ai/api/v1" /></div>
        <div className="grid2">
          <div className="field">
            <label>Endpoint shape</label>
            <select value={wire} onChange={(e) => setWire(e.target.value as 'openai' | 'anthropic')}>
              <option value="openai">OpenAI shape (most gateways)</option>
              <option value="anthropic">Anthropic shape (suits Claude Code)</option>
            </select>
          </div>
          <div className="field">
            <label>Images</label>
            <select value={vision ? 'yes' : 'no'} onChange={(e) => setVision(e.target.value === 'yes')}>
              <option value="yes">Can read images</option>
              <option value="no">Text only</option>
            </select>
          </div>
        </div>
        <div className="field"><label>API key (stored in ~/.flock, never in the vault)</label><input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" placeholder="sk-…  (leave empty for a local model)" /></div>
        <div className="row">
          <button className="btn primary" disabled={!name.trim() || !baseUrl.trim() || !model.trim()} onClick={() => void add()}>Add model</button>
          <span className="hint">Then open a chat, click the model name and pick it.</span>
        </div>
      </div>
      {message ? <div className="hint">{message}</div> : null}
    </>
  );
}

function SettingsPanel({ project }: { project?: Project }) {
  const ui = useUi();
  const { state } = ui;
  const s = state.settings;

  const save = async (patch: Record<string, unknown>) => {
    await api.patch('/api/settings', patch);
    ui.refresh();
  };

  const stats = state.stats.slice(-14);

  return (
    <>
      <div className="panel-card">
        <b>Theme</b>
        <div className="hint">This changes the whole look: background, panels, lines, text and accent.</div>
        <div className="theme-grid">
          {THEMES.map((t) => (
            <button
              key={t.id}
              className={`theme-card${(s.uiTheme || 'forest') === t.id ? ' on' : ''}`}
              onClick={() => void save({ uiTheme: t.id })}
              title={t.name}
            >
              <span className="theme-swatch" style={{ background: t.bg }}>
                <i style={{ background: t.panel }} />
                <i style={{ background: t.accent }} />
              </span>
              <span>{t.name}</span>
            </button>
          ))}
        </div>
        <div className="grid2">
          <div className="field">
            <label>Mode</label>
            <select value={s.theme} onChange={(e) => void save({ theme: e.target.value })}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="system">System</option>
            </select>
          </div>
          <div className="field">
            <label>Accent</label>
            <select value={s.skin} onChange={(e) => void save({ skin: e.target.value })}>
              <option value="mint">Mint</option>
              <option value="lime">Lime</option>
              <option value="violet">Violet</option>
              <option value="ocean">Ocean</option>
              <option value="rose">Rose</option>
              <option value="ember">Ember</option>
            </select>
          </div>
          <div className="field">
            <label>Card opacity: {Math.round(s.cardOpacity * 100)}%</label>
            <input type="range" min={40} max={100} value={Math.round(s.cardOpacity * 100)} onChange={(e) => void save({ cardOpacity: Number(e.target.value) / 100 })} />
          </div>
          <div className="field">
            <label>Editor command</label>
            <input value={s.editor} onChange={(e) => void save({ editor: e.target.value })} placeholder="code, cursor, zed, system" />
          </div>
          <div className="field">
            <label>Canvas wallpaper URL (empty for none)</label>
            <input
              value={s.wallpaper === 'none' ? '' : s.wallpaper}
              onChange={(e) => void save({ wallpaper: e.target.value || 'none' })}
              placeholder="https://…"
            />
          </div>
          <div className="field">
            <label>Canvas only (hide sidebar and tabs)</label>
            <button className="btn" onClick={() => void save({ canvasOnly: !s.canvasOnly })}>{s.canvasOnly ? 'On' : 'Off'}</button>
          </div>
        </div>
      </div>

      <div className="panel-card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <b>What your agents wrote</b>
          <span className="hint">local only</span>
        </div>
        <div className="row" style={{ gap: 14 }}>
          {(['turns', 'outputTokens', 'lines'] as const).map((key) => {
            const today = state.stats.find((d) => d.day === new Date().toISOString().slice(0, 10));
            const week = state.stats.filter((d) => Date.now() - new Date(d.day).getTime() < 7 * 86400000).reduce((n, d) => n + d[key], 0);
            const month = state.stats.filter((d) => Date.now() - new Date(d.day).getTime() < 31 * 86400000).reduce((n, d) => n + d[key], 0);
            return (
              <div key={key} className="panel-card" style={{ flex: 1, padding: 8 }}>
                <div className="hint">{key === 'outputTokens' ? 'tokens out' : key}</div>
                <b style={{ fontSize: 15 }}>{key === 'outputTokens' ? tokens(today?.[key] || 0) : today?.[key] || 0}</b>
                <div className="hint">week {key === 'outputTokens' ? tokens(week) : week} · month {key === 'outputTokens' ? tokens(month) : month}</div>
              </div>
            );
          })}
        </div>
        <div className="row" style={{ alignItems: 'flex-end', height: 46, gap: 3 }}>
          {stats.map((d) => {
            const max = Math.max(1, ...stats.map((x) => x.outputTokens));
            return <div key={d.day} title={`${d.day}: ${d.outputTokens} tokens`} style={{ flex: 1, height: `${Math.max(4, (d.outputTokens / max) * 100)}%`, background: 'var(--accent)', borderRadius: 3, opacity: 0.75 }} />;
          })}
        </div>
      </div>

      <SyncCard />

      <div className="panel-card">
        <b>Files</b>
        <div className="hint">Vault: <code>vault/</code> in the app folder. Chats, notes, canvases, cards and accounts are plain files. Nothing goes through a server but this one.</div>
        {project ? <div className="hint">Project folder: <code>{project.folder}</code></div> : null}
        <div className="row">
          <button className="btn tiny" onClick={() => { void api.post(`/api/projects/${project?.id}/open-editor`); }}>Open the folder</button>
          <button className="btn tiny" onClick={async () => {
            if (!project?.id) return;
            try {
              const r = await api.post<{ ok: boolean; text: string }>(`/api/projects/${project.id}/build-map`);
              alert(r.text);
            } catch (e) { alert(String(e)); }
          }}>Build project map</button>
          <button className="btn tiny" onClick={() => ui.openPanel('remote')}>Remote control</button>
          <button className="btn tiny" onClick={() => ui.openPanel('trash')}>Deleted items</button>
          <button className="btn tiny" onClick={() => ui.openPanel('skills')}>Skills</button>
          <button className="btn tiny" onClick={() => ui.openPanel('providers')}>Models</button>
          <button className="btn tiny ghost" onClick={() => ui.openPanel('help')}>Help</button>
          <button className="btn tiny" onClick={() => {
            const native = (window as unknown as { FlockNative?: { checkForUpdates: () => void } }).FlockNative;
            if (native) native.checkForUpdates();
            else window.open('https://github.com/syedibraheemshah26-lgtm/flock/releases', '_blank');
          }}>Check for updates</button>
        </div>
      </div>
    </>
  );
}

function SyncCard() {
  const ui = useUi();
  const { state } = ui;
  const s = state.settings;
  const [url, setUrl] = useState(s.syncUrl || '');
  const [name, setName] = useState(s.syncDeviceName || '');
  const [email, setEmail] = useState(state.syncEmail || '');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const paired = Boolean(state.syncPaired);
  const last = state.syncLastAt ? new Date(state.syncLastAt).toLocaleString() : 'never';

  useEffect(() => { setUrl(s.syncUrl || ''); setName(s.syncDeviceName || ''); setEmail(state.syncEmail || ''); }, [s.syncUrl, s.syncDeviceName, state.syncEmail]);

  const auth = async (mode: 'signup' | 'signin') => {
    setBusy(true); setMessage(mode === 'signup' ? 'Making your account…' : 'Signing in…');
    try {
      await api.patch('/api/settings', { syncUrl: url.trim(), syncDeviceName: name.trim(), syncEmail: email.trim().toLowerCase() });
      const res = await api.post<{ ok: boolean; text: string }>('/api/sync/client-signin', { url: url.trim(), email: email.trim().toLowerCase(), password, name: name.trim() || 'This device', mode });
      setPassword('');
      setMessage(res.text);
      ui.refresh();
    } catch (err) {
      setMessage(String(err));
    } finally { setBusy(false); }
  };

  const now = async () => {
    setBusy(true); setMessage('Syncing…');
    try {
      const res = await api.post<{ ok: boolean; text: string }>('/api/sync/now');
      setMessage(res.text);
      ui.refresh();
    } catch (err) { setMessage(String(err)); } finally { setBusy(false); }
  };

  const unpair = async () => {
    await api.post('/api/sync/unpair');
    setPassword('');
    setMessage('Signed out on this device. Your work on this device stays here.');
    ui.refresh();
  };

  return (
    <div className="panel-card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>Sync between your devices</b>
        <span className={`badge ${paired ? 'ok' : 'warn'}`}>{paired ? `signed in · ${state.syncEmail || 'account'}` : 'not signed in'}</span>
      </div>
      <div className="hint">
        The cloud does one job only: it keeps your chats, canvases, notes and settings in one place,
        so work you start on the desktop opens on the phone. No agent runs on the cloud. Your keys,
        tokens and account sign-ins never leave this device.
      </div>
      <div className="grid2">
        <div className="field"><label>Cloud address</label><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-flock-cloud" /></div>
        <div className="field"><label>This device's name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="My laptop" /></div>
      </div>
      {paired ? (
        <>
          <div className="hint">Last synced: {last}. Sync runs by itself every minute, and when you press the button.</div>
          <div className="row">
            <button className="btn tiny primary" disabled={busy} onClick={() => void now()}>{busy ? 'Syncing…' : 'Sync now'}</button>
            <button className="btn tiny danger" onClick={() => void unpair()}>Sign out this device</button>
          </div>
        </>
      ) : (
        <>
          <div className="field"><label>Email</label><input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="you@example.com" autoComplete="email" /></div>
          <div className="field"><label>Password (sent once, never stored)</label><input value={password} onChange={(e) => setPassword(e.target.value)} type="password" placeholder="At least 8 characters" autoComplete="current-password" /></div>
          <div className="row">
            <button className="btn tiny primary" disabled={busy || !url.trim() || !email.trim() || !password} onClick={() => void auth('signin')}>{busy ? 'Working…' : 'Sign in'}</button>
            <button className="btn tiny" disabled={busy || !url.trim() || !email.trim() || !password} onClick={() => void auth('signup')}>Make account</button>
            <span className="hint">New? Type an email and a password, then press Make account. You only do this once per device.</span>
          </div>
        </>
      )}
      {message ? <div className="hint">{message}</div> : null}
    </div>
  );
}

function RemotePanel() {
  const [data, setData] = useState<{ url: string; qr: string; token: string } | null>(null);
  useEffect(() => {
    void api.get<{ url: string; qr: string; token: string }>('/api/remote').then(setData).catch(() => setData(null));
  }, []);
  return (
    <div className="panel-card">
      {data ? (
        <>
          <div className="qr" dangerouslySetInnerHTML={{ __html: data.qr }} />
          <div className="hint">Scan this on your phone, on the same Wi-Fi. The link carries a token for this session.</div>
          <code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{data.url}</code>
          <div className="hint">Run the server with <code>FLOCK_REMOTE=1</code> to make every API call need the token, including the ones from the phone.</div>
        </>
      ) : (
        <div className="hint">The remote link is not ready.</div>
      )}
    </div>
  );
}

function TrashPanel() {
  const ui = useUi();
  const [items, setItems] = useState<{ name: string; at: number; kind: string }[]>([]);
  useEffect(() => { void api.get<{ name: string; at: number; kind: string }[]>('/api/trash').then(setItems); }, []);
  return (
    <>
      <div className="hint">Items you delete stay here for 3 days. Notes and cards can come back with one click.</div>
      {items.length === 0 ? <div className="hint">Nothing deleted.</div> : null}
      {items.map((item) => (
        <div className="panel-card" key={item.name}>
          <div className="row">
            <span className="badge">{item.kind}</span>
            <span style={{ flex: 1, fontSize: 12 }}>{item.name}</span>
            <span className="hint">{new Date(item.at).toLocaleDateString()}</span>
            <button className="btn tiny" onClick={async () => {
              const res = await api.post<{ ok: boolean; kind?: string }>('/api/trash/restore', { name: item.name });
              ui.toast(res.ok ? `Restored to ${res.kind}.` : 'This kind cannot be restored by hand; the files are in vault/trash.', res.ok ? 'info' : 'warn');
              ui.refresh();
              setItems(items.filter((i) => i.name !== item.name));
            }}>Restore</button>
          </div>
        </div>
      ))}
    </>
  );
}

function ProjectPanel({ onDone }: { onDone: () => void }) {
  const ui = useUi();
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  return (
    <>
      <div className="field"><label>Project name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="My app" autoFocus /></div>
      <div className="field"><label>Code folder (empty makes one under ~/.flock/workspaces)</label><input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/home/me/code/app" /></div>
      <div className="row">
        <button className="btn primary" disabled={!name.trim()} onClick={async () => {
          const project = await api.post<Project>('/api/projects', { name, folder: folder || undefined });
          ui.refresh();
          const state = await api.state();
          const canvas = state.canvases.find((c) => c.id === project.defaultCanvasId);
          if (canvas) ui.openView({ kind: 'canvas', id: canvas.id });
          onDone();
        }}>Make project</button>
        <button className="btn ghost" onClick={onDone}>Cancel</button>
      </div>
      <div className="hint">A project is a code folder plus as many canvases as you like.</div>
    </>
  );
}

function CanvasPanel({ onDone, project }: { onDone: () => void; project?: Project }) {
  const ui = useUi();
  const [name, setName] = useState('');
  const [wallpaper, setWallpaper] = useState(ui.state.settings.wallpaper === 'none' ? '' : ui.state.settings.wallpaper);
  const canvases = ui.state.canvases.filter((c) => c.projectId === project?.id);
  return (
    <>
      <div className="field"><label>New canvas name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Main" /></div>
      <div className="row">
        <button className="btn primary" disabled={!name.trim() || !project} onClick={async () => {
          if (!project) return;
          const canvas = await api.post<Canvas>('/api/canvases', { projectId: project.id, name });
          ui.refresh();
          ui.openView({ kind: 'canvas', id: canvas.id });
          onDone();
        }}>Make canvas</button>
      </div>
      <div className="field"><label>Wallpaper for every canvas (URL, empty for dots)</label>
        <input value={wallpaper} onChange={(e) => setWallpaper(e.target.value)} placeholder="https://…" />
      </div>
      <button className="btn tiny" onClick={async () => { await api.patch('/api/settings', { wallpaper: wallpaper || 'none' }); ui.refresh(); }}>Save wallpaper</button>
      <div className="hint">Canvases in {project?.name}:{project?.originDeviceId && project.originDeviceId !== ui.state.settings.syncDeviceId ? '  (started on another device)' : ''}</div>
      {canvases.map((c) => (
        <div className="row" key={c.id}>
          <span style={{ flex: 1 }}>{c.name} <span className="hint">{c.cards.length} cards</span></span>
          <button className="btn tiny ghost" onClick={() => ui.openView({ kind: 'canvas', id: c.id })}>Open</button>
          <button className="btn tiny danger" onClick={async () => { await api.del(`/api/canvases/${c.id}`); ui.refresh(); }}>Delete</button>
        </div>
      ))}
    </>
  );
}

function SkillsPanel() {
  const ui = useUi();
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      <div className="hint">A skill is a Markdown file in <code>vault/skills</code>. Type <code>/name</code> in a chat to attach it.</div>
      {ui.state.skills.map((skill) => (
        <div className="panel-card" key={skill}>
          <div className="row">
            <b>/{skill}</b>
            <div style={{ flex: 1 }} />
            <button className="btn tiny" onClick={async () => {
              const res = await api.get<{ name: string; body: string }>(`/api/skills/${skill}`);
              setEditing(skill); setName(skill); setBody(res.body);
            }}>Edit</button>
          </div>
        </div>
      ))}
      <div className="panel-card">
        <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="review" /></div>
        <div className="field"><label>Instructions</label><textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="When this skill is attached, do…" /></div>
        <div className="row">
          <button className="btn primary" disabled={!name.trim()} onClick={async () => {
            await api.post('/api/skills', { name, body });
            ui.refresh();
            ui.toast(`${editing ? 'Updated' : 'Saved'} /${name}.`);
            setEditing(null); setName(''); setBody('');
          }}>{editing ? 'Save skill' : 'Add skill'}</button>
        </div>
      </div>
    </>
  );
}

function HelpPanel() {
  return (
    <>
      <div className="hint">Flock runs Claude Code agents on a canvas. Each chat is a real agent with its own folder, model, permissions and Claude account.</div>
      <div className="panel-card">
        <b>Shortcuts</b>
        <div className="hint">⌘K / Ctrl+K find and go to anything · Shift+click selects more cards · Alt+drag or middle-drag pans · Ctrl+wheel zooms · Enter sends · Shift+Enter is a new line</div>
      </div>
      <div className="panel-card">
        <b>Accounts</b>
        <div className="hint">Add as many Claude accounts as you like. Each has its own config dir. The first ready account runs a chat. On a usage limit it cools until the reset time and the next account continues, with a digest of the chat so far.</div>
      </div>
      <div className="panel-card">
        <b>Files</b>
        <div className="hint">Everything is under <code>vault/</code>: <code>projects/&lt;id&gt;/chats/*.json</code>, <code>canvases/*.json</code>, <code>notes/*.md</code>, <code>cards/*.html</code>, <code>accounts.json</code>. Undo uses a hidden git repo inside the project folder.</div>
      </div>
    </>
  );
}

// --- find and jump ------------------------------------------------------------
export function Palette({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(0);
  const [remote, setRemote] = useState<{ kind: string; id: string; title: string; snippet: string }[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      if (!q.trim()) { setRemote([]); return; }
      void api.get<{ kind: string; id: string; title: string; snippet: string }[]>(`/api/search?q=${encodeURIComponent(q)}`).then(setRemote).catch(() => setRemote([]));
    }, 130);
    return () => window.clearTimeout(handle);
  }, [q]);

  const items = useMemo(() => {
    const { state } = ui;
    const local: { kind: string; title: string; sub?: string; view: View }[] = [];
    for (const p of state.projects) {
      local.push({ kind: 'project', title: p.name, sub: p.folder, view: { kind: 'canvas', id: p.defaultCanvasId || '' } });
    }
    for (const c of state.canvases) local.push({ kind: 'canvas', title: c.name, sub: 'canvas', view: { kind: 'canvas', id: c.id } });
    for (const c of state.chats) local.push({ kind: 'chat', title: c.title, sub: c.isConductor ? 'assistant' : c.status, view: { kind: 'chat', id: c.id } });
    for (const n of state.notes) local.push({ kind: 'note', title: n.title, sub: 'note', view: { kind: 'note', id: n.id } });
    for (const c of state.cards) local.push({ kind: 'card', title: c.title, sub: 'card', view: { kind: 'card', id: c.id } });
    for (const f of state.focuses) local.push({ kind: 'focus', title: f.name, sub: 'saved focus', view: { kind: 'focus', id: f.canvasId, meta: f.cardIds.join(',') } });
    for (const r of remote) {
      if (r.kind === 'project') continue;
      local.push({
        kind: r.kind,
        title: r.title,
        sub: r.snippet,
        view: r.kind === 'chat' ? { kind: 'chat', id: r.id } : r.kind === 'note' ? { kind: 'note', id: r.id } : r.kind === 'card' ? { kind: 'card', id: r.id } : { kind: 'canvas', id: r.id },
      });
    }
    const needle = q.trim().toLowerCase();
    const seen = new Set<string>();
    return local
      .filter((item) => item.view.id)
      .filter((item) => !needle || `${item.kind} ${item.title} ${item.sub || ''}`.toLowerCase().includes(needle))
      .filter((item) => {
        const key = `${item.kind}:${item.view.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 30);
  }, [q, remote, ui]);

  const go = (item: { view: View }) => {
    ui.openView(item.view);
    onClose();
  };

  return (
    <div className="modal-back" style={{ alignItems: 'flex-start', paddingTop: 0 }} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette">
        <input
          ref={inputRef}
          value={q}
          placeholder="Go to a project, canvas, agent, note or card…"
          onChange={(e) => { setQ(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(items.length - 1, i + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
            if (e.key === 'Enter' && items[index]) go(items[index]);
            if (e.key === 'Escape') onClose();
          }}
        />
        <div className="palette-list">
          {items.map((item, i) => (
            <button key={`${item.kind}-${item.view.id}-${i}`} className={`palette-item${i === index ? ' hl' : ''}`} onMouseEnter={() => setIndex(i)} onClick={() => go(item)}>
              <span className="kind">{item.kind}</span>
              <span>{item.title}</span>
              <span className="sub">{item.sub}</span>
            </button>
          ))}
          {items.length === 0 ? <div className="hint" style={{ padding: 10 }}>No match.</div> : null}
        </div>
      </div>
    </div>
  );
}
