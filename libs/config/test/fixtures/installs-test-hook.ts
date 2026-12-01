declare const window: Window & Record<string, unknown>;
export function install(hooks: { grant(): void }, pageHooks: { driveSimulator?: unknown }): unknown {
  window.__driveTest = hooks;
  return [pageHooks.driveSimulator, window.location.href, globalThis.crypto];
}
