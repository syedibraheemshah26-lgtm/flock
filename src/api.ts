import type { AppState, ServerEvent } from '../shared/types';

let token = '';
try {
  token = new URLSearchParams(location.search).get('token') || '';
} catch { /* ignore */ }

// Where the Flock backend lives. Empty means "this page's own host" (the normal
// desktop case). The phone app sets this to the cloud or to a desktop.
function apiBase(): string {
  try {
    const g = (window as unknown as { __FLOCK_API_BASE__?: string }).__FLOCK_API_BASE__;
    if (g) return String(g).replace(/\/+$/, '');
    const ls = localStorage.getItem('flock_api_base');
    if (ls) return ls.replace(/\/+$/, '');
  } catch { /* ignore */ }
  return '';
}

export function withToken(url: string): string {
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

// A device token from the cloud sign-in (stored on the phone). Sent as a
// header so the cloud knows which account this request belongs to.
function deviceToken(): string {
  try { return localStorage.getItem('flock_device_token') || ''; } catch { return ''; }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const base = apiBase();
  const headers: Record<string, string> = {};
  const dt = deviceToken();
  if (dt) headers['x-flock-device-token'] = dt;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(withToken(base + url), {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error((data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : text) || `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  get: <T>(url: string) => req<T>('GET', url),
  post: <T>(url: string, body?: unknown) => req<T>('POST', url, body),
  patch: <T>(url: string, body?: unknown) => req<T>('PATCH', url, body),
  del: <T>(url: string) => req<T>('DELETE', url),
  state: () => req<AppState>('GET', '/api/state'),
  socketUrl(): string {
    const base = apiBase();
    let host = location.host;
    let proto = location.protocol === 'https:' ? 'wss' : 'ws';
    if (base) {
      try { const u = new URL(base); host = u.host; proto = u.protocol === 'https:' ? 'wss' : 'ws'; } catch { /* ignore */ }
    }
    return withToken(`${proto}://${host}/ws`);
  },
};

export type Handler = (event: ServerEvent) => void;

export function openSocket(onEvent: Handler, onStatus?: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(api.socketUrl());
    ws.onopen = () => { retry = 0; onStatus?.(true); };
    ws.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data as string) as ServerEvent);
      } catch { /* ignore */ }
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (closed) return;
      retry += 1;
      setTimeout(connect, Math.min(8000, 400 * retry));
    };
    ws.onerror = () => ws?.close();
  };

  connect();
  return () => {
    closed = true;
    ws?.close();
  };
}

export const termBus = {
  handlers: new Set<(runId: string, chunk: string, done: boolean, code?: number) => void>(),
  emit(runId: string, chunk: string, done: boolean, code?: number) {
    for (const h of this.handlers) h(runId, chunk, done, code);
  },
};

export function timeAgo(ts: number): string {
  const d = Math.max(0, Date.now() - ts);
  const m = Math.floor(d / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function money(n: number): string {
  return n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`;
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
