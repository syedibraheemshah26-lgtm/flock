import { createContext, useContext } from 'react';
import type { AppState, Chat } from '../shared/types';

export type ViewKind = 'home' | 'canvas' | 'chat' | 'note' | 'card' | 'web' | 'terminal' | 'focus' | 'solo' | 'studio';

export interface View {
  kind: ViewKind;
  id: string;
  /** extra data for focus views and web tabs */
  meta?: string;
}

export interface UiApi {
  state: AppState;
  refresh: () => void;
  openView: (view: View) => void;
  closeView: (key: string) => void;
  toast: (text: string, level?: 'info' | 'warn' | 'error') => void;
  setChat: (chat: Chat) => void;
  openPanel: (panel: PanelKind) => void;
}

export type PanelKind = 'accounts' | 'settings' | 'remote' | 'trash' | 'project' | 'canvas' | 'skills' | 'help' | 'providers' | 'engines';

export const UiCtx = createContext<UiApi | null>(null);

export function useUi(): UiApi {
  const value = useContext(UiCtx);
  if (!value) throw new Error('UiCtx is missing');
  return value;
}

export function viewKey(view: View): string {
  return `${view.kind}:${view.id}${view.meta ? `:${view.meta}` : ''}`;
}
