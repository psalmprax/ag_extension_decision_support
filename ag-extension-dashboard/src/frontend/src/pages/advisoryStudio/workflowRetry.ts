export type WriteAction = 'save' | 'publish';

interface PendingRequest {
  action: WriteAction;
  endpoint: string;
  payload: string;
  requestKey: string;
}

/** One unresolved request per editor. Never replace its key with a new one. */
export function createWorkflowRetry(newKey: () => string = () => globalThis.crypto.randomUUID()) {
  let pending: PendingRequest | undefined;
  return {
  get action(): WriteAction | undefined { return pending?.action; },
  get requestKey(): string | undefined { return pending?.requestKey; },

  prepare(action: WriteAction, endpoint: string, payload: Record<string, unknown>) {
    const serialized = JSON.stringify(payload);
    if (pending) {
      if (pending.action !== action || pending.endpoint !== endpoint || pending.payload !== serialized) {
        throw new Error('Resolve the previous workflow request before submitting a different mutation');
      }
    } else {
      pending = { action, endpoint, payload: serialized, requestKey: newKey() };
    }
    return { ...payload, requestKey: pending.requestKey };
  },

  confirm(): void { pending = undefined; },
  };
}

export function isWorkflowConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const response = (error as { response?: { status?: unknown } }).response;
  return response?.status === 409;
}
