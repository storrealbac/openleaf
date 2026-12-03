import type { CompileOptions } from '../index';
import { SessionReferences } from '../features/references/api';
import type { ProjectReferences } from '../features/references/api';
import type { CompilerPort } from '../features/compile/compiler-port';

export const fixture = [SessionReferences];
export type Fixture = [CompileOptions, ProjectReferences, CompilerPort];
