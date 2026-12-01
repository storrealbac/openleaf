import type { CompileOptions } from '../../index';
import type { OrganizationPort } from '../../ports';
import { FakeAuth } from '../../testing/fakes';
import { compilerContract } from '../../testing';
import { createProjectSession } from '../../use-cases/project-session';
import type { App } from '@core/application';

export const fixture = [FakeAuth, compilerContract, createProjectSession];
export type Fixture = [CompileOptions, OrganizationPort, App];
