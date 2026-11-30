import type { MathLoader, MathRenderer } from '@lib/editor';
import { useSyncExternalStore } from 'react';
import type { MathLoader as ChatMathLoader } from '../chat/ChatText';

/*
 * Formulas in the visual mode (M4h) and in the chat: the `math` loader the editors and the
 * chat pane are given, and what the app says while it loads or after it failed.
 *
 * - Lazy: MathJax is imported (composition/math-engine.ts, a chunk of its own, which then fetches
 *   @lib/math's engine and fonts) only when an editor first asks, which it does only in visual
 *   mode, in a shown editor whose text has a formula; or when the chat first draws one. Nothing
 *   here imports @lib/math statically.
 * - Stable: the editor calls a loader once per identity, so `loader` keeps its identity for the
 *   life of the page, and changes only on `retry()` after a failure (a new identity is what makes
 *   every editor ask again).
 * - Said quietly: the status (idle, loading, ready, failed) is a small store; MathNote.tsx draws
 *   a note from it. A failure leaves every formula as its source.
 */

export type MathStatus = 'idle' | 'loading' | 'ready' | 'failed';

export class MathLoading {
  private status: MathStatus = 'idle';
  private readonly listeners = new Set<() => void>();
  private notifyQueued = false;
  /** What the editors get (`LatexEditorProps.math`). */
  private current: MathLoader;
  /** What the chat pane gets: the same renderer, under the chat's own interface. */
  private currentChat: ChatMathLoader;

  constructor(private readonly load: () => Promise<MathRenderer>) {
    this.current = this.makeLoader();
    this.currentChat = this.chatOver(this.current);
  }

  getStatus = (): MathStatus => this.status;
  getLoader = (): MathLoader => this.current;
  getChatLoader = (): ChatMathLoader => this.currentChat;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** After a failure: new loaders (new identities), so every editor and the chat ask again. */
  retry(): void {
    if (this.status !== 'failed') return;
    this.current = this.makeLoader();
    this.currentChat = this.chatOver(this.current);
    this.set('idle');
  }

  private makeLoader(): MathLoader {
    let shared: Promise<MathRenderer> | null = null;
    return () => {
      shared ??= this.run();
      return shared;
    };
  }

  private async run(): Promise<MathRenderer> {
    this.set('loading');
    try {
      const renderer = await this.load();
      this.set('ready');
      return renderer;
    } catch (error) {
      this.set('failed');
      throw error;
    }
  }

  /**
   * The chat's interface passes its definitions as a record (always empty there), the renderer
   * takes them as the preamble's text: a chat message has no preamble, so none.
   */
  private chatOver(loader: MathLoader): ChatMathLoader {
    let shared: ReturnType<ChatMathLoader> | null = null;
    return () => {
      shared ??= loader().then((renderer) => ({
        render: (tex: string, options: { display: boolean }) => renderer.render(tex, { display: options.display, macros: '' }),
      }));
      return shared;
    };
  }

  private set(status: MathStatus): void {
    if (this.status === status) return;
    this.status = status;
    // The editor asks for the loader during its own update: listeners hear of it afterwards,
    // so no React state changes inside CodeMirror's update.
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const l of [...this.listeners]) l();
    });
  }
}

/** The page's one typesetter: MathJax from our own build, imported on first need. */
export const appMath = new MathLoading(() => import('../../composition/math-engine').then((m) => m.startMath()));

/** The loader in effect, drawn again when it changes (a retry). */
export function useMathLoader(math: MathLoading): MathLoader {
  return useSyncExternalStore(math.subscribe, math.getLoader, math.getLoader);
}

/** The chat's loader in effect. */
export function useChatMathLoader(math: MathLoading): ChatMathLoader {
  return useSyncExternalStore(math.subscribe, math.getChatLoader, math.getChatLoader);
}

export function useMathStatus(math: MathLoading): MathStatus {
  return useSyncExternalStore(math.subscribe, math.getStatus, math.getStatus);
}
