import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useChatShare } from '@/store/chatShare';
import { useAppStore } from '@/store/useAppStore';
import { CheckShareActions } from '../pages/diagnostics/CheckShareActions';
import { checkShareTexts } from '../pages/diagnostics/checkShareTexts';
import type { DiseaseDiagnosis } from '../api/diseaseService';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const REPORT_ID = '11111111-1111-4111-8111-111111111111';
const likeliest = { disease: 'Maize streak virus', confidence: 0.7 } as DiseaseDiagnosis;
const asRole = (role: string) => useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role, firstName: 'Test' } as never });
const t = (_key: string, options?: string | ({ defaultValue?: string } & Record<string, unknown>)) => {
  const { defaultValue = '', ...params } = typeof options === 'object' ? options : { defaultValue: options };
  return defaultValue.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
};

afterEach(() => {
  useAppStore.setState({ user: null, pendingSMS: null });
  useChatShare.setState({ pending: null });
});

describe('sharing a symptom check', () => {
  it('lets a farmer ask their officer, with the saved check and no photo', async () => {
    asRole('farmer');
    render(<CheckShareActions source="symptoms" isFarmer crop="maize" likeliest={likeliest} health="" imagePreview={null} shareId={REPORT_ID} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask my officer about this' }));
    await waitFor(() => expect(useAppStore.getState().activeTab).toBe('officerchat'));
    expect(useChatShare.getState().pending).toEqual({
      ref: { kind: 'diagnosis', id: REPORT_ID },
      title: 'Symptom check: maize streak virus',
      text: 'I checked the signs on my maize. The check says it may be maize streak virus (70% sure). Can you confirm what it is?',
      photo: null,
    });
  });

  it('gives staff a chat card and an SMS that holds the farmer back from buying anything', () => {
    asRole('extension_officer');
    render(<CheckShareActions source="symptoms" isFarmer={false} crop="maize" likeliest={likeliest} health="" imagePreview={null} shareId={REPORT_ID} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().pendingSMS?.message).toBe(
      'Symptom check on your maize: it may be maize streak virus (70% sure), not confirmed yet. Please do not buy or use any spray or fertilizer until we have talked.',
    );
  });

  it('shows nothing when the check was not saved and has no photo', () => {
    asRole('extension_officer');
    const { container } = render(<CheckShareActions source="symptoms" isFarmer={false} crop="maize" likeliest={likeliest} health="" imagePreview={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the words for a shared check', () => {
  it('names a photo check, a symptom check, and a photo with no clear cause', () => {
    const facts = { crop: 'tomato', disease: 'late blight', percent: 60, health: 'stressed' };
    expect(checkShareTexts(t, { ...facts, source: 'photo' }).title).toBe('Photo check: late blight');
    expect(checkShareTexts(t, { ...facts, source: 'symptoms' }).message).toMatch(/^Here is what the symptom check found on your tomato/);
    const none = checkShareTexts(t, { ...facts, source: 'photo', disease: '' });
    expect(none.title).toBe('Photo check');
    expect(none.sms).toBe('Photo check on your tomato: no clear cause found (plant health: stressed). Please do not buy or use any spray or fertilizer until we have talked.');
  });
});
