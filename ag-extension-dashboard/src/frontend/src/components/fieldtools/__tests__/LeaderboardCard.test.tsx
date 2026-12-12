import { render, screen } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { LeaderboardCard } from '../FieldIntelCards';

const getLeaderboard = vi.fn();
vi.mock('@/api/fieldIntelService', () => ({ fieldIntelService: { getLeaderboard: () => getLeaderboard() } }));
const demoMode = vi.hoisted(() => ({ isDemo: false }));
vi.mock('@/demo', () => ({ useDemoMode: () => demoMode }));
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
      expect(await screen.findByText('No officer in your region completed a visit or recorded an outcome in the last 30 days.')).toBeInTheDocument();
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
    expect(screen.queryByText(/No officer/)).not.toBeInTheDocument();
  });

  it('says it is loading while offline, when the request waits to be sent', async () => {
    // The query is paused: pending, but not loading. The card must not claim no one was active.
    getLeaderboard.mockClear().mockResolvedValue([]);
    onlineManager.setOnline(false);
    try {
      renderCard('manager');
      expect(await screen.findByText('Loading…')).toBeInTheDocument();
      expect(screen.queryByText(/No officer/)).not.toBeInTheDocument();
      expect(getLeaderboard).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('shows the demo standings offline, since they are local', async () => {
    demoMode.isDemo = true;
    onlineManager.setOnline(false);
    try {
      renderCard('organisation');
      expect(await screen.findByText(/Samuel Omondi/)).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
      demoMode.isDemo = false;
    }
  });

  it('says the standings could not be loaded when the request fails', async () => {
    getLeaderboard.mockRejectedValue(new Error('500'));
    renderCard('officer');
    expect(await screen.findByText('The leaderboard could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/No officer/)).not.toBeInTheDocument();
  });

  it('lists the officers the API returns', async () => {
    getLeaderboard.mockResolvedValue([
      { officerId: 'o1', officerName: 'Chisomo Banda', region: 'Northern Region (Mzuzu)', visitsCompleted: 3, outcomesRecorded: 1, efficacySuccessRate: 100, farmersSupported: 2, score: 29, badges: [] },
    ]);
    renderCard('officer');
    expect(await screen.findByText('Chisomo Banda')).toBeInTheDocument();
  });
});
