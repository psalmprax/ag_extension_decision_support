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

  it("are icons with names in a tight row, and an item about one farmer goes to that farmer's chat and number", async () => {
    asRole('extension_officer');
    const visit = { ...share, ref: { kind: 'visit' as const, id: 'v1' }, farmer: { id: 'f1', name: 'Amina Yusuf' } };
    render(<ShareActions compact prepare={() => visit} smsText="Your farm visit is on Thu 3 Dec." smsTo={{ phone: '+254700000001', name: 'Amina Yusuf' }} />);
    expect(screen.getByRole('button', { name: 'Share to chat' })).not.toHaveTextContent('Share to chat');
    fireEvent.click(screen.getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().pendingSMS).toEqual({ phone: '+254700000001', name: 'Amina Yusuf', message: 'Your farm visit is on Thu 3 Dec.' });
    fireEvent.click(screen.getByRole('button', { name: 'Share to chat' }));
    await waitFor(() => expect(useChatShare.getState().pending).toEqual(visit));
    expect(useAppStore.getState().activeTab).toBe('farmerchat');
    const toast = (await import('react-hot-toast')).default as unknown as ReturnType<typeof vi.fn>;
    expect(toast).not.toHaveBeenCalled();
  });
});
