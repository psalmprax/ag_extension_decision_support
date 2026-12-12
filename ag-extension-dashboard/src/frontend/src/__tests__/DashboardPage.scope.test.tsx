import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '@/pages/DashboardPage';

// The panels and the field grid echo what the page hands them; everything else is a quiet stub.
vi.mock('@/components/dashboard/DistributionPanels', () => ({
  DistributionPanels: (p: { isLoading?: boolean; isError?: boolean; scope?: string }) =>
    <p>panels scope={p.scope} loading={String(p.isLoading)} error={String(p.isError)}</p>,
}));
vi.mock('@/components/dashboard/FieldOperationsGrid', () => ({
  FieldOperationsGrid: (p: { scope?: string }) => <p>field grid scope={p.scope}</p>,
}));
vi.mock('@/components/FarmerMap', () => ({ FarmerMap: () => null }));
vi.mock('@/components/LiveActivityStream', () => ({ LiveActivityStream: () => null }));
vi.mock('@/components/RecentWeatherCard', () => ({ RecentWeatherCard: () => null }));
vi.mock('@/components/outbreaks/OutbreakBanner', () => ({ OutbreakBanner: () => null }));
vi.mock('@/pages/DashboardHeader', () => ({ DashboardHeader: () => null }));
vi.mock('@/components/dashboard/SupportEfficiencyCard', () => ({ SupportEfficiencyCard: () => null }));
vi.mock('@/components/dashboard/DashboardToolbar', () => ({ DashboardToolbar: () => null }));
vi.mock('@/components/dashboard/SoilClimateSampleCard', () => ({ SoilClimateSampleCard: () => null }));
vi.mock('@/hooks/useSystemHealth', () => ({ useSystemHealth: () => ({ data: undefined, isLoading: false }) }));
vi.mock('@/hooks/useRetryWithBackoff', () => ({
  useRetryWithBackoff: () => ({ isRetrying: false, attempts: 0, execute: vi.fn(), reset: vi.fn() }),
}));
vi.mock('@/hooks/useDashboardZone', () => ({ useZoneFarmers: (farmers: unknown[]) => farmers }));
vi.mock('@/hooks/useOpenFarmerChat', () => ({ useOpenFarmerChat: () => vi.fn() }));
vi.mock('@/api/farmerService', () => ({ fetchFarmers: vi.fn().mockResolvedValue([]) }));
vi.mock('@/demo', async importOriginal => ({
  ...(await importOriginal<typeof import('@/demo')>()),
  useDemoMode: () => ({ isDemo: false }),
}));
vi.mock('@/lib/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string, fallback?: string) => fallback ?? key }) }));

function renderPage(role: string, dashboardError: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DashboardPage
        dashboardData={undefined}
        isLoading
        dashboardError={dashboardError}
        isOfficer={role === 'extension_officer'}
        performanceData={undefined}
        effectiveFarmers={[]}
        isMapExpanded={false}
        setIsMapExpanded={vi.fn()}
        handleStartConversation={vi.fn().mockResolvedValue(true)}
        handleOpenFarmerDetail={vi.fn()}
        user={{ role, firstName: 'Chisomo' }}
        addNotification={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("the dashboard hands each part the viewer's scope and the load state", () => {
  it('tells the panels and the leaderboard an officer is looking, and that the figures failed', () => {
    renderPage('extension_officer', true);
    expect(screen.getByText('panels scope=officer loading=true error=true')).toBeInTheDocument();
    expect(screen.getByText('field grid scope=officer')).toBeInTheDocument();
  });

  it('does the same for a regional manager and an administrator', () => {
    const { unmount } = renderPage('regional_manager', false);
    expect(screen.getByText('panels scope=manager loading=true error=false')).toBeInTheDocument();
    expect(screen.getByText('field grid scope=manager')).toBeInTheDocument();
    unmount();
    renderPage('admin', false);
    expect(screen.getByText('panels scope=organisation loading=true error=false')).toBeInTheDocument();
    expect(screen.getByText('field grid scope=organisation')).toBeInTheDocument();
  });
});
