import { compilerContract } from '@core/application/testing';
import { createBusytexCompiler } from '../src/index';
import { ASSETS } from './support';

compilerContract(() => createBusytexCompiler({ assetsBaseUrl: ASSETS }));
