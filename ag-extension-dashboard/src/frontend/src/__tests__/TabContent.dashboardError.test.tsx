import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TabContent } from '@/components/TabContent';

vi.mock('@/pages/DashboardPage', () => ({
  DashboardPage: (p: { dashboardError?: boolean; isLoading?: boolean }) =>
    <p>dashboard error={String(p.dashboardError)} loading={String(p.isLoading)}</p>,
}));
vi.mock('@/lib/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string, fallback?: string | { defaultValue?: string }) =>
      (typeof fallback === 'string' ? fallback : fallback?.defaultValue) ?? key,
  }),
}));

function renderDashboardTab(dashboardError: boolean) {
  const props = { activeTab: 'dashboard', dashboardError, isLoading: true, onRetryDashboard: vi.fn(), isOfficer: true, addNotification: vi.fn() };
  return render(<TabContent {...(props as unknown as React.ComponentProps<typeof TabContent>)} />);
}

describe('the dashboard tab', () => {
  it('tells the page the figures failed to load, so its panels do not claim there are no farmers', async () => {
    renderDashboardTab(true);
    expect(await screen.findByText('dashboard error=true loading=true')).toBeInTheDocument();
  });

  it('tells the page when they did not fail', async () => {
    renderDashboardTab(false);
    expect(await screen.findByText('dashboard error=false loading=true')).toBeInTheDocument();
  });
});
