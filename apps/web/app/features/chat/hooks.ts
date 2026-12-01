import type { ChatMessage, CollabState, ProjectChat } from '@core/application';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

export function useChatMessages(chat: ProjectChat): readonly ChatMessage[] {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.messages());
}

export function useChatUnread(chat: ProjectChat): number {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.unread(), () => 0);
}

export function useChatAuthorId(chat: ProjectChat): string | null {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.authorId(), () => null);
}

export function useCanPost(chat: ProjectChat): boolean {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.canPost(), () => false);
}

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

export function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState !== 'hidden',
    () => true,
  );
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

export function useMarkRead(chat: ProjectChat, active: boolean): void {
  const visible = usePageVisible();
  useEffect(() => {
    if (!active || !visible) return;
    chat.markRead();
    return chat.onChange(() => chat.markRead());
  }, [chat, active, visible]);
}

export function useRereadMark(chat: ProjectChat): void {
  const visible = usePageVisible();
  useEffect(() => {
    if (visible) chat.rereadMark();
  }, [chat, visible]);
}

export type ChatConnection = 'alone' | 'live' | 'waiting';

export function chatConnection(state: CollabState, online: boolean): ChatConnection {
  if (state.status === 'off') return 'alone';
  if (!online) return 'waiting';
  return state.status === 'live' ? 'live' : 'waiting';
}
