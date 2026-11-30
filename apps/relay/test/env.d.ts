// Types `exports` from "cloudflare:workers" with this Worker's own exports in tests.
import type * as Main from '../src/index';

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof Main;
    }
  }
}
