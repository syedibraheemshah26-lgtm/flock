import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Account,
  AppState,
  Canvas,
  CardFile,
  Chat,
  ChatMessage,
  FocusView,
  Note,
  Project,
  Provider,
  Settings,
  StatsDay,
  StudioShot,
  StudioStyle,
  Usage,
} from '../shared/types';
import { storeRead, storeWrite } from './store';
import { detectEngines, engineFound } from './engines';
import { BUILTIN_STYLES, STYLE_SKILLS, styleById } from './studio';

export const FLOCK_HOME = process.env.FLOCK_HOME || path.join(os.homedir(), '.flock');
export const VAULT = process.env.FLOCK_VAULT || path.join(process.cwd(), 'vault');

// Sculta: a small pure-Rust 3D modeler made for agents. It runs with no
// install through npx, so the agent can model and render 3D parts on demand.
const SCULTA_SKILL = `# Sculta 3D

Sculta builds watertight 3D parts from a short pipe language and exports them.
It needs no install: call it with npx. Full skill: https://github.com/wrong-nebula/sculta/blob/main/SKILL.md

## Commands

    npx -y sculta-3d spec                     # the language reference, about 485 tokens
    npx -y sculta-3d spec --topic deform      # topics: deform, curves, uv, remesh, scene
    npx -y sculta-3d eval --strict --critique --scene --out scene.glb --render preview.png --draw blueprint.svg < script.sculta
    npx -y sculta-3d render --view quad --out preview.png script.sculta
    npx -y sculta-3d inspect part.stl         # facts: planes, bores, wall thickness
    npx -y sculta-3d lint --json script.sculta

## Rules

- Read \`spec\` once, then write the whole part in one or two scripts. Do not step one primitive per turn.
- Always pass \`--scene\` when the model has more than one part, or the export keeps only the last part.
- Name parts and reuse them. Prefix a helper that is not part of the model with \`_\`.
- Export next to the work: .glb for models, .step for CAD, .3mf or .stl for print, .png for a look, .svg for a blueprint.
- \`--strict\` rolls back a shape that is not watertight. Read the message and fix the script, do not loosen the flag.
- State the unit once with \`units("mm")\` when the sizes are in millimetres.

## MCP server (optional)

    { "mcpServers": { "sculta": { "command": "npx", "args": ["-y", "-p", "sculta-3d", "sculta-mcp"] } } }
`;

const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
export const newId = uid;
export const now = () => Date.now();

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  uiTheme: 'midnight',
  skin: 'ember',
  cardOpacity: 0.94,
  wallpaper: 'none',
  canvasOnly: false,
  editor: 'code',
  reduceMotion: false,
  githubRepo: '',
  githubBranch: 'main',
  githubToken: '',
  renderSeconds: 8,
  renderFps: 30,
  renderSize: '1920x1080',
  syncUrl: '',
  syncToken: '',
  syncEmail: '',
  syncDeviceId: '',
  syncDeviceName: '',
  syncSince: 0,
  syncLastAt: 0,
};

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    // When the mirror is on, a missing file can still be served from the database.
    const mirrored = storeRead(file);
    if (mirrored) {
      try { return JSON.parse(mirrored) as T; } catch { /* ignore */ }
    }
    return fallback;
  }
}

export function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify(value, null, 2);
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
  storeWrite(file, body);
}

export function writeText(file: string, value: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, value, 'utf8');
  fs.renameSync(tmp, file);
  storeWrite(file, value);
}

export function emptyChat(projectId: string, title: string, extra: Partial<Chat> = {}): Chat {
  const t = now();
  return {
    id: uid('chat'),
    projectId,
    title,
    agent: 'claude',
    engine: 'claude',
    providerId: null,
    studioShotId: null,
    permission: 'acceptEdits',
    model: 'sonnet',
    accountId: null,
    pinAccount: false,
    autoSwitch: true,
    ownCopy: false,
    worktreePath: null,
    branch: null,
    sessionId: crypto.randomUUID(),
    messages: [],
    createdAt: t,
    updatedAt: t,
    queue: [],
    scheduled: [],
    bell: false,
    skills: [],
    flowTo: null,
    status: 'idle',
    isConductor: false,
    maxSteps: 120,
    ...extra,
  };
}

export class Vault {
  root = VAULT;
  projects: Project[] = [];
  canvases: Canvas[] = [];
  chats: Chat[] = [];
  notes: Note[] = [];
  cards: CardFile[] = [];
  accounts: Account[] = [];
  providers: Provider[] = [];
  focuses: FocusView[] = [];
  settings: Settings = { ...DEFAULT_SETTINGS };
  stats: StatsDay[] = [];
  shots: StudioShot[] = [];
  customStyles: StudioStyle[] = [];

  // --- paths -----------------------------------------------------------------
  projectDir(id: string) { return path.join(this.root, 'projects', id); }
  projectFile(id: string) { return path.join(this.projectDir(id), 'project.json'); }
  chatsDir(id: string) { return path.join(this.projectDir(id), 'chats'); }
  chatFile(chat: Chat) { return path.join(this.chatsDir(chat.projectId), `${chat.id}.json`); }
  canvasesDir(id: string) { return path.join(this.projectDir(id), 'canvases'); }
  canvasFile(c: Canvas) { return path.join(this.canvasesDir(c.projectId), `${c.id}.json`); }
  noteFile(id: string) { return path.join(this.root, 'notes', `${id}.md`); }
  noteMetaFile(id: string) { return path.join(this.root, 'notes', `${id}.json`); }
  cardFile(id: string) { return path.join(this.root, 'cards', `${id}.html`); }
  cardMetaFile(id: string) { return path.join(this.root, 'cards', `${id}.json`); }
  skillsDir() { return path.join(this.root, 'skills'); }
  trashDir() { return path.join(this.root, 'trash'); }
  shotsDir() { return path.join(this.root, 'shots'); }
  shotFile(id: string) { return path.join(this.shotsDir(), `${id}.json`); }
  stylesFile() { return path.join(this.root, 'styles.json'); }

  // --- lifecycle -------------------------------------------------------------
  load(): void {
    for (const d of ['projects', 'notes', 'cards', 'skills', 'trash', 'shots']) {
      fs.mkdirSync(path.join(this.root, d), { recursive: true });
    }

    this.settings = { ...DEFAULT_SETTINGS, ...readJson(path.join(this.root, 'settings.json'), {}) };
    if (!this.settings.syncDeviceId) { this.settings.syncDeviceId = newId('dev'); this.saveSettings(); }
    this.accounts = readJson<Account[]>(path.join(this.root, 'accounts.json'), []);
    // Providers saved before `wire` and `vision` existed get safe defaults.
    this.providers = readJson<Provider[]>(path.join(this.root, 'providers.json'), []).map((p) => ({ ...p, wire: p.wire === 'anthropic' ? 'anthropic' : 'openai', vision: p.vision !== false }));
    this.focuses = readJson<FocusView[]>(path.join(this.root, 'focuses.json'), []);
    this.stats = readJson<StatsDay[]>(path.join(this.root, 'stats.json'), []);
    this.customStyles = readJson<StudioStyle[]>(this.stylesFile(), []).filter((s) => s && s.id && s.name);
    for (const f of safeList(this.shotsDir())) {
      if (!f.endsWith('.json')) continue;
      const shot = readJson<StudioShot | null>(path.join(this.shotsDir(), f), null);
      // Shots made before cloud renders exist have no render fields.
      if (shot) {
        this.shots.push({
          ...shot,
          renderWhere: shot.renderWhere || 'cloud',
          renderStatus: shot.renderStatus || 'idle',
          renderMessage: shot.renderMessage || '',
          mp4: shot.mp4 ?? null,
        });
      }
    }

    const projectsDir = path.join(this.root, 'projects');
    for (const name of safeList(projectsDir)) {
      const project = readJson<Project | null>(path.join(projectsDir, name, 'project.json'), null);
      if (!project) continue;
      this.projects.push(project);
      for (const f of safeList(this.chatsDir(project.id))) {
        if (!f.endsWith('.json')) continue;
        const chat = readJson<Chat | null>(path.join(this.chatsDir(project.id), f), null);
        if (!chat) continue;
        chat.status = 'idle';
        // Older vaults had no engine field: a provider chat ran a custom model.
        if (!chat.engine) chat.engine = chat.providerId ? 'openai' : 'claude';
        for (const m of chat.messages) if (m.status === 'running') m.status = 'stopped';
        this.chats.push(chat);
      }
      for (const f of safeList(this.canvasesDir(project.id))) {
        if (!f.endsWith('.json')) continue;
        const canvas = readJson<Canvas | null>(path.join(this.canvasesDir(project.id), f), null);
        if (canvas) this.canvases.push(canvas);
      }
    }

    for (const f of safeList(path.join(this.root, 'notes'))) {
      if (!f.endsWith('.md')) continue;
      const id = f.slice(0, -3);
      const meta = readJson<{ title?: string; updatedAt?: number }>(this.noteMetaFile(id), {});
      this.notes.push({
        id,
        title: meta.title || f.replace(/\.md$/, ''),
        body: fs.readFileSync(path.join(this.root, 'notes', f), 'utf8'),
        updatedAt: meta.updatedAt || 0,
      });
    }

    for (const f of safeList(path.join(this.root, 'cards'))) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      const meta = readJson<Partial<CardFile>>(this.cardMetaFile(id), {});
      this.cards.push({
        id,
        title: meta.title || 'Card',
        createdAt: meta.createdAt || 0,
        updatedAt: meta.updatedAt || 0,
        data: meta.data || {},
      });
    }

    for (const a of this.accounts) if (!a.engine) a.engine = 'claude';

    if (this.projects.length === 0) this.seed();
    this.seedStudio();
    this.sweepTrash();
  }

  private seed(): void {
    const project = this.createProject('Flock demo', path.join(this.root, '..', 'workspaces', 'demo'));
    const canvas = this.canvases.find((c) => c.projectId === project.id)!;
    const chat = this.createChat(project.id, 'First agent');
    const chat2 = this.createChat(project.id, 'Second agent');
    const note = this.createNote('Launch day', '# Launch day\n\n- [ ] Connect a Claude account\n- [ ] Start two agents\n');
    const card = this.createCard(
      'Dev server',
      '<h2>Dev server</h2><p class="muted">A live card. Click start to run a command in the project folder.</p>',
    );
    canvas.cards.push(
      { id: uid('c'), kind: 'chat', x: 40, y: 40, w: 420, h: 520, z: 1, targetId: chat.id },
      { id: uid('c'), kind: 'chat', x: 490, y: 40, w: 420, h: 520, z: 1, targetId: chat2.id },
      { id: uid('c'), kind: 'note', x: 40, y: 590, w: 360, h: 240, z: 1, targetId: note.id },
      { id: uid('c'), kind: 'card', x: 430, y: 590, w: 360, h: 240, z: 1, targetId: card.id },
    );
    this.saveCanvas(canvas);
    this.saveProject(project);
    this.saveSettings();
    this.seedStudio();
  }

  /** Skills and one example shot, so the studio is useful on the first open. */
  private seedStudio(): void {
    const skills: [string, string][] = [
      ['animation-direction', '# Animation direction\n\n- One idea per shot. Say the idea in the first 0.5 s.\n- Motion has a reason: show cause, then effect.\n- 2 to 4 moving parts. More looks busy, not better.\n- Ease out on entry, ease in on exit. Never linear on both ends.\n- Keep the first and last frame calm, so the loop does not jump.\n- Text stays on screen at least 1.5 s.\n'],
      ['motion-rules', '# Motion rules\n\n- Timing: 120 ms snap, 300 ms move, 600 ms slow reveal.\n- Stagger repeated elements by 60 to 90 ms.\n- Scale between 0.92 and 1.08. Bigger changes belong in the story, not in the easing.\n- Use transform and opacity only. They stay smooth.\n- Hold the last frame before the loop restarts.\n'],
      ['sculta-3d', SCULTA_SKILL],
      ['video-export', '# Video export\n\n- Stage is 1920x1080. Keep the important content inside 90% of the frame.\n- Shots loop, so a recording of 6 to 12 seconds is enough.\n- No external assets: the file has to record and play from the shot alone.\n- Prefer CSS and canvas. Avoid heavy filters; they drop frames while recording.\n- Cloud render seeks the page frame by frame. A canvas shot can define window.__flockSeek(ms) to draw the frame for a time.\n- Do not start a video or an audio file. There is no sound in a cloud render.\n'],
    ];
    for (const [name, body] of skills) {
      const file = path.join(this.skillsDir(), `${name}.md`);
      if (!fs.existsSync(file)) writeText(file, body);
    }
    // One skill per studio style, so the agent reads the rules for that look.
    for (const { name, body } of Object.values(STYLE_SKILLS)) {
      const file = path.join(this.skillsDir(), `${name}.md`);
      if (!fs.existsSync(file)) writeText(file, body);
    }
    if (this.shots.length === 0) {
      this.createShot('Flock intro', BUILTIN_STYLES[0].id, `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0b0b0c;overflow:hidden}
  .stage{position:absolute;inset:0;display:grid;place-items:center;font-family:ui-sans-serif,system-ui,sans-serif;color:#fff}
  h1{font-size:8vmin;letter-spacing:-.02em;margin:0;opacity:0;animation:in 1s .2s forwards}
  p{font-size:2.4vmin;color:#8b8b8f;margin:.8em 0 0;opacity:0;animation:in 1s .8s forwards}
  .dot{width:1.4vmin;height:1.4vmin;border-radius:50%;background:#ff4d2e;display:inline-block;margin-right:.6em;transform:scale(0);animation:pop .5s 1.6s forwards}
  @keyframes in{to{opacity:1;transform:none}}
  @keyframes pop{to{transform:scale(1)}}
</style></head><body><div class="stage"><div><h1><span class="dot"></span>Flock</h1><p>many agents, one canvas</p></div></div></body></html>`);
    }
  }

  state(): AppState {
    return {
      projects: this.projects,
      canvases: this.canvases,
      chats: this.chats,
      notes: this.notes,
      cards: this.cards.map((c) => ({ ...c, body: undefined } as unknown as CardFile)),
      accounts: this.accounts.map(maskAccount),
      providers: this.providers.map((p) => ({ ...p, hasKey: providerHasKey(p.id) })),
      focuses: this.focuses,
      skills: this.skills(),
      // The GitHub token stays on the server; the browser only learns if one is saved.
      settings: { ...this.settings, githubToken: '', syncToken: '' } as unknown as Settings,
      hasGithubToken: Boolean(this.settings.githubToken),
      syncPaired: Boolean(this.settings.syncToken),
      syncEmail: this.settings.syncEmail || '',
      syncDeviceId: this.settings.syncDeviceId || '',
      syncDeviceName: this.settings.syncDeviceName || '',
      syncLastAt: this.settings.syncLastAt || 0,
      stats: this.stats,
      engines: detectEngines(),
      styles: [...BUILTIN_STYLES, ...this.customStyles],
      shots: this.shots.slice().sort((a, b) => b.updatedAt - a.updatedAt),
      runner: (process.env.FLOCK_RUNNER === 'demo' || (!engineFound('claude') && !engineFound('codex') && !engineFound('opencode') && !engineFound('deepseek')
        ? 'demo'
        : engineFound('claude') ? 'claude' : engineFound('codex') ? 'codex' : engineFound('opencode') ? 'opencode' : 'deepseek')) as AppState['runner'],
      version: '0.2.0',
    };
  }

  // --- animation studio -------------------------------------------------------
  createShot(title: string, styleId: string, html = ''): StudioShot {
    const shot: StudioShot = {
      id: uid('shot'),
      title: title || 'New shot',
      styleId: styleId || BUILTIN_STYLES[0].id,
      html,
      chatId: null,
      updatedAt: now(),
      renderWhere: 'cloud',
      renderStatus: 'idle',
      renderMessage: '',
      mp4: null,
    };
    this.shots.push(shot);
    this.saveShot(shot);
    return shot;
  }

  saveShot(shot: StudioShot): void {
    shot.updatedAt = now();
    writeJson(this.shotFile(shot.id), shot);
  }

  shot(id: string): StudioShot | undefined { return this.shots.find((s) => s.id === id); }

  deleteShot(id: string): void {
    const shot = this.shot(id);
    if (!shot) return;
    try { fs.unlinkSync(this.shotFile(id)); } catch { /* ignore */ }
    this.shots = this.shots.filter((s) => s.id !== id);
    for (const chat of this.chats) if (chat.studioShotId === id) chat.studioShotId = null;
  }

  style(id: string): StudioStyle { return styleById(id, this.customStyles); }

  addStyle(input: { name: string; note: string; palette?: string[] }): StudioStyle {
    const style: StudioStyle = {
      id: `own-${uid('style').slice(-8)}`,
      name: input.name.trim() || 'My style',
      note: input.note.trim(),
      palette: (input.palette || []).filter(Boolean).slice(0, 6),
      custom: true,
    };
    this.customStyles.push(style);
    writeJson(this.stylesFile(), this.customStyles);
    return style;
  }

  removeStyle(id: string): void {
    this.customStyles = this.customStyles.filter((s) => s.id !== id);
    writeJson(this.stylesFile(), this.customStyles);
  }

  // --- projects --------------------------------------------------------------
  createProject(name: string, folder?: string): Project {
    const project: Project = {
      id: uid('proj'),
      name: name || 'Project',
      folder: folder || path.join(FLOCK_HOME, 'workspaces', uid('ws')),
      createdAt: now(),
      defaultCanvasId: null,
      originDeviceId: this.settings.syncDeviceId || '',
    };
    fs.mkdirSync(project.folder, { recursive: true });
    const canvas: Canvas = {
      id: uid('canv'),
      projectId: project.id,
      name: 'Main',
      cards: [],
      wallpaper: 'none',
      updatedAt: now(),
    };
    project.defaultCanvasId = canvas.id;
    this.projects.push(project);
    this.canvases.push(canvas);
    this.saveProject(project);
    this.saveCanvas(canvas);
    return project;
  }

  saveProject(p: Project): void { writeJson(this.projectFile(p.id), p); }

  project(id: string): Project | undefined { return this.projects.find((p) => p.id === id); }

  deleteProject(id: string): void {
    const p = this.project(id);
    if (!p) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(this.trashDir(), `${stamp}-project-${p.name}`);
    try {
      fs.renameSync(this.projectDir(id), dest);
    } catch { /* ignore */ }
    this.projects = this.projects.filter((x) => x.id !== id);
    this.chats = this.chats.filter((c) => c.projectId !== id);
    this.canvases = this.canvases.filter((c) => c.projectId !== id);
  }

  // --- canvases --------------------------------------------------------------
  createCanvas(projectId: string, name: string): Canvas {
    const canvas: Canvas = { id: uid('canv'), projectId, name: name || 'Canvas', cards: [], wallpaper: 'none', updatedAt: now() };
    this.canvases.push(canvas);
    this.saveCanvas(canvas);
    return canvas;
  }

  canvas(id: string): Canvas | undefined { return this.canvases.find((c) => c.id === id); }

  saveCanvas(c: Canvas): void {
    c.updatedAt = now();
    writeJson(this.canvasFile(c), c);
  }

  deleteCanvas(id: string): void {
    const c = this.canvas(id);
    if (!c) return;
    try { fs.unlinkSync(this.canvasFile(c)); } catch { /* ignore */ }
    this.canvases = this.canvases.filter((x) => x.id !== id);
  }

  // --- chats -----------------------------------------------------------------
  createChat(projectId: string, title: string, extra: Partial<Chat> = {}): Chat {
    const chat = emptyChat(projectId, title || 'New agent', extra);
    this.chats.push(chat);
    this.saveChat(chat);
    return chat;
  }

  chat(id: string): Chat | undefined { return this.chats.find((c) => c.id === id); }

  saveChat(chat: Chat): void {
    chat.updatedAt = now();
    writeJson(this.chatFile(chat), chat);
  }

  deleteChat(id: string): void {
    const c = this.chat(id);
    if (!c) return;
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(this.chatFile(c), path.join(this.trashDir(), `${stamp}-chat-${c.title}.json`));
    } catch { /* ignore */ }
    this.chats = this.chats.filter((x) => x.id !== id);
    for (const canvas of this.canvases) {
      const keep = canvas.cards.filter((k) => !(k.kind === 'chat' && k.targetId === id));
      if (keep.length !== canvas.cards.length) {
        canvas.cards = keep;
        this.saveCanvas(canvas);
      }
    }
  }

  addMessage(chat: Chat, message: ChatMessage): ChatMessage {
    chat.messages.push(message);
    this.saveChat(chat);
    return message;
  }

  // --- notes -----------------------------------------------------------------
  createNote(title: string, body = ''): Note {
    const note: Note = { id: uid('note'), title: title || 'Note', body, updatedAt: now() };
    this.notes.push(note);
    this.saveNote(note);
    return note;
  }

  saveNote(note: Note): void {
    note.updatedAt = now();
    writeText(this.noteFile(note.id), note.body);
    writeJson(this.noteMetaFile(note.id), { title: note.title, updatedAt: note.updatedAt });
  }

  deleteNote(id: string): void {
    const n = this.notes.find((x) => x.id === id);
    if (!n) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try { fs.renameSync(this.noteFile(id), path.join(this.trashDir(), `${stamp}-note-${n.title}.md`)); } catch { /* ignore */ }
    try { fs.unlinkSync(this.noteMetaFile(id)); } catch { /* ignore */ }
    this.notes = this.notes.filter((x) => x.id !== id);
  }

  // --- cards -----------------------------------------------------------------
  createCard(title: string, html: string): CardFile {
    const card: CardFile = { id: uid('card'), title: title || 'Card', createdAt: now(), updatedAt: now(), data: {} };
    writeText(this.cardFile(card.id), html || '<p>Empty card</p>');
    writeJson(this.cardMetaFile(card.id), card);
    this.cards.push(card);
    return card;
  }

  cardHtml(id: string): string {
    try { return fs.readFileSync(this.cardFile(id), 'utf8'); } catch { return '<p>Card file is missing.</p>'; }
  }

  saveCard(card: CardFile): void {
    card.updatedAt = now();
    writeJson(this.cardMetaFile(card.id), card);
  }

  setCardHtml(card: CardFile, html: string): void {
    writeText(this.cardFile(card.id), html);
    this.saveCard(card);
  }

  deleteCard(id: string): void {
    const c = this.cards.find((x) => x.id === id);
    if (!c) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try { fs.renameSync(this.cardFile(id), path.join(this.trashDir(), `${stamp}-card-${c.title}.html`)); } catch { /* ignore */ }
    try { fs.unlinkSync(this.cardMetaFile(id)); } catch { /* ignore */ }
    this.cards = this.cards.filter((x) => x.id !== id);
  }

  // --- skills ----------------------------------------------------------------
  skills(): string[] {
    return safeList(this.skillsDir()).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  }

  skillBody(name: string): string {
    try { return fs.readFileSync(path.join(this.skillsDir(), `${name}.md`), 'utf8'); } catch { return ''; }
  }

  writeSkill(name: string, body: string): void {
    writeText(path.join(this.skillsDir(), `${name.replace(/[^\w-]/g, '')}.md`), body);
  }

  // --- settings, accounts, focuses ------------------------------------------
  saveSettings(): void { writeJson(path.join(this.root, 'settings.json'), this.settings); }
  saveAccounts(): void { writeJson(path.join(this.root, 'accounts.json'), this.accounts); }
  saveProviders(): void { writeJson(path.join(this.root, 'providers.json'), this.providers); }
  saveFocuses(): void { writeJson(path.join(this.root, 'focuses.json'), this.focuses); }
  saveStats(): void { writeJson(path.join(this.root, 'stats.json'), this.stats); }

  bumpStats(usage: Usage, lines = 0): void {
    const day = new Date().toISOString().slice(0, 10);
    let row = this.stats.find((s) => s.day === day);
    if (!row) {
      row = { day, inputTokens: 0, outputTokens: 0, turns: 0, lines: 0 };
      this.stats.push(row);
      this.stats = this.stats.slice(-400);
    }
    row.inputTokens += usage.inputTokens || 0;
    row.outputTokens += usage.outputTokens || 0;
    row.turns += 1;
    row.lines += lines;
    this.saveStats();
  }

  // --- trash -----------------------------------------------------------------
  sweepTrash(): void {
    const cutoff = now() - 3 * 24 * 60 * 60 * 1000;
    for (const f of safeList(this.trashDir())) {
      const full = path.join(this.trashDir(), f);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }

  trash(): { name: string; at: number; kind: string }[] {
    return safeList(this.trashDir()).map((name) => {
      let at = 0;
      try { at = fs.statSync(path.join(this.trashDir(), name)).mtimeMs; } catch { /* ignore */ }
      const kind = name.includes('-project-') ? 'project' : name.includes('-note-') ? 'note' : name.includes('-card-') ? 'card' : 'chat';
      return { name, at, kind };
    });
  }

  restoreFromTrash(name: string): string | null {
    const src = path.join(this.trashDir(), name);
    if (!fs.existsSync(src)) return null;
    if (name.includes('-note-')) {
      const dest = path.join(this.root, 'notes', name.replace(/^.*-note-/, ''));
      fs.renameSync(src, dest);
      return 'notes';
    }
    if (name.includes('-card-')) {
      const dest = path.join(this.root, 'cards', name.replace(/^.*-card-/, ''));
      fs.renameSync(src, dest);
      return 'cards';
    }
    return null;
  }

  // --- search ----------------------------------------------------------------
  search(q: string): { kind: string; id: string; title: string; snippet: string; projectId?: string }[] {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    const out: { kind: string; id: string; title: string; snippet: string; projectId?: string }[] = [];
    for (const p of this.projects) {
      if (p.name.toLowerCase().includes(needle)) out.push({ kind: 'project', id: p.id, title: p.name, snippet: p.folder });
    }
    for (const c of this.canvases) {
      if (c.name.toLowerCase().includes(needle)) out.push({ kind: 'canvas', id: c.id, title: c.name, snippet: '', projectId: c.projectId });
    }
    for (const c of this.chats) {
      const hit = c.messages.find((m) => m.text.toLowerCase().includes(needle));
      if (hit || c.title.toLowerCase().includes(needle)) {
        const at = hit ? Math.max(0, hit.text.toLowerCase().indexOf(needle) - 40) : 0;
        out.push({ kind: 'chat', id: c.id, title: c.title, snippet: hit ? hit.text.slice(at, at + 120) : '', projectId: c.projectId });
      }
    }
    for (const n of this.notes) {
      if (n.title.toLowerCase().includes(needle) || n.body.toLowerCase().includes(needle)) {
        const at = Math.max(0, n.body.toLowerCase().indexOf(needle) - 40);
        out.push({ kind: 'note', id: n.id, title: n.title, snippet: n.body.slice(at, at + 120) });
      }
    }
    for (const c of this.cards) {
      if (c.title.toLowerCase().includes(needle)) out.push({ kind: 'card', id: c.id, title: c.title, snippet: '' });
    }
    return out.slice(0, 40);
  }
}

// --- provider keys (kept outside the vault, never sent to a browser) ---------
export function providerKeyPath(id: string): string {
  return path.join(FLOCK_HOME, 'providers', `${id}.key`);
}

export function providerHasKey(id: string): boolean {
  try {
    return fs.readFileSync(providerKeyPath(id), 'utf8').trim().length > 0;
  } catch {
    return false;
  }
}

export function providerKey(id: string): string | null {
  try {
    return fs.readFileSync(providerKeyPath(id), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function setProviderKey(id: string, key: string): void {
  const file = providerKeyPath(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.trim(), { encoding: 'utf8', mode: 0o600 });
}

export function maskAccount(a: Account): Account {
  return { ...a, hasToken: Boolean(a.hasToken) };
}

export function safeList(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
  } catch {
    return [];
  }
}

// Where the Claude Code CLI lives. A managed host cannot keep a global npm
// install, so the binary may sit in the project: FLOCK_CLAUDE_BIN, or a
// dependency in node_modules/.bin/claude.
export function claudeBin(): string {
  const explicit = process.env.FLOCK_CLAUDE_BIN;
  if (explicit) return explicit;
  const local = path.join(process.cwd(), 'node_modules', '.bin', 'claude');
  if (fs.existsSync(local)) return local;
  return 'claude';
}

export function hasClaudeCli(): boolean {
  const paths = (process.env.PATH || '').split(path.delimiter);
  for (const p of paths) {
    try {
      if (fs.existsSync(path.join(p, 'claude'))) return true;
    } catch { /* ignore */ }
  }
  try {
    if (fs.existsSync(claudeBin()) && path.isAbsolute(claudeBin())) return true;
  } catch { /* ignore */ }
  return false;
}
