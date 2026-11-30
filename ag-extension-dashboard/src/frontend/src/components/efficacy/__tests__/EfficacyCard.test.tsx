import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/lib/LanguageContext';
import { efficacyService, type EfficacySummary } from '@/api/efficacyService';
import { EfficacyCard } from '../EfficacyCard';

vi.mock('@/api/efficacyService', () => ({
  efficacyService: { getSummary: vi.fn(), getFollowUps: vi.fn().mockResolvedValue([]), recordOutcome: vi.fn() },
}));

const summary = (totalOutcomes: number, successCount: number): EfficacySummary => ({
  windowDays: 90, totalOutcomes, successCount,
  overallSuccessRate: Math.round((successCount / totalOutcomes) * 100), byCategory: [],
});

const renderCard = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <LanguageProvider><EfficacyCard /></LanguageProvider>
  </QueryClientProvider>,
);

describe('EfficacyCard', () => {
  beforeEach(() => vi.mocked(efficacyService.getSummary).mockReset());

  it('shows only the counts while there are too few outcomes for a rate', async () => {
    vi.mocked(efficacyService.getSummary).mockResolvedValue(summary(1, 1));
    renderCard();
    await waitFor(() => expect(screen.getByText(/1 of 1 tracked outcomes/)).toBeInTheDocument());
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('shows the rate once there are enough outcomes', async () => {
    vi.mocked(efficacyService.getSummary).mockResolvedValue(summary(6, 5));
    renderCard();
    await waitFor(() => expect(screen.getByText('83%')).toBeInTheDocument());
    expect(screen.getByText(/5 of 6 tracked outcomes/)).toBeInTheDocument();
  });
});
