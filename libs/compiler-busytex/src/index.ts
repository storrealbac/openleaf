import type { CompilerPort } from '@core/application';

export interface BusytexCompilerOptions {
  /** URL of the folder holding manifest.json (see the plan's TeX asset layout). */
  assetsBaseUrl: string;
}

/** CompilerPort on the BusyTeX WebAssembly engine, in a worker. Task 3 implements it. */
export function createBusytexCompiler(opts: BusytexCompilerOptions): CompilerPort {
  void opts;
  throw new Error('not implemented');
}
