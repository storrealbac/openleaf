import { FakeAuth } from '../testing/fakes';
import { FakeCompiler } from '../features/compile/testing/fake-compiler';

export const fixture = [new FakeAuth(), new FakeCompiler()];
