import { workflowJournal, type RecoveryJournal } from './workflowJournalStorage';
import { sharedWorkflowJournal } from './sharedWorkflowJournal';

/** No waiting queue: a competing tab must retry explicitly, not execute a stale click later. */
export async function withWorkflowLock<T>(actorId: string | undefined, operation: () => Promise<T>,
  locks: LockManager | undefined = typeof navigator === 'undefined' ? undefined : navigator.locks): Promise<T> {
  if (!actorId || !locks) return operation();
  return locks.request(`ag-workflow-write:${actorId}`, { mode: 'exclusive', ifAvailable: true }, lock => {
    if (!lock) throw new Error('Another tab is resolving a workflow request');
    return operation();
  });
}

export function browserWorkflowJournal(actorId: string): RecoveryJournal {
  return typeof navigator !== 'undefined' && navigator.locks
    ? sharedWorkflowJournal(actorId) : workflowJournal(actorId);
}

/** Explicit binding travels with Axios retries; the server checks it against authenticated identity. */
export function workflowActorArgs(actorId: string | undefined, role?: string, tenantId?: string | null): [] | [{ headers: Record<string, string> }] {
  if (!actorId) return [];
  return [{ headers: {
    'X-Workflow-Actor': actorId,
    ...(role ? { 'X-Workflow-Role': role === 'agent' ? 'extension_officer' : role } : {}),
    ...(tenantId !== undefined ? { 'X-Workflow-Tenant': tenantId ?? 'none' } : {}),
  } }];
}
