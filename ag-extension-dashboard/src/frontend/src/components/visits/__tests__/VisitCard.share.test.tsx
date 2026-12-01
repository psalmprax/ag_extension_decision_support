import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare } from '@/store/chatShare';
import { VisitCard } from '../VisitCard';
import type { Farmer } from '@/types/dashboard';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const farmer = { id: 'f1', firstName: 'Amina', lastName: 'Yusuf', phone: '+254700000001' } as Farmer;
type CardVisit = React.ComponentProps<typeof VisitCard>['visit'];
const visit = (overrides: Partial<CardVisit>): CardVisit => ({
  id: 'v1', farmerId: 'f1', farmerName: 'Amina Yusuf', visitType: 'routine', status: 'scheduled', scheduledAt: '2026-12-03T08:00:00Z', ...overrides,
} as CardVisit);
const show = (v: CardVisit) => render(<VisitCard visit={v} idx={0} farmers={[farmer]} onComplete={vi.fn()} onCancel={vi.fn()} onOpenDetail={vi.fn()} />);

afterEach(() => {
  useAppStore.setState({ user: null, pendingSMS: null });
  useChatShare.setState({ pending: null });
});

describe('sharing a visit', () => {
  it("texts the farmer the visit time, or sends it into that farmer's chat", async () => {
    useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role: 'extension_officer', firstName: 'Test' } as never });
    show(visit({}));
    fireEvent.click(screen.getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().pendingSMS).toMatchObject({ phone: '+254700000001', name: 'Amina Yusuf', message: expect.stringMatching(/^Your farm visit is on .+\.$/) });
    fireEvent.click(screen.getByRole('button', { name: 'Share to chat' }));
    await waitFor(() => expect(useChatShare.getState().pending).toMatchObject({
      ref: { kind: 'visit', id: 'v1' }, text: 'Here are the details of our visit.', farmer: { id: 'f1', name: 'Amina Yusuf' },
    }));
  });

  it('thanks the farmer for a visit that took place, and offers nothing for a cancelled one', () => {
    useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role: 'extension_officer', firstName: 'Test' } as never });
    const { unmount } = show(visit({ status: 'completed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().pendingSMS?.message).toMatch(/^Thank you for the farm visit on .+\.$/);
    unmount();
    show(visit({ status: 'cancelled' }));
    expect(screen.queryByRole('button', { name: 'Share to chat' })).not.toBeInTheDocument();
  });
});
