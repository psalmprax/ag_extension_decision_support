export type WriteAction = 'save' | 'publish';

interface PendingRequest {
  action: WriteAction;
  endpoint: string;
  payload: string;
  requestKey: string;
}

/** One unresolved request per editor. Never replace its key with a new one. */
export class WorkflowRetry {
  private pending: PendingRequest | undefined;
  constructor(private readonly newKey: () => string = () => globalThis.crypto.randomUUID()) {}

  get action(): WriteAction | undefined { return this.pending?.action; }

  prepare(action: WriteAction, endpoint: string, payload: Record<string, unknown>) {
    const serialized = JSON.stringify(payload);
    if (this.pending) {
      if (this.pending.action !== action || this.pending.endpoint !== endpoint || this.pending.payload !== serialized) {
        throw new Error('Resolve the previous workflow request before submitting a different mutation');
      }
    } else {
      this.pending = { action, endpoint, payload: serialized, requestKey: this.newKey() };
    }
    return { ...payload, requestKey: this.pending.requestKey };
  }

  confirm(): void { this.pending = undefined; }
}

export function isWorkflowConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const response = (error as { response?: { status?: unknown } }).response;
  return response?.status === 409;
}
