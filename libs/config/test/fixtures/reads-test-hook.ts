// A module that reads the end-to-end switches itself, as the Drive composition did before d89929d.
declare const window: Window & Record<string, unknown>;
export const simulator = window.__driveSimulator;
export const relays = globalThis['__collabRelays' as keyof typeof globalThis];
export const { __zoteroSimulator } = window;
export const account = (self as unknown as Record<string, unknown>).__driveAccount;
