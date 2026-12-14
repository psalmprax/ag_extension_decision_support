import { describe, expect, it } from 'vitest';
import { createWorkflowRetry, isWorkflowConflict } from '../pages/advisoryStudio/workflowRetry';
import { workflowJournal } from '../pages/advisoryStudio/workflowRecoveryJournal';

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

  it('identifies HTTP conflicts without assuming network errors are definitive', () => {
    expect(isWorkflowConflict({ response: { status: 409 } })).toBe(true);
    expect(isWorkflowConflict(new Error('network'))).toBe(false);
  });
});
