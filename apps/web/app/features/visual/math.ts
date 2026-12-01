import type { MathLoader, MathRenderer } from '@lib/editor';
import { useSyncExternalStore } from 'react';
import type { MathLoader as ChatMathLoader } from '../chat/ChatText';

export type MathStatus = 'idle' | 'loading' | 'ready' | 'failed';

export class MathLoading {
  private status: MathStatus = 'idle';
  private readonly listeners = new Set<() => void>();
  private notifyQueued = false;
  private current: MathLoader;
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
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const l of [...this.listeners]) l();
    });
  }
}

export const appMath = new MathLoading(() => import('../../composition/math-engine').then((m) => m.startMath()));

export function useMathLoader(math: MathLoading): MathLoader {
  return useSyncExternalStore(math.subscribe, math.getLoader, math.getLoader);
}

export function useChatMathLoader(math: MathLoading): ChatMathLoader {
  return useSyncExternalStore(math.subscribe, math.getChatLoader, math.getChatLoader);
}

export function useMathStatus(math: MathLoading): MathStatus {
  return useSyncExternalStore(math.subscribe, math.getStatus, math.getStatus);
}
