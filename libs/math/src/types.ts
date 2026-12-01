export const MATH_PENDING_ATTRIBUTE = 'data-math-pending';
export const MATH_FAILED_ATTRIBUTE = 'data-math-failed';
export const MATH_SETTLED_EVENT = 'math-settled';

export interface MathRenderOptions {
  display: boolean;
  macros: string;
}

export interface MathRenderer {
  render(tex: string, opts: MathRenderOptions): HTMLElement | null;
  version(): string;
}

export interface MathEngineModule {
  createRenderer(): Promise<MathRenderer>;
}
