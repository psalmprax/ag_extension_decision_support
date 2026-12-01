import { afterEach, describe, expect, it } from 'vitest';
import { useAppStore } from '@/store/useAppStore';
import { openSmsComposer, smsDraft, SMS_DRAFT_MAX } from '../smsComposer';

afterEach(() => useAppStore.setState({ pendingSMS: null }));

describe('an SMS started from an answer or a check', () => {
  it('is plain text on one line, shortened to about two messages', () => {
    expect(smsDraft('## Advice\n**Remove** the leaves.\n\nBury them.')).toEqual({ body: 'Advice Remove the leaves. Bury them.', shortened: false });
    const long = smsDraft('word '.repeat(100));
    expect(long.shortened).toBe(true);
    expect(long.body).toHaveLength(SMS_DRAFT_MAX);
    expect(long.body.endsWith('…')).toBe(true);
  });

  it('opens the SMS page with it, and sends nothing', () => {
    openSmsComposer('Keep the canopy dry.');
    expect(useAppStore.getState().pendingSMS).toEqual({ phone: '', message: 'Keep the canopy dry.' });
    expect(useAppStore.getState().activeTab).toBe('sms');
  });
});
