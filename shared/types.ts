// Shared types for server and client. Keep this file free of imports.

export type CardKind = 'chat' | 'note' | 'card' | 'web' | 'terminal' | 'browser';
export type PermissionMode = 'plan' | 'default' | 'acceptEdits' | 'bypass';
export type ChatStatus = 'idle' | 'running';
export type AccountState = 'ready' | 'cooling' | 'exhausted' | 'needs_login' | 'paused';
export type ProviderKind = 'openai';

/** A headless coding agent Flock can drive. */
export type CliEngineId = 'claude' | 'codex' | 'opencode' | 'deepseek';
/** Every way a chat can run. */
export type EngineId = CliEngineId | 'openai' | 'demo';

export interface EngineInfo {
  id: CliEngineId;
  /** The npm packages the Install button adds to the app folder. */
  packages?: string[];
  /** A short warning shown next to the Install button. */
  note?: string;
  label: string;
  command: string;
  found: boolean;
  version: string;
  /** Why the program does not start, when it is installed but broken. */
  issue?: string;
  /** What you get for free, in one line. */
  free: string;
  install: string;
  /** The exact command to sign in, with this account's config folder. */
  login: string;
  /** Plain words about this device, when the engine needs special steps. */
  advice?: string;
}

/** A look for the animation studio: built in or your own. */
export interface StudioStyle {
  id: string;
  name: string;
  note: string;
  palette: string[];
  custom: boolean;
}

/** One animated scene in the studio: a self-contained HTML document. */
export interface StudioShot {
  id: string;
  title: string;
  styleId: string;
  html: string;
  chatId: string | null;
  updatedAt: number;
  /** Where the next render happens. Cloud = GitHub Actions, local = this device. */
  renderWhere: 'cloud' | 'local';
  renderStatus: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  /** Plain words for the studio: what the render is doing, or why it failed. */
  renderMessage: string;
  /** Name of the finished MP4 inside the vault renders folder, or null. */
  mp4: string | null;
}

/** A model endpoint that talks the OpenAI chat completions API. */
export interface Provider {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  /** The shape of the endpoint. Anthropic-style URLs suit Claude Code. */
  wire: 'openai' | 'anthropic';
  /** Set false when the endpoint cannot read images. */
  vision: boolean;
  hasKey: boolean;
  createdAt: number;
}

export interface Step {
  id: string;
  kind: 'read' | 'edit' | 'write' | 'bash' | 'search' | 'think' | 'subagent' | 'todo' | 'result' | 'text';
  label: string;
  detail?: string;
  output?: string;
  ok?: boolean;
  at: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  costUsd?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  at: number;
  steps?: Step[];
  usage?: Usage;
  accountId?: string;
  accountLabel?: string;
  model?: string;
  switchedFromAccountId?: string;
  status?: 'running' | 'done' | 'error' | 'limit' | 'stopped';
  error?: string;
  turnGit?: string | null;
  postGit?: string | null;
  attachments?: string[];
}

export interface ScheduledMessage {
  id: string;
  at: number;
  text: string;
}

export interface Chat {
  id: string;
  projectId: string;
  title: string;
  agent: 'claude' | 'openai';
  /** Which agent runs this chat. */
  engine: EngineId;
  /** null runs a CLI engine; otherwise one of the custom OpenAI-compatible providers. */
  providerId: string | null;
  /** Set when the studio made this chat, so its reply becomes a shot. */
  studioShotId?: string | null;
  permission: PermissionMode;
  model: string;
  accountId: string | null;
  pinAccount: boolean;
  autoSwitch: boolean;
  ownCopy: boolean;
  worktreePath?: string | null;
  branch?: string | null;
  sessionId: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  queue: string[];
  scheduled: ScheduledMessage[];
  bell: boolean;
  skills: string[];
  flowTo: string | null;
  status: ChatStatus;
  isConductor: boolean;
  lastError?: string | null;
  maxSteps: number;
}

export interface CanvasCard {
  id: string;
  kind: CardKind;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  targetId?: string;
  url?: string;
  title?: string;
}

export interface Canvas {
  id: string;
  projectId: string;
  name: string;
  cards: CanvasCard[];
  wallpaper?: string;
  updatedAt: number;
}

export interface Project {
  id: string;
  name: string;
  folder: string;
  createdAt: number;
  defaultCanvasId: string | null;
  /** The device that created this project. Empty means this device. */
  originDeviceId?: string;
}

export interface Account {
  id: string;
  label: string;
  plan: string;
  engine: CliEngineId;
  priority: number;
  enabled: boolean;
  state: AccountState;
  resetAt: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  configDir: string;
  hasToken: boolean;
  /** A custom model that runs this account. No sign-in is needed for it. */
  providerId?: string | null;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
}

export interface CardFile {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  data: Record<string, string>;
}

export interface FocusView {
  id: string;
  name: string;
  projectId: string;
  canvasId: string;
  cardIds: string[];
  layout: 'stage' | 'strip' | 'wall';
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  uiTheme: string;
  skin: string;
  cardOpacity: number;
  wallpaper: string;
  canvasOnly: boolean;
  editor: string;
  reduceMotion: boolean;
  /** Cloud render: where the MP4 is built. The token never leaves the server. */
  githubRepo: string;
  githubBranch: string;
  githubToken: string;
  renderSeconds: number;
  renderFps: number;
  renderSize: string;
  /** Sync: the cloud address. The password is never stored. */
  syncUrl: string;
  /** Sync: the token this device got when it signed in. Empty means signed out. */
  syncToken: string;
  /** Sync: the email this device signed in with. */
  syncEmail: string;
  /** Sync: a stable id for this device, generated once. */
  syncDeviceId: string;
  syncDeviceName: string;
  syncSince: number;
  syncLastAt: number;
}

export interface StatsDay {
  day: string;
  outputTokens: number;
  inputTokens: number;
  turns: number;
  lines: number;
}

export interface AppState {
  projects: Project[];
  canvases: Canvas[];
  chats: Chat[];
  notes: Note[];
  cards: CardFile[];
  accounts: Account[];
  providers: Provider[];
  focuses: FocusView[];
  skills: string[];
  settings: Settings;
  stats: StatsDay[];
  engines: EngineInfo[];
  styles: StudioStyle[];
  shots: StudioShot[];
  /** True when a GitHub token sits in the vault, so cloud renders can run. */
  hasGithubToken: boolean;
  /** Sync is on when this device has signed in to the cloud. */
  syncPaired: boolean;
  syncEmail: string;
  syncDeviceId: string;
  syncDeviceName: string;
  syncLastAt: number;
  runner: 'claude' | 'demo' | 'codex' | 'opencode' | 'deepseek';
  version: string;
}

export type ServerEvent =
  | { type: 'state' }
  | { type: 'chat'; chat: Chat }
  | { type: 'stream'; chatId: string; message: ChatMessage }
  | { type: 'notice'; text: string; level?: 'info' | 'warn' | 'error' }
  | { type: 'term'; runId: string; chunk: string; done: boolean; code?: number };
