import type { CompileOptions } from '../index';
import { createCompileLoop } from '../features/compile/compile-loop';
import { createReferences } from '../features/references/references';
import type { ProjectReferences } from '../features/references/api';

export const fixture = [createCompileLoop, createReferences];
export type Fixture = [CompileOptions, ProjectReferences];
