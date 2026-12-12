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

/** Every prop TabContent requires, checked against its type; only the dashboard ones matter here. */
function dashboardTabProps(dashboardError: boolean) {
  return {
    activeTab: 'dashboard',
    headingClass: '',
    isOfficer: true,
    user: null,
    addNotification: vi.fn(),
    dashboardData: undefined,
    isLoading: true,
    dashboardError,
    onRetryDashboard: vi.fn(),
    performanceData: undefined,
    effectiveFarmers: [],
    isMapExpanded: false,
    setIsMapExpanded: vi.fn(),
    handleStartConversation: vi.fn(async () => false),
    handleOpenFarmerDetail: vi.fn(),
    selectedFarmers: new Set<string>(),
    handleSelectFarmer: vi.fn(),
    showBulkSmsComposer: false,
    setShowBulkSmsComposer: vi.fn(),
    bulkSmsMessage: '',
    setBulkSmsMessage: vi.fn(),
    handleBulkSMS: vi.fn(),
    handleBulkExport: vi.fn(),
    handleBulkDelete: vi.fn(),
    setSelectedFarmers: vi.fn(),
    visits: [],
    setShowVisitModal: vi.fn(),
    refetchVisits: vi.fn(),
    reports: [],
    handleGenerateReport: vi.fn(),
    isGeneratingReport: false,
    viewingReport: null,
    setViewingReport: vi.fn(),
    reportContent: null,
    setReportContent: vi.fn(),
    isLoadingReport: false,
    setIsLoadingReport: vi.fn(),
    farmerConversations: [],
    activeFarmerConvId: null,
    setActiveFarmerConvId: vi.fn(),
    loadFarmerMessages: vi.fn(),
    farmerChatMessages: [],
    farmerHistory: { hasEarlier: false, loadEarlier: vi.fn() },
    farmerChatInput: '',
    setFarmerChatInput: vi.fn(),
    handleFarmerChatSend: vi.fn(),
    loadFarmers: vi.fn(),
    setShowFarmerModal: vi.fn(),
  } satisfies React.ComponentProps<typeof TabContent>;
}

function renderDashboardTab(dashboardError: boolean) {
  return render(<TabContent {...dashboardTabProps(dashboardError)} />);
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
