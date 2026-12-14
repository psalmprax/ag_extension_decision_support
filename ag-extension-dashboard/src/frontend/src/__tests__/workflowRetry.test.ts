import { describe, expect, it } from 'vitest';
import { createWorkflowRetry, isWorkflowConflict } from '../pages/advisoryStudio/workflowRetry';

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

  it('identifies HTTP conflicts without assuming network errors are definitive', () => {
    expect(isWorkflowConflict({ response: { status: 409 } })).toBe(true);
    expect(isWorkflowConflict(new Error('network'))).toBe(false);
  });
});
