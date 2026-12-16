import type { RecoveryJournal, RecoveryIdentity } from './workflowJournalStorage';

export type WriteAction = 'save' | 'publish';

interface PendingRequest {
  action: WriteAction;
  endpoint: string;
  payload: string;
  requestKey: string;
}

/** One unresolved request per editor. Never replace its key with a new one. */
export function createWorkflowRetry(newKey: () => string = () => globalThis.crypto.randomUUID(), journal?: RecoveryJournal) {
  let pending: PendingRequest | undefined;
  let restored: RecoveryIdentity | undefined;
  let reviewKey: string | undefined;
  let storageUnavailable = false;
  try { restored = journal?.read(); } catch { storageUnavailable = true; }
  return {
  get action(): WriteAction | undefined { return pending?.action ?? restored?.action; },
  get requestKey(): string | undefined { return pending?.requestKey ?? restored?.requestKey; },
  get restored(): boolean { return restored !== undefined; },
  get storageUnavailable(): boolean { return storageUnavailable; },

  prepare(action: WriteAction, endpoint: string, payload: Record<string, unknown>) {
    if (restored || reviewKey || storageUnavailable) throw new Error('Review previous workflow request before writing');
    const serialized = JSON.stringify(payload);
    if (journal) {
      const current = journal.read();
      if (pending && current?.requestKey !== pending.requestKey) {
        restored = current ?? { action: pending.action, requestKey: pending.requestKey };
        pending = undefined;
        throw new Error('Workflow identity changed; review before writing');
      }
      if (!pending && current) {
        restored = current;
        throw new Error('Another editor has an unresolved workflow request');
      }
    }
    if (pending) {
      if (pending.action !== action || pending.endpoint !== endpoint || pending.payload !== serialized) {
        throw new Error('Resolve the previous workflow request before submitting a different mutation');
      }
    } else {
      const requestKey = newKey();
      journal?.reserve({ action, requestKey });
      pending = { action, endpoint, payload: serialized, requestKey };
    }
    return { ...payload, requestKey: pending.requestKey };
  },

  /** Atomically replace an acknowledged create identity with its publication identity. */
  advancePublication(endpoint: string, payload: Record<string, unknown>) {
    if (!pending || pending.action !== 'publish' || pending.endpoint !== '/workflows' || restored || reviewKey) {
      throw new Error('No acknowledged create to advance');
    }
    const previousKey = pending.requestKey;
    let requestKey: string;
    let serialized: string;
    try {
      requestKey = newKey();
      if (requestKey === previousKey) throw new Error('Publication identity must be distinct');
      serialized = JSON.stringify(payload);
      journal?.replace(previousKey, { action: 'publish', requestKey });
    } catch {
      // The create may already exist; do not allow another create or a blind publication.
      restored = { action: 'publish', requestKey: previousKey };
      pending = undefined;
      throw new Error('Review the created workflow before publishing');
    }
    pending = { action: 'publish', endpoint, payload: serialized, requestKey };
    return { ...payload, requestKey };
  },

  /** Keep the persisted key until a current saved protocol is explicitly opened. */
  review(): void {
    reviewKey = pending?.requestKey ?? restored?.requestKey ?? reviewKey;
    pending = undefined; restored = undefined;
  },
  confirm(): void {
    const key = pending?.requestKey ?? restored?.requestKey ?? reviewKey;
    if (key) journal?.clear(key);
    pending = undefined; restored = undefined; reviewKey = undefined;
  },
  };
}

export function isWorkflowConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const response = (error as { response?: { status?: unknown } }).response;
  return response?.status === 409;
}
