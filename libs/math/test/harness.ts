import { commands } from 'vitest/browser';
import { expect } from 'vitest';
import type { MathRenderer } from '../src/index';

declare module 'vitest/browser' {
  interface BrowserCommands {
    startRequestLog: () => Promise<void>;
    takeRequestLog: () => Promise<string[]>;
  }
}

export const startRequestLog = (): Promise<void> => commands.startRequestLog();
export const takeRequestLog = (): Promise<string[]> => commands.takeRequestLog();

export function stage(): HTMLElement {
  let el = document.getElementById('math-stage');
  if (!el) {
    el = document.createElement('div');
    el.id = 'math-stage';
    document.body.append(el);
  }
  return el;
}

export function clearStage(): void {
  stage().replaceChildren();
}

export function shown(renderer: MathRenderer, tex: string, opts: { display?: boolean; macros?: string } = {}): HTMLElement {
  const el = renderer.render(tex, { display: opts.display ?? false, macros: opts.macros ?? '' });
  expect(el, tex).not.toBeNull();
  const node = el as HTMLElement;
  stage().append(node);
  return node;
}

export const rendered = (renderer: MathRenderer, tex: string, opts: { display?: boolean; macros?: string } = {}): HTMLElement | null =>
  renderer.render(tex, { display: opts.display ?? false, macros: opts.macros ?? '' });

export function visual(el: HTMLElement): HTMLElement | null {
  return el.querySelector('mjx-math');
}
