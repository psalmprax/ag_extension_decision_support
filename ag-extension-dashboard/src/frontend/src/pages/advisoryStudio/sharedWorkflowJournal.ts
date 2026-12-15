import { workflowJournal, type RecoveryIdentity, type RecoveryJournal } from './workflowJournalStorage';

/** Shared durable metadata, accessed for mutations only while holding the account's Web Lock.
 * Preserve an older tab-local marker until safely transferred; never discard conflicting keys.
 */
export function sharedWorkflowJournal(actorId: string, shared: () => Storage = () => localStorage,
  legacy: () => Storage = () => sessionStorage): RecoveryJournal {
  const name = `ag-workflow-recovery-v1:${actorId}`;
  const common = workflowJournal(actorId, shared);
  const old = workflowJournal(actorId, legacy);
  function read(): RecoveryIdentity | undefined {
    const current = common.read(), previous = old.read();
    if (current && previous && (current.requestKey !== previous.requestKey || current.action !== previous.action)) {
      throw new Error('Conflicting workflow recovery identities');
    }
    return current ?? previous;
  }
  function transfer(): void {
    const identity = read();
    if (identity && old.read()) {
      common.reserve(identity);
      legacy().removeItem(name);
    }
  }
  return {
    read,
    reserve(identity) { transfer(); common.reserve(identity); },
    replace(previousKey, identity) { transfer(); common.replace(previousKey, identity); },
    clear(key) {
      const current = read();
      if (current && current.requestKey !== key) throw new Error('Workflow recovery identity changed');
      transfer(); common.clear(key);
    },
  };
}

