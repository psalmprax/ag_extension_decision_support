import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare } from '@/store/chatShare';
import { ShareActions } from '../ShareActions';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const share = { ref: { kind: 'answer' as const, token: 'signed' }, title: 'Knowledge answer', text: 'Can you check this?', photo: null };
const asRole = (role: string) => useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role, firstName: 'Test' } as never });

afterEach(() => {
  useAppStore.setState({ user: null, pendingSMS: null });
  useChatShare.setState({ pending: null });
});

describe('share buttons', () => {
  it('give a farmer one way: to their officer, with nothing sent yet', async () => {
    asRole('farmer');
    render(<ShareActions prepare={() => share} smsText="Answer" />);
    expect(screen.queryByRole('button', { name: 'Send as SMS' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Share with my officer' }));
    await waitFor(() => expect(useAppStore.getState().activeTab).toBe('officerchat'));
    expect(useChatShare.getState().pending).toEqual(share);
  });

  it('are off until there is something to share', () => {
    asRole('extension_officer');
    render(<ShareActions prepare={() => share} smsText="" disabled />);
    expect(screen.getByRole('button', { name: 'Share to chat' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send as SMS' })).toBeDisabled();
  });
});
