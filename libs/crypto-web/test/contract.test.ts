import { cryptoContract } from '@core/application/testing';
import { createWebCrypto } from '../src/index';

cryptoContract(() => createWebCrypto());
