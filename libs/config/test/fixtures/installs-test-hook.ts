// Look-alikes that read no end-to-end switch: hooks put on window for the tests to call (as
// composition/drive.ts does), page-hook values passed in as an option, and ordinary globals.
declare const window: Window & Record<string, unknown>;
export function install(hooks: { grant(): void }, pageHooks: { driveSimulator?: unknown }): unknown {
  window.__driveTest = hooks;
  return [pageHooks.driveSimulator, window.location.href, globalThis.crypto];
}
