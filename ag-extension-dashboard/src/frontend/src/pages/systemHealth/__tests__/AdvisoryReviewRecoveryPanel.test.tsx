import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdvisoryReviewRecoveryPanel } from '../AdvisoryReviewRecoveryPanel';
import { fetchAdvisoryReviewBacklog, requeueAdvisoryReviews } from '@/api/systemHealthService';
import { useAppStore, type User } from '@/store/useAppStore';

vi.mock('@/api/systemHealthService', () => ({ fetchAdvisoryReviewBacklog: vi.fn(), requeueAdvisoryReviews: vi.fn() }));

const operator: User = { id: 'system-1', firstName: 'Test', lastName: 'Operator', email: 'operator@example.test', role: 'admin', isSystemAdmin: true };
const backlog = { pending: 3, due: 2, dead_letters: 4, exhausted: 1, oldest_pending_at: '2026-12-14T09:00:00Z' };
function show(user: User, demo = false) {
  useAppStore.setState({ user, isDemo: demo });
  return render(<QueryClientProvider client={new QueryClient()}><AdvisoryReviewRecoveryPanel /></QueryClientProvider>);
}

describe('AdvisoryReviewRecoveryPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useAppStore.setState({ user: null, isDemo: false });
    vi.mocked(fetchAdvisoryReviewBacklog).mockResolvedValue(backlog);
  });

  it.each([
    { ...operator, isSystemAdmin: false },
    { ...operator, role: 'extension_officer' as const },
    { ...operator, isDemo: true },
  ])('does not fetch backlog for an ineligible account', user => {
    show(user);
    expect(screen.queryByRole('heading', { name: 'Advisory review recovery' })).not.toBeInTheDocument();
    expect(fetchAdvisoryReviewBacklog).not.toHaveBeenCalled();
  });

  it('does not fetch in demo mode even with a system admin flag', () => {
    show(operator, true);
    expect(fetchAdvisoryReviewBacklog).not.toHaveBeenCalled();
  });

  it('shows operational counts and explicitly requeues a bounded batch', async () => {
    vi.mocked(requeueAdvisoryReviews).mockResolvedValue({ requeued: 2 });
    show(operator);
    expect(await screen.findByRole('group', { name: 'Pending reviews' })).toHaveTextContent('3');
    expect(screen.getByRole('group', { name: 'Recovery exhausted' })).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: 'Requeue failed reviews' }));
    expect(await screen.findByText('Requeued 2 reviews. Delivery is not yet confirmed.')).toBeInTheDocument();
    expect(requeueAdvisoryReviews).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fetchAdvisoryReviewBacklog).toHaveBeenCalledTimes(2));
  });

  it('disables recovery when every failed review is exhausted', async () => {
    vi.mocked(fetchAdvisoryReviewBacklog).mockResolvedValue({ ...backlog, exhausted: 4 });
    show(operator);
    await screen.findByRole('group', { name: 'Failed reviews' });
    expect(screen.getByRole('button', { name: 'Requeue failed reviews' })).toBeDisabled();
  });

  it('does not expose recovery when server authorization fails', async () => {
    vi.mocked(fetchAdvisoryReviewBacklog).mockRejectedValue(new Error('Forbidden'));
    show(operator);
    expect(await screen.findByRole('alert')).toHaveTextContent('Review backlog unavailable');
    expect(screen.getByRole('button', { name: 'Requeue failed reviews' })).toBeDisabled();
    expect(screen.queryByRole('group', { name: 'Pending reviews' })).not.toBeInTheDocument();
  });

  it('reports an ambiguous mutation without automatically repeating it', async () => {
    vi.mocked(requeueAdvisoryReviews).mockRejectedValue(new Error('Connection lost'));
    show(operator);
    await screen.findByRole('group', { name: 'Pending reviews' });
    fireEvent.click(screen.getByRole('button', { name: 'Requeue failed reviews' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Recovery could not be confirmed');
    expect(requeueAdvisoryReviews).toHaveBeenCalledTimes(1);
  });
});
