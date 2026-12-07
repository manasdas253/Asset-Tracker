import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One store per audited tRPC call. Batched calls in the same HTTP request each get their own,
 * and calls made from inside an audited call (createCaller) see the outer one.
 */
export type AuditStore = { written: boolean };
export const auditStorage = new AsyncLocalStorage<AuditStore>();

/** Called whenever a security audit row is written, so the middleware does not write a second one. */
export function markAuditWritten() {
  const store = auditStorage.getStore();
  if (store) store.written = true;
}
