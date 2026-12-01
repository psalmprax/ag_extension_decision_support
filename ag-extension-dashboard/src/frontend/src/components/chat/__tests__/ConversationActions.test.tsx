import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import { ConversationActions } from '../ConversationActions';
import { setThreadStatus } from '@/api/chatbotService';
import type { Conversation } from '@/types/dashboard';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/api/chatbotService', () => ({ setThreadStatus: vi.fn() }));

const conversation: Conversation = { id: 'c1', title: 'Amina Yusuf', farmerName: 'Amina Yusuf', status: 'active', updatedAt: '', startedAt: '' };

afterEach(() => vi.mocked(setThreadStatus).mockReset());

describe("the officer's actions on a farmer chat", () => {
  it('marks the chat resolved, then opens it again', async () => {
    vi.mocked(setThreadStatus).mockResolvedValueOnce('resolved').mockResolvedValueOnce('active');
    render(<ConversationActions conversation={conversation} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark resolved' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reopen' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByText('Resolved')).toBeInTheDocument();
    expect(setThreadStatus).toHaveBeenLastCalledWith('c1', 'resolved');
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark resolved' })).toBeInTheDocument());
    expect(setThreadStatus).toHaveBeenLastCalledWith('c1', 'active');
  });

  it('says so when the change fails, and keeps the chat as it was', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(setThreadStatus).mockRejectedValueOnce(new Error('offline'));
    render(<ConversationActions conversation={{ ...conversation, status: 'resolved' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The chat could not be updated. Try again.'));
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeEnabled();
  });

  it('asks before deleting, naming the farmer', () => {
    const onDelete = vi.fn();
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ConversationActions conversation={conversation} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    expect(window.confirm).toHaveBeenCalledWith('Delete the conversation with Amina Yusuf?');
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    expect(onDelete).toHaveBeenCalledWith('c1');
  });
});
