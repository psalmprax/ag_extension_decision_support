import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useChatShare } from '@/store/chatShare';
import { useOpenSharedFarmerChat } from '../useOpenSharedFarmerChat';

const visitShare = { ref: { kind: 'visit' as const, id: 'v1' }, title: 'Farm visit', text: 'Here are the details of our visit.', photo: null, farmer: { id: 'f1', name: 'Amina  Yusuf Ali' } };

afterEach(() => useChatShare.setState({ pending: null }));

describe("opening the farmer's chat for a share about them", () => {
  it('starts that chat once, split into first and last name', () => {
    const startChat = vi.fn().mockResolvedValue(true);
    const { rerender } = renderHook(({ open }) => useOpenSharedFarmerChat(open, startChat), { initialProps: { open: undefined as string | undefined } });
    expect(startChat).not.toHaveBeenCalled();
    act(() => useChatShare.setState({ pending: visitShare }));
    expect(startChat).toHaveBeenCalledWith({ id: 'f1', firstName: 'Amina', lastName: 'Yusuf Ali' });
    rerender({ open: 'f1' });
    expect(startChat).toHaveBeenCalledTimes(1);
  });

  it("leaves things alone when that chat is open, or the share names no farmer", () => {
    const startChat = vi.fn().mockResolvedValue(true);
    renderHook(() => useOpenSharedFarmerChat('f1', startChat));
    act(() => useChatShare.setState({ pending: visitShare }));
    act(() => useChatShare.setState({ pending: { ...visitShare, farmer: undefined } }));
    expect(startChat).not.toHaveBeenCalled();
  });
});
