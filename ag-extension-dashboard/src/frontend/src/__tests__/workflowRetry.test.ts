import { describe, expect, it } from 'vitest';
import { createWorkflowRetry, isWorkflowConflict } from '../pages/advisoryStudio/workflowRetry';
import { workflowJournal } from '../pages/advisoryStudio/workflowJournalStorage';
import { sharedWorkflowJournal } from '../pages/advisoryStudio/sharedWorkflowJournal';
import { withWorkflowLock } from '../pages/advisoryStudio/workflowRecoveryJournal';

describe('workflow request retry identity', () => {
  it('reuses only the same action, endpoint and payload until confirmed', () => {
    let n = 0;
    const retry = createWorkflowRetry(() => String(++n));
    const first = retry.prepare('save', '/workflows', { title: 'A' });
    expect(retry.prepare('save', '/workflows', { title: 'A' })).toEqual(first);
    expect(() => retry.prepare('publish', '/workflows', { title: 'A' })).toThrow();
    expect(() => retry.prepare('save', '/workflows/other', { title: 'A' })).toThrow();
    expect(() => retry.prepare('save', '/workflows', { title: 'B' })).toThrow();
    retry.confirm();
    expect(retry.prepare('save', '/workflows', { title: 'B' }).requestKey).toBe('2');
  });

  it('blocks replay after reload and retains the key through manual review', () => {
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const journal = workflowJournal('retry-test');
    sessionStorage.removeItem('ag-workflow-recovery-v1:retry-test');
    const original = createWorkflowRetry(() => key, journal);
    original.prepare('save', '/workflows', { title: 'Private title' });
    const reopened = createWorkflowRetry(() => 'different', journal);
    expect(reopened.restored).toBe(true);
    expect(reopened.requestKey).toBe(key);
    expect(() => reopened.prepare('save', '/workflows', { title: 'Private title' })).toThrow();
    reopened.review();
    expect(journal.read()).toEqual({ action: 'save', requestKey: key });
    expect(() => reopened.prepare('save', '/workflows', {})).toThrow();
    reopened.confirm();
    expect(journal.read()).toBeUndefined();
  });

  it('fails closed before sending when storage is unavailable', () => {
    const journal = workflowJournal('blocked', () => { throw new Error('Storage disabled'); });
    const retry = createWorkflowRetry(undefined, journal);
    expect(retry.storageUnavailable).toBe(true);
    expect(() => retry.prepare('save', '/workflows', {})).toThrow();
    expect(retry.requestKey).toBeUndefined();
  });

  it('atomically advances the create receipt to a new publication key', () => {
    const keys = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
    const journal = workflowJournal('advance-test');
    sessionStorage.removeItem('ag-workflow-recovery-v1:advance-test');
    const retry = createWorkflowRetry(() => keys.shift()!, journal);
    const first = retry.prepare('publish', '/workflows', { title: 'Private draft' });
    const next = retry.advancePublication('/workflows/id/publish', { expectedVersion: 1 });
    expect(next.requestKey).not.toBe(first.requestKey);
    expect(journal.read()).toEqual({ action: 'publish', requestKey: next.requestKey });
    expect(createWorkflowRetry(undefined, journal).requestKey).toBe(next.requestKey);
    retry.confirm();
    expect(journal.read()).toBeUndefined();
  });

  it('preserves the create identity and blocks replay when publication handoff fails', () => {
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const journal = workflowJournal('handoff-test');
    sessionStorage.removeItem('ag-workflow-recovery-v1:handoff-test');
    const retry = createWorkflowRetry(() => key, {
      ...journal, replace: () => { throw new Error('Storage write refused'); },
    });
    retry.prepare('publish', '/workflows', { title: 'Draft' });
    expect(() => retry.advancePublication('/workflows/id/publish', { expectedVersion: 1 })).toThrow();
    expect(retry.restored).toBe(true);
    expect(retry.requestKey).toBe(key);
    expect(journal.read()?.requestKey).toBe(key);
    expect(() => retry.prepare('publish', '/workflows', {})).toThrow();
  });

  it('preserves the acknowledged create identity when publication key generation fails', () => {
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const journal = workflowJournal('handoff-key-error');
    sessionStorage.removeItem('ag-workflow-recovery-v1:handoff-key-error');
    let generated = false;
    const retry = createWorkflowRetry(() => {
      if (generated) throw new Error('UUID unavailable');
      generated = true;
      return key;
    }, journal);
    retry.prepare('publish', '/workflows', { title: 'Draft' });
    expect(() => retry.advancePublication('/workflows/id/publish', { expectedVersion: 1 })).toThrow();
    expect(retry.restored).toBe(true);
    expect(retry.requestKey).toBe(key);
    expect(journal.read()?.requestKey).toBe(key);
    expect(() => retry.prepare('publish', '/workflows', {})).toThrow();
    retry.confirm();
  });

  it('does not reuse the create identity for a publication', () => {
    const retry = createWorkflowRetry(() => 'same-key');
    retry.prepare('publish', '/workflows', { title: 'Draft' });
    expect(() => retry.advancePublication('/workflows/id/publish', { expectedVersion: 1 })).toThrow();
    expect(retry.restored).toBe(true);
    expect(retry.requestKey).toBe('same-key');
  });

  it('does not clear a different unresolved journal identity', () => {
    const journal = workflowJournal('clear-test');
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    sessionStorage.removeItem('ag-workflow-recovery-v1:clear-test');
    journal.reserve({ action: 'save', requestKey: key });
    expect(() => journal.clear('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).toThrow();
    expect(journal.read()?.requestKey).toBe(key);
    journal.clear(key);
  });

  it('transfers an old tab marker before advancing a shared journal', () => {
    const actor = 'shared-transfer', name = 'ag-workflow-recovery-v1:' + actor;
    localStorage.removeItem(name); sessionStorage.removeItem(name);
    const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    workflowJournal(actor).reserve({ action: 'publish', requestKey: first });
    const journal = sharedWorkflowJournal(actor);
    expect(journal.read()?.requestKey).toBe(first);
    journal.replace(first, { action: 'publish', requestKey: second });
    expect(sessionStorage.getItem(name)).toBeNull();
    expect(sharedWorkflowJournal(actor).read()?.requestKey).toBe(second);
    journal.clear(second);
  });

  it('rejects conflicting old and shared markers without deleting either', () => {
    const actor = 'shared-conflict', name = 'ag-workflow-recovery-v1:' + actor;
    localStorage.removeItem(name); sessionStorage.removeItem(name);
    workflowJournal(actor).reserve({ action: 'save', requestKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    workflowJournal(actor, () => localStorage).reserve({ action: 'save', requestKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    expect(() => sharedWorkflowJournal(actor).read()).toThrow();
    expect(localStorage.getItem(name)).not.toBeNull();
    expect(sessionStorage.getItem(name)).not.toBeNull();
    localStorage.removeItem(name); sessionStorage.removeItem(name);
  });

  it('adopts an unresolved key created after another editor mounted instead of writing', () => {
    const actor = 'shared-adopt', name = 'ag-workflow-recovery-v1:' + actor;
    localStorage.removeItem(name); sessionStorage.removeItem(name);
    const journal = sharedWorkflowJournal(actor);
    const first = createWorkflowRetry(() => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', journal);
    const second = createWorkflowRetry(() => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', journal);
    const original = first.prepare('save', '/workflows', { title: 'Private' });
    expect(() => second.prepare('save', '/workflows', { title: 'Other' })).toThrow();
    expect(second.restored).toBe(true);
    expect(second.requestKey).toBe(original.requestKey);
    first.confirm();
    expect(() => second.prepare('save', '/workflows', {})).toThrow();
  });

  it('does not repeat a live pending mutation after another editor cleared its marker', () => {
    const actor = 'shared-cleared', name = 'ag-workflow-recovery-v1:' + actor;
    localStorage.removeItem(name); sessionStorage.removeItem(name);
    const journal = sharedWorkflowJournal(actor);
    const first = createWorkflowRetry(() => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', journal);
    const original = first.prepare('save', '/workflows', { title: 'Draft' });
    journal.clear(original.requestKey);
    expect(() => first.prepare('save', '/workflows', { title: 'Draft' })).toThrow();
    expect(first.restored).toBe(true);
  });

  it('does not queue or execute a mutation when the browser-wide lock is held', async () => {
    let calls = 0;
    const locks = { request: async (_name: string, options: LockOptions, callback: LockGrantedCallback) => {
      expect(options).toEqual({ mode: 'exclusive', ifAvailable: true });
      return callback(null);
    } } as unknown as LockManager;
    await expect(withWorkflowLock('actor', async () => { calls++; }, locks)).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it('identifies HTTP conflicts without assuming network errors are definitive', () => {
    expect(isWorkflowConflict({ response: { status: 409 } })).toBe(true);
    expect(isWorkflowConflict(new Error('network'))).toBe(false);
  });
});
