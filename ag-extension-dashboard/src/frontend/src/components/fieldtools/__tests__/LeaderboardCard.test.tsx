import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { LeaderboardCard } from '../FieldIntelCards';

const getLeaderboard = vi.fn();
vi.mock('@/api/fieldIntelService', () => ({ fieldIntelService: { getLeaderboard: () => getLeaderboard() } }));
vi.mock('@/demo', () => ({ useDemoMode: () => ({ isDemo: false }) }));
vi.mock('@/hooks/useThemeClasses', () => ({ useThemeClasses: () => ({ cardClass: '' }) }));
vi.mock('@/lib/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string, fallback?: string) => ({
    ui_field_intel_cards_no_officer_activity_in_the_last_30_d: 'No officer activity in the last 30 days.',
  } as Record<string, string>)[key] ?? fallback ?? key }),
}));

function renderCard(scope?: 'officer' | 'manager' | 'organisation') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><LeaderboardCard scope={scope} /></QueryClientProvider>);
}

describe('the officer leaderboard card', () => {
  it('tells an officer or a manager that no one in their region was active, not that no one was', async () => {
    getLeaderboard.mockResolvedValue([]);
    for (const scope of ['officer', 'manager'] as const) {
      const { unmount } = renderCard(scope);
      expect(await screen.findByText('No officer activity in your region in the last 30 days.')).toBeInTheDocument();
      unmount();
    }
  });

  it('keeps the plain wording for an administrator, who sees every officer', async () => {
    getLeaderboard.mockResolvedValue([]);
    renderCard();
    expect(await screen.findByText('No officer activity in the last 30 days.')).toBeInTheDocument();
  });

  it('says it is loading, not that no one was active, until the standings arrive', async () => {
    getLeaderboard.mockReturnValue(new Promise(() => undefined));
    renderCard('officer');
    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    expect(screen.queryByText(/No officer activity/)).not.toBeInTheDocument();
  });

  it('says the standings could not be loaded when the request fails', async () => {
    getLeaderboard.mockRejectedValue(new Error('500'));
    renderCard('officer');
    expect(await screen.findByText('The leaderboard could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/No officer activity/)).not.toBeInTheDocument();
  });

  it('lists the officers the API returns', async () => {
    getLeaderboard.mockResolvedValue([
      { officerId: 'o1', officerName: 'Chisomo Banda', region: 'Northern Region (Mzuzu)', visitsCompleted: 3, outcomesRecorded: 1, efficacySuccessRate: 100, farmersSupported: 2, score: 29, badges: [] },
    ]);
    renderCard('officer');
    expect(await screen.findByText('Chisomo Banda')).toBeInTheDocument();
  });
});
