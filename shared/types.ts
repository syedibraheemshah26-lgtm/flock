// Shared types for server and client. Keep this file free of imports.

export type CardKind = 'chat' | 'note' | 'card' | 'web' | 'terminal' | 'browser';
export type PermissionMode = 'plan' | 'default' | 'acceptEdits' | 'bypass';
export type ChatStatus = 'idle' | 'running';
export type AccountState = 'ready' | 'cooling' | 'exhausted' | 'needs_login' | 'paused';
export type ProviderKind = 'openai';

/** A model endpoint that talks the OpenAI chat completions API. */
export interface Provider {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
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
  /** null runs Claude Code; otherwise one of the custom OpenAI-compatible providers. */
  providerId: string | null;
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
}

export interface Account {
  id: string;
  label: string;
  plan: string;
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
  runner: 'claude' | 'demo';
  version: string;
}

export type ServerEvent =
  | { type: 'state' }
  | { type: 'chat'; chat: Chat }
  | { type: 'stream'; chatId: string; message: ChatMessage }
  | { type: 'notice'; text: string; level?: 'info' | 'warn' | 'error' }
  | { type: 'term'; runId: string; chunk: string; done: boolean; code?: number };
