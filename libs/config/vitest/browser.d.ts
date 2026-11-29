import type { ViteUserConfig } from 'vitest/config';

export declare function browserTest(options?: {
  include?: string[];
  browsers?: ('chromium' | 'firefox')[];
  headless?: boolean;
}): ViteUserConfig;
