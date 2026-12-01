// Discarded chains with no rejection handler: each of the three must be reported.
declare const session: { syncNow(): Promise<void> };
declare function setDone(done: boolean): void;
declare function setBusy(busy: boolean): void;

void session.syncNow().then(() => setDone(true));
session.syncNow().finally(() => setBusy(false));
export const onClick = () => void session.syncNow().then(() => setDone(true));
