import { CRYPTO_COLLAB_CASES, cryptoContract } from '@core/application/testing';
import { createWebCrypto } from '../src/index';

// M3b Task 3 implements the collaboration members and removes this mark.
cryptoContract(() => createWebCrypto(), { expectedFailures: CRYPTO_COLLAB_CASES });
