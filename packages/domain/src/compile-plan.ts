import type { CompilePlan, EngineKind, RunObservation, Tool } from './types';

export function startPlan(engine: EngineKind, mainFile: string, previous?: CompilePlan): CompilePlan {
  void engine;
  void mainFile;
  void previous;
  throw new Error('not implemented');
}

export function nextStep(plan: CompilePlan, last: RunObservation | null): { step: Tool | null; plan: CompilePlan } {
  void plan;
  void last;
  throw new Error('not implemented');
}
