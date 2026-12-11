import { useEffect, useMemo, useRef, useState } from 'react';
import type { Account, Chat, ChatMessage, PermissionMode, Step } from '../shared/types';
import { api, timeAgo, tokens } from './api';
import { md } from './md';
import { useUi } from './ui';

const MODELS = ['opus', 'sonnet', 'haiku'];
const ENGINE_LABEL: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  deepseek: 'DeepSeek Harness',
  demo: 'Demo agent',
  openai: 'Custom model',
};
const ENGINE_MODELS: Record<string, string[]> = {
  claude: MODELS,
  codex: ['gpt-5-codex', 'gpt-5', 'o4-mini'],
  opencode: ['', 'opencode/grok-code', 'opencode/qwen3-coder'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  demo: [],
  openai: [],
};
const PERMISSIONS: { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'plan', label: 'Read only', hint: 'Plan mode: it reads and plans, no writes' },
  { value: 'default', label: 'Ask first', hint: 'Claude Code asks before a tool runs' },
  { value: 'acceptEdits', label: 'Edit freely', hint: 'It edits files without asking' },
  { value: 'bypass', label: 'No guardrails', hint: 'It may run any command' },
];

type Popover = null | 'model' | 'perm' | 'account' | 'options' | 'schedule' | 'tag' | 'skill';

export function ChatPanel({ chatId, full = false }: { chatId: string; full?: boolean }) {
  const ui = useUi();
  const chat = ui.state.chats.find((c) => c.id === chatId);
  const [text, setText] = useState('');
  const [popover, setPopover] = useState<Popover>(null);
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [tagQuery, setTagQuery] = useState('');
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const project = chat ? ui.state.projects.find((p) => p.id === chat.projectId) : undefined;

  useEffect(() => {
    if (!chat) return;
    void api.get<string[]>(`/api/projects/${chat.projectId}/files`).then(setFiles).catch(() => setFiles([]));
  }, [chat?.projectId, chat?.id]);

  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length, chat?.messages[chat.messages.length - 1]?.text]);

  const tagMatches = useMemo(() => {
    if (!chat) return [];
    const q = tagQuery.toLowerCase();
    const notes = ui.state.notes.filter((n) => n.title.toLowerCase().includes(q)).map((n) => ({ kind: 'note', label: n.title, value: n.title }));
    const chats = ui.state.chats.filter((c) => c.id !== chat.id && c.title.toLowerCase().includes(q)).map((c) => ({ kind: 'chat', label: c.title, value: c.title }));
    const canvases = ui.state.canvases.filter((c) => c.projectId === chat.projectId && c.name.toLowerCase().includes(q)).map((c) => ({ kind: 'canvas', label: c.name, value: c.name }));
    const fs = files.filter((f) => f.toLowerCase().includes(q)).slice(0, 8).map((f) => ({ kind: 'file', label: f, value: f }));
    return [...notes, ...chats, ...canvases, ...fs].slice(0, 10);
  }, [tagQuery, files, chat, ui.state]);

  if (!chat) return <div className="empty">This agent is gone.</div>;

  const running = chat.status === 'running';
  const cooling = ui.state.accounts.filter((a) => a.state === 'cooling');
  const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
  const retryable = !running && Boolean(chat.lastError) && Boolean(lastUser);

  const retry = async () => {
    if (!lastUser) return;
    chat.lastError = null;
    await api.post(`/api/chats/${chat.id}/messages`, { text: lastUser.text });
    ui.refresh();
  };

  const patch = async (body: Record<string, unknown>) => {
    await api.patch(`/api/chats/${chat.id}`, body);
    ui.refresh();
  };

  const send = async () => {
    const value = text.trim();
    if (!value) return;
    setText('');
    setPopover(null);
    setBusy(true);
    try {
      await api.post(`/api/chats/${chat.id}/messages`, { text: value });
    } catch (err) {
      ui.toast(String(err), 'error');
      setText(value);
    } finally {
      setBusy(false);
    }
  };

  const onInput = (value: string) => {
    setText(value);
    const caret = inputRef.current?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const tag = before.match(/@([\w./-]*)$/);
    if (tag) {
      setTagQuery(tag[1]);
      setPopover('tag');
      return;
    }
    const skill = before.match(/^\/([\w-]*)$/);
    if (skill) {
      setPopover('skill');
      return;
    }
    if (popover === 'tag' || popover === 'skill') setPopover(null);
  };

  const insertTag = (value: string) => {
    const caret = inputRef.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([\w./-]*)$/, `@${value} `);
    setText(before + text.slice(caret));
    setPopover(null);
    inputRef.current?.focus();
  };

  const attachSkill = (name: string, plain: string) => {
    const skills = Array.from(new Set([...chat.skills, name]));
    void patch({ skills });
    setText(`${plain} ${plain.endsWith(' ') ? '' : ''}${skillText(name)}`.trim());
    setPopover(null);
  };

  const skillText = (name: string) => {
    const body = (ui.state.skills || []).includes(name) ? '' : '';
    return body;
  };

  const startVoice = () => {
    const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      ui.toast('This browser has no speech-to-text.', 'warn');
      return;
    }
    const rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    let base = text;
    rec.onresult = (event: SpeechEventLike) => {
      let chunk = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) chunk += event.results[i][0].transcript;
      setText(`${base}${base && !base.endsWith(' ') ? ' ' : ''}${chunk}`);
    };
    rec.onend = () => ui.toast('Voice typing stopped.');
    rec.start();
    ui.toast('Talk. The words appear in the box; press Enter to send.');
  };

  return (
    <div className="chat">
      <div className="chat-log" ref={logRef}>
        {chat.messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-icon">✦</div>
            <h2>{chat.isConductor ? 'Your Flock assistant' : 'Ready when you are'}</h2>
            <p>
              {chat.isConductor
                ? 'Ask it to start an agent, list the agents, or read one.'
                : `It writes real files in ${project?.folder || 'the project folder'}, and you can undo any turn.`}
            </p>
            <div className="chat-suggest">
              {(chat.isConductor
                ? ['What are my agents doing?', 'Start an agent for the readme', 'List my projects']
                : ['What is in this folder?', 'Add a short README for this project', 'Make a small landing page', 'Fix the first error you find']
              ).map((s) => (
                <button key={s} className="chip-suggest" onClick={() => { setText(s); inputRef.current?.focus(); }}>{s}</button>
              ))}
            </div>
          </div>
        ) : null}
        {chat.messages.map((message) => (
          <MessageView
            key={message.id}
            chat={chat}
            message={message}
            open={Boolean(openSteps[message.id])}
            onToggle={() => setOpenSteps((s) => ({ ...s, [message.id]: !s[message.id] }))}
            onUndo={async () => {
              const res = await api.post<{ ok: boolean; text: string }>(`/api/chats/${chat.id}/undo`);
              ui.toast(res.text, res.ok ? 'info' : 'warn');
              ui.refresh();
            }}
          />
        ))}
        {running ? <div className="hint"><span className="spin" style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', border: '1.5px solid var(--line)', borderTopColor: 'var(--accent)', animation: 'spin .8s linear infinite' }} /> working…</div> : null}
      </div>

      <div className="composer">
        {chat.queue.length ? (
          <div className="queue">Queued: {chat.queue.map((q, i) => <span key={i} className="badge" style={{ marginRight: 4 }}>{q.slice(0, 40)}</span>)}</div>
        ) : null}
        {chat.scheduled.length ? (
          <div className="queue">Scheduled: {chat.scheduled.map((s) => <span key={s.id} className="badge warn" style={{ marginRight: 4 }}>{new Date(s.at).toLocaleTimeString()} · {s.text.slice(0, 24)}</span>)}</div>
        ) : null}

        {retryable ? (
          <div className="retry-bar">
            <span className="badge err">{chat.providerId ? 'model' : 'account'} stopped this turn</span>
            {ui.state.accounts.length === 0 && ui.state.providers.length === 0 ? (
              <button className="btn tiny primary" onClick={() => ui.openPanel('accounts')}>Add an account</button>
            ) : null}
            <button className="btn tiny" onClick={() => void retry()}>Retry</button>
            {cooling.length ? (
              <button
                className="btn tiny primary"
                title={`Use ${cooling[0].label} now and continue`}
                onClick={async () => {
                  await api.post(`/api/accounts/${cooling[0].id}/resume`);
                  ui.refresh();
                  await retry();
                }}
              >
                Continue on {cooling[0].label}
              </button>
            ) : null}
            <button className="btn tiny ghost" onClick={() => setPopover('model')}>Switch model</button>
          </div>
        ) : null}

        <div className="chips">
          {chat.engine && chat.engine !== 'claude' && chat.engine !== 'openai' ? (
            <span className="badge accent" title="Which engine runs this chat">{ENGINE_LABEL[chat.engine]}</span>
          ) : null}
          {chat.providerId ? (
            <span className="badge accent" title="This engine talks to your own endpoint">{`${ENGINE_LABEL[chat.engine || 'claude']}`} + {providerName(chat, ui.state.providers)}</span>
          ) : chat.engine === 'demo' ? null : (
            <>
              <button className="pill" onClick={() => setPopover(popover === 'account' ? null : 'account')} title="Which Claude account runs this chat">
                <span className={`badge ${chat.accountId ? 'accent' : ''}`}>{accountLabel(chat, ui.state.accounts) || 'auto account'}</span>
                {chat.pinAccount ? <span className="badge">pinned</span> : null}
              </button>
              {chat.autoSwitch ? <span className="badge ok" title="Switches account when the current one hits its limit">auto-switch</span> : <span className="badge warn">no switch</span>}
            </>
          )}
          {chat.ownCopy ? <span className="badge accent" title={chat.branch || ''}>own copy</span> : null}
          {chat.flowTo ? <span className="badge accent">flows to {ui.state.chats.find((c) => c.id === chat.flowTo)?.title}</span> : null}
        </div>

        <div className="composer-box" style={{ position: 'relative' }}>
          <textarea
            ref={inputRef}
            value={text}
            rows={full ? 3 : 2}
            placeholder={running ? 'Type now, it sends when this turn ends (or is read at the next step)…' : 'Ask for anything. @ to point at a note or file. / for a skill.'}
            onChange={(e) => onInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items || []);
              const image = items.find((i) => i.type.startsWith('image/'));
              if (image) ui.toast('Images are not sent by this build; save the file in the project and point at it with @.', 'warn');
            }}
          />

          {popover === 'tag' ? (
            <div className="menu above">
              <div className="menu-label">Point the agent at</div>
              {tagMatches.length === 0 ? <div className="hint" style={{ padding: '4px 8px' }}>No match.</div> : null}
              {tagMatches.map((m) => (
                <button key={`${m.kind}-${m.value}`} className="menu-item" onClick={() => insertTag(m.value)}>
                  <span className="badge">{m.kind}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.label}</span>
                </button>
              ))}
            </div>
          ) : null}

          {popover === 'skill' ? (
            <div className="menu above">
              <div className="menu-label">Skills</div>
              {ui.state.skills.length === 0 ? <div className="hint" style={{ padding: '4px 8px' }}>No skills yet. Add one in Settings → Skills.</div> : null}
              {ui.state.skills.map((s) => (
                <button key={s} className="menu-item" onClick={() => attachSkill(s, '')}>
                  /{s}
                  {chat.skills.includes(s) ? <span className="sub">attached</span> : null}
                </button>
              ))}
              <button className="menu-item" onClick={() => { ui.openPanel('skills'); setPopover(null); }}>Manage skills…</button>
            </div>
          ) : null}

          {popover === 'model' ? (
            <div className="menu above">
              <div className="menu-label">Engine</div>
              {(['claude', 'codex', 'opencode', 'deepseek', 'demo'] as const).map((id) => {
                const info = ui.state.engines.find((e) => e.id === id);
                const mine = ui.state.accounts.filter((a) => (a.engine || 'claude') === id);
                return (
                  <button
                    key={id}
                    className={`menu-item${chat.engine === id && !chat.providerId ? ' hl' : ''}`}
                    onClick={() => { void patch({ engine: id, providerId: null, agent: 'claude' }); setPopover(null); }}
                  >
                    {ENGINE_LABEL[id]}
                    <span className="sub">
                      {id === 'demo' ? 'no account needed'
                        : info && !info.found ? 'not installed'
                        : `${mine.filter((a) => a.state === 'ready').length}/${mine.length} ready`}
                    </span>
                  </button>
                );
              })}
              {chat.engine !== 'openai' && chat.engine !== 'demo' ? (
                <>
                  <div className="menu-label">{ENGINE_LABEL[chat.engine]} models</div>
                  {(ENGINE_MODELS[chat.engine] || []).map((m) => (
                    <button key={m || 'default'} className={`menu-item${chat.model === m ? ' hl' : ''}`} onClick={() => { void patch({ model: m }); setPopover(null); }}>
                      {m || 'engine default'}
                      <span className="sub">{m === 'sonnet' ? 'everyday' : m === 'opus' ? 'deepest' : m === 'haiku' ? 'fastest' : ''}</span>
                    </button>
                  ))}
                </>
              ) : null}
              <div className="menu-label">Custom models</div>
              {ui.state.providers.length === 0 ? (
                <button className="menu-item" onClick={() => { ui.openPanel('providers'); setPopover(null); }}>Add an OpenAI-compatible model…</button>
              ) : null}
              <div className="hint" style={{ padding: '4px 8px' }}>On {chat.engine !== 'openai' && chat.engine !== 'demo' ? ENGINE_LABEL[chat.engine] : 'Claude Code'} (no paid account needed) or on its own:</div>
              {ui.state.providers.map((p) => (
                <button
                  key={p.id}
                  className={`menu-item${chat.providerId === p.id ? ' hl' : ''}`}
                  onClick={() => { void patch({ providerId: p.id, agent: chat.engine === 'openai' ? 'openai' : 'claude', engine: chat.engine === 'openai' ? 'claude' : chat.engine }); setPopover(null); }}
                >
                  {p.name}
                  <span className="sub">{p.model} · {p.vision ? 'images ok' : 'text only'}</span>
                </button>
              ))}
              <button className="menu-item" onClick={() => { ui.openPanel('providers'); setPopover(null); }}>Manage models…</button>
            </div>
          ) : null}

          {popover === 'perm' ? (
            <div className="menu above">
              <div className="menu-label">Permissions</div>
              {PERMISSIONS.map((p) => (
                <button key={p.value} className={`menu-item${chat.permission === p.value ? ' hl' : ''}`} onClick={() => { void patch({ permission: p.value }); setPopover(null); }}>
                  {p.label}
                  <span className="sub">{p.value}</span>
                </button>
              ))}
              <div className="hint" style={{ padding: '4px 8px' }}>{PERMISSIONS.find((p) => p.value === chat.permission)?.hint}</div>
            </div>
          ) : null}

          {popover === 'account' ? (
            <div className="menu above">
              <div className="menu-label">Account for the next turn</div>
              {ui.state.accounts.length === 0 ? <div className="hint" style={{ padding: '4px 8px' }}>No account yet.</div> : null}
              {ui.state.accounts.map((a) => (
                <button
                  key={a.id}
                  className={`menu-item${chat.accountId === a.id ? ' hl' : ''}`}
                  onClick={() => { void patch({ accountId: a.id, pinAccount: true }); setPopover(null); }}
                >
                  <span className={`state-${a.state}`} style={{ width: 8, height: 8, borderRadius: '50%' }} />
                  {a.label}
                  <span className="sub">{a.state}</span>
                </button>
              ))}
              <button className="menu-item" onClick={() => { void patch({ accountId: null, pinAccount: false }); setPopover(null); }}>
                Auto: use the first ready account
              </button>
              <button className="menu-item" onClick={() => { void patch({ pinAccount: !chat.pinAccount }); setPopover(null); }}>
                {chat.autoSwitch ? 'Turn auto-switch off' : 'Turn auto-switch on'}
                <span className="sub">{chat.autoSwitch ? 'on' : 'off'}</span>
              </button>
              <button className="menu-item" onClick={() => { ui.openPanel('accounts'); setPopover(null); }}>Manage accounts…</button>
            </div>
          ) : null}

          {popover === 'schedule' ? (
            <div className="menu above">
              <div className="menu-label">Send later</div>
              <div style={{ padding: 6 }}>
                <input
                  type="datetime-local"
                  id={`sched-${chat.id}`}
                  style={{ width: '100%', background: 'var(--bg-2)', border: '1px solid var(--line)', borderRadius: 8, padding: '5px 7px' }}
                />
                <div className="row" style={{ marginTop: 6 }}>
                  <button
                    className="btn tiny primary"
                    onClick={() => {
                      const el = document.getElementById(`sched-${chat.id}`) as HTMLInputElement | null;
                      if (!el?.value) return;
                      const at = new Date(el.value).getTime();
                      const scheduled = [...chat.scheduled, { id: Math.random().toString(36).slice(2), at, text: text.trim() || '(the prompt in the box)' }];
                      void patch({ scheduled });
                      setText('');
                      setPopover(null);
                      ui.toast(`Scheduled for ${new Date(at).toLocaleString()}.`);
                    }}
                  >
                    Schedule
                  </button>
                </div>
                <div className="hint" style={{ marginTop: 6 }}>It sends after the reset, even if your plan limit is in the way.</div>
              </div>
            </div>
          ) : null}

          {popover === 'options' ? (
            <div className="menu above">
              <div className="menu-label">How much it may do</div>
              {PERMISSIONS.map((p) => (
                <button key={p.value} className={`menu-item${chat.permission === p.value ? ' hl' : ''}`} onClick={() => { void patch({ permission: p.value }); setPopover(null); }}>
                  {p.label}
                  <span className="sub">{p.hint}</span>
                </button>
              ))}
              <div className="menu-label">This agent</div>
              <button className="menu-item" onClick={() => { void patch({ bell: !chat.bell }); setPopover(null); }}>{chat.bell ? 'Ring off' : 'Ring when done'}<span className="sub">bell</span></button>
              <button className="menu-item" onClick={async () => {
                const res = await api.post<{ ok: boolean; text?: string }>(`/api/chats/${chat.id}/own-copy`);
                ui.toast(res.text || 'Done.', res.ok ? 'info' : 'warn');
                ui.refresh();
                setPopover(null);
              }}>{chat.ownCopy ? 'Own copy: on' : 'Give it its own copy'}</button>
              {chat.ownCopy ? (
                <button className="menu-item" onClick={async () => {
                  const res = await api.post<{ ok: boolean; out?: string }>(`/api/projects/${chat.projectId}/merge`, { chatId: chat.id });
                  ui.toast(res.ok ? 'Changes brought into the project folder.' : `Merge failed: ${res.out || ''}`, res.ok ? 'info' : 'warn');
                  setPopover(null);
                }}>Bring its changes back</button>
              ) : null}
              <button className="menu-item" onClick={() => { ui.openPanel('settings'); setPopover(null); }}>Settings…</button>
              <button className="menu-item" onClick={async () => {
                await api.post(`/api/projects/${chat.projectId}/open-editor`);
                setPopover(null);
              }}>Open the folder in your editor</button>
              <button className="menu-item" onClick={() => { void patch({ queue: [] }); setPopover(null); }}>Clear the queue<span className="sub">{chat.queue.length}</span></button>
              <button className="menu-item" onClick={async () => {
                ui.closeView(`chat:${chat.id}`);
                await api.del(`/api/chats/${chat.id}`);
                ui.refresh();
              }}>Delete this agent</button>
            </div>
          ) : null}

          <div className="composer-row">
            <button className={`pill${popover === 'model' ? ' on' : ''}`} onClick={() => setPopover(popover === 'model' ? null : 'model')}>
              {chat.providerId ? `${ENGINE_LABEL[chat.engine || 'claude']} · ${providerName(chat, ui.state.providers)}` : `${ENGINE_LABEL[chat.engine || 'claude']} · ${chat.model || 'default'}`} ▾
            </button>

            <button className="pill" title="Send later" onClick={() => setPopover(popover === 'schedule' ? null : 'schedule')}>⏰</button>
            <button className="pill" title="Voice typing" onClick={startVoice}>🎙</button>
            <div className="grow" />
            <button className={`pill${popover === 'options' ? ' on' : ''}`} title="More" onClick={() => setPopover(popover === 'options' ? null : 'options')}>⋯</button>
            {running ? (
              <button className="btn tiny danger" onClick={() => void api.post(`/api/chats/${chat.id}/stop`)}>Stop</button>
            ) : (
              <button className="btn tiny primary" disabled={!text.trim() || busy} onClick={() => void send()}>Send</button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function accountLabel(chat: Chat, accounts: Account[]): string {
  const a = accounts.find((x) => x.id === chat.accountId);
  return a?.label || '';
}

function providerName(chat: Chat, providers: { id: string; name: string }[]): string {
  return providers.find((p) => p.id === chat.providerId)?.name || 'custom model';
}

function MessageView({ chat, message, open, onToggle, onUndo }: {
  chat: Chat;
  message: ChatMessage;
  open: boolean;
  onToggle: () => void;
  onUndo: () => void;
}) {
  const steps = message.steps || [];
  const [stepOpen, setStepOpen] = useState<string | null>(null);

  if (message.role === 'user') return <div className="msg user">{message.text}</div>;
  if (message.role === 'system') {
    return <div className={`msg system${message.status === 'error' ? ' err' : ''}`}>{message.text}</div>;
  }

  const kinds = summarizeSteps(steps);

  return (
    <div className="msg assistant">
      {message.text ? <div className="prose" dangerouslySetInnerHTML={{ __html: md(message.text) }} /> : null}

      {steps.length ? (
        <div className="steps">
          <button className="steps-head" onClick={onToggle}>
            {message.status === 'running' ? <span className="spin" /> : <span>{open ? '▾' : '▸'}</span>}
            <span>{steps.length} step{steps.length === 1 ? '' : 's'}</span>
            <span style={{ color: 'var(--muted)' }}>· {kinds}</span>
          </button>
          {open ? (
            <div className="steps-list">
              {steps.map((step) => (
                <div className="step" key={step.id}>
                  <button className="step-head" onClick={() => setStepOpen((s) => (s === step.id ? null : step.id))}>
                    <span className="k">{step.kind}</span>
                    <span className="label">{step.label}</span>
                    {step.ok === false ? <span className="badge err">fail</span> : null}
                  </button>
                  {stepOpen === step.id || (step.kind === 'bash' && step.output) ? (
                    <div className="step-body">
                      {step.detail ? <div>{step.detail}</div> : null}
                      {step.output ? <pre>{step.output}</pre> : null}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {message.status === 'limit' ? (
        <div className="msg system err">
          Account limit: {message.error}
          {chat.autoSwitch ? ' Flock moved this chat to the next account.' : ' Auto-switch is off.'}
        </div>
      ) : null}
      {message.status === 'error' ? <div className="msg system err">{message.error}</div> : null}
      {message.switchedFromAccountId ? <div className="hint">Continued on {message.accountLabel} after a limit.</div> : null}

      <div className="msg-foot">
        {message.accountLabel ? <span className="badge accent" title="Account that ran this turn">{message.accountLabel}</span> : null}
        {message.model ? <span className="badge">{message.model}</span> : null}
        {message.usage ? <span>{tokens(message.usage.outputTokens)} out · {tokens(message.usage.inputTokens)} in{message.usage.costUsd ? ` · ${message.usage.costUsd.toFixed(2)}$` : ''}</span> : null}
        <span>{timeAgo(message.at)}</span>
        {message.turnGit && message.status === 'done' ? (
          <button className="btn tiny ghost" title="Put back every file this turn changed" onClick={onUndo}>↶ undo</button>
        ) : null}
      </div>
    </div>
  );
}

function summarizeSteps(steps: Step[]): string {
  if (!steps.length) return '';
  const count = (kind: Step['kind']) => steps.filter((s) => s.kind === kind).length;
  const bits: string[] = [];
  if (count('read')) bits.push(`${count('read')} read`);
  if (count('edit')) bits.push(`${count('edit')} edit`);
  if (count('write')) bits.push(`${count('write')} write`);
  if (count('bash')) bits.push(`${count('bash')} command`);
  if (count('search')) bits.push(`${count('search')} search`);
  if (count('subagent')) bits.push(`${count('subagent')} subagent`);
  return bits.join(', ');
}

// Minimal speech types: the Web Speech API is not in the DOM types.
interface SpeechAlternativeLike { transcript: string }
interface SpeechResultLike { length: number; [i: number]: SpeechAlternativeLike }
interface SpeechEventLike { resultIndex: number; results: { length: number; [i: number]: SpeechResultLike } }
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: SpeechEventLike) => void;
  onend: () => void;
  start: () => void;
}
