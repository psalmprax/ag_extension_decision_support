import type { WriteAction } from './workflowRetry';

export interface RecoveryIdentity { action: WriteAction; requestKey: string }
export interface RecoveryJournal {
  read(): RecoveryIdentity | undefined;
  reserve(identity: RecoveryIdentity): void;
  replace(previousKey: string, identity: RecoveryIdentity): void;
  clear(key: string): void;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Store only an opaque request key and action, never an editor payload or auth token. */
export function workflowJournal(actorId: string, storage: () => Storage = () => sessionStorage): RecoveryJournal {
  const name = `ag-workflow-recovery-v1:${actorId}`;
  function read(): RecoveryIdentity | undefined {
    const raw = storage().getItem(name);
    if (raw === null) return undefined;
    const value = JSON.parse(raw) as RecoveryIdentity | null;
    if (!value || !['save', 'publish'].includes(value.action) || typeof value.requestKey !== 'string'
        || !uuid.test(value.requestKey)) throw new Error('Invalid workflow recovery identity');
    return { action: value.action, requestKey: value.requestKey };
  }
  return {
    read,
    reserve(identity) {
      const current = read();
      if (current && current.requestKey !== identity.requestKey) throw new Error('Previous workflow request unresolved');
      storage().setItem(name, JSON.stringify(identity));
    },
    replace(previousKey, identity) {
      if (read()?.requestKey !== previousKey) throw new Error('Workflow recovery identity changed');
      storage().setItem(name, JSON.stringify(identity));
    },
    clear(key) {
      const current = read();
      if (current && current.requestKey !== key) throw new Error('Workflow recovery identity changed');
      if (current) storage().removeItem(name);
    },
  };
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
