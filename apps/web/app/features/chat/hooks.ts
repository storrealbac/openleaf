import type { ChatMessage, CollabState, ProjectChat } from '@core/application';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

/** The chat's messages; the same array while nothing changed (ProjectChat.messages). */
export function useChatMessages(chat: ProjectChat): readonly ChatMessage[] {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.messages());
}

/** This device's count of unread messages. */
export function useChatUnread(chat: ProjectChat): number {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.unread(), () => 0);
}

/** The author id this session writes: its own messages are the ones with it. Read again at every render too, since the account changes without the chat. */
export function useChatAuthorId(chat: ProjectChat): string | null {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.authorId(), () => null);
}

/** Whether this session may write: an editor, and a chat this version can read. */
export function useCanPost(chat: ProjectChat): boolean {
  const subscribe = useCallback((onChange: () => void) => chat.onChange(onChange), [chat]);
  return useSyncExternalStore(subscribe, () => chat.canPost(), () => false);
}

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

/** The Page Visibility API: whether the page is shown. */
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

/** The browser's own idea of the network (navigator.onLine). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * Marks the chat read while `active` (the pane is open and shown) and the page
 * is visible: at once, and again on every change (a message arriving while the
 * user looks at it). Not while the page is hidden, and not while the pane is
 * closed, so the count and the title go on counting then.
 */
export function useMarkRead(chat: ProjectChat, active: boolean): void {
  const visible = usePageVisible();
  useEffect(() => {
    if (!active || !visible) return;
    chat.markRead();
    // markRead itself notifies once; the next call finds the mark already there and does nothing.
    return chat.onChange(() => chat.markRead());
  }, [chat, active, visible]);
}

/** When the page is shown again: what another open tab of this browser read meanwhile is read here too. */
export function useRereadMark(chat: ProjectChat): void {
  const visible = usePageVisible();
  useEffect(() => {
    if (visible) chat.rereadMark();
  }, [chat, visible]);
}

/** How the chat reaches the others, as the pane says it. */
export type ChatConnection = 'alone' | 'live' | 'waiting';

/**
 * - alone: the project is not shared (or live collaboration is not set up): the
 *   chat works on this device and is saved with the project.
 * - live: in the room.
 * - waiting: shared, but not in the room now (offline, connecting, no relay):
 *   messages written meanwhile are kept and sent when the room is back.
 */
export function chatConnection(state: CollabState, online: boolean): ChatConnection {
  if (state.status === 'off') return 'alone';
  if (!online) return 'waiting';
  return state.status === 'live' ? 'live' : 'waiting';
}
