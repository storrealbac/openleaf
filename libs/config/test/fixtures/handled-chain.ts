// Discarded chains that handle their rejection, and chains someone keeps: none may be reported.
declare const session: { syncNow(): Promise<void> };
declare function setDone(done: boolean): void;
declare function setBusy(busy: boolean): void;
declare function report(error: unknown): void;

void session.syncNow().then(() => setDone(true), (e: unknown) => report(e));
void session.syncNow().catch(report).finally(() => setBusy(false));
session.syncNow().then(() => setDone(true)).catch(report);
export const running = session.syncNow().finally(() => setBusy(false));
export function kept() {
  return session.syncNow().then(() => setDone(true));
}
void session.syncNow();
