import type { RecoveryJournal, RecoveryIdentity } from './workflowRecoveryJournal';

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
