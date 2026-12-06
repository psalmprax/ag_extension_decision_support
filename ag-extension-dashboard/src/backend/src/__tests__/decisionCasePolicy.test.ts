import { transitionDecisionCase } from '@/services/decisionCases/policy';

describe('decision case transitions', () => {
  it('moves through advice and action without pretending the case is resolved', () => {
    expect(transitionDecisionCase('open', 'advice').status).toBe('advised');
    expect(transitionDecisionCase('advised', 'action').status).toBe('acted');
    expect(transitionDecisionCase('acted', 'follow_up').closed).toBe(false);
  });

  it('requires an outcome grade and closes only on a recorded outcome', () => {
    expect(() => transitionDecisionCase('acted', 'outcome', {})).toThrow('outcomeGrade');
    expect(transitionDecisionCase('acted', 'outcome', { outcomeGrade: 4 })).toEqual({
      status: 'closed', outcomeGrade: 4, closed: true,
    });
  });

  it('requires a reason to abandon and rejects events after closure', () => {
    expect(() => transitionDecisionCase('open', 'abandoned', {})).toThrow('reason');
    expect(transitionDecisionCase('open', 'abandoned', { reason: 'Farmer moved' }).status).toBe('abandoned');
    expect(() => transitionDecisionCase('closed', 'note', {})).toThrow('already closed');
  });
});
