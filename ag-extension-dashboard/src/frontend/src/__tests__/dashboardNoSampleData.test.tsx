import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveActivityStream } from '@/components/LiveActivityStream';
import { DistributionPanels } from '@/components/dashboard/DistributionPanels';
import { viewerScopeOf } from '@/lib/viewerScope';
import { useAppStore } from '@/store/useAppStore';
import { LanguageProvider } from '@/lib/LanguageContext';
import type { DashboardData } from '@/types/dashboard';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/client', () => ({
  default: {
    get: getMock,
    post: vi.fn().mockResolvedValue({ data: { success: true } }),
  },
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy({}, {
    get: () => ({ children, ...rest }: { children?: React.ReactNode; className?: string }) =>
      <div className={rest.className}>{children}</div>,
  }),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const renderStream = async () => {
  render(<LanguageProvider><LiveActivityStream /></LanguageProvider>);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
};

const DEMO_NAMES = ['Emmanuel Mwangi', 'Grace Wanjiku', 'Kiplagat Ruto'];
const t = (_key: string, fallback?: string) => fallback ?? _key;
const withFarmers: DashboardData = {
  overview: { totalFarmers: 3, activeConversations: 0, visitsThisMonth: 0, avgSatisfaction: 0, avgConversationsPerFarmer: 0 },
  trends: { farmersGrowth: 0, conversationsGrowth: 0, visitsGrowth: 0, satisfactionChange: 0 },
  crops: [{ name: 'Beans', count: 3 }],
  geography: [{ region: 'Kisumu', farmers: 3 }],
};

describe('real accounts never see sample dashboard data', () => {
  beforeEach(() => {
    getMock.mockReset();
    useAppStore.setState({ isDemo: false });
  });
  afterEach(() => useAppStore.setState({ isDemo: false }));

  it('shows the empty state, not demo farmers, when there is no triage activity', async () => {
    getMock.mockResolvedValue({ data: { success: true, data: [] } });
    await renderStream();
    expect(await screen.findByText('Awaiting events')).toBeInTheDocument();
    for (const name of DEMO_NAMES) expect(screen.queryByText(name)).not.toBeInTheDocument();
  });

  it('shows an error with retry, not demo farmers, when the feed fails', async () => {
    getMock.mockRejectedValue(new Error('network down'));
    await renderStream();
    expect(await screen.findByText('Feed unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    for (const name of DEMO_NAMES) expect(screen.queryByText(name)).not.toBeInTheDocument();
  });

  it('keeps the sample cards in the demo session', async () => {
    useAppStore.setState({ isDemo: true });
    await renderStream();
    await waitFor(() => expect(screen.getByText('Emmanuel Mwangi')).toBeInTheDocument());
    expect(getMock).not.toHaveBeenCalled();
  });

  it('shows empty crop and region panels instead of hardcoded samples', () => {
    render(<DistributionPanels dashboardData={undefined} t={t} cardClass="" />);
    expect(screen.getByText(/No crops recorded yet/)).toBeInTheDocument();
    expect(screen.getByText(/No farmers registered yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Uasin Gishu/)).not.toBeInTheDocument();
    expect(screen.queryByText(/SC-419/)).not.toBeInTheDocument();
    expect(screen.queryByText('Sample')).not.toBeInTheDocument();
  });

  it('says nothing about farmers until the figures have arrived', () => {
    render(<DistributionPanels dashboardData={undefined} isLoading t={t} cardClass="" />);
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.queryByText(/No farmers registered yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No crops recorded yet/)).not.toBeInTheDocument();
  });

  it('does not report "no farmers" when the figures failed to load', () => {
    render(<DistributionPanels dashboardData={undefined} isError t={t} cardClass="" />);
    expect(screen.getAllByText(/Dashboard figures could not be loaded/)).toHaveLength(2);
    expect(screen.queryByText(/No farmers registered yet/)).not.toBeInTheDocument();
  });

  it('says "none registered" only where the counts cover the whole organisation', () => {
    const { unmount } = render(<DistributionPanels dashboardData={undefined} scope="officer" t={t} cardClass="" />);
    expect(screen.getByText(/No farmers are assigned to you yet/)).toBeInTheDocument();
    expect(screen.getByText('No crops recorded for your farmers yet.')).toBeInTheDocument();
    expect(screen.queryByText(/No farmers registered yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No crops recorded yet/)).not.toBeInTheDocument();
    unmount();
    render(<DistributionPanels dashboardData={undefined} scope="manager" t={t} cardClass="" />);
    expect(screen.getByText('No farmers in your region yet.')).toBeInTheDocument();
    expect(screen.getByText('No crops recorded in your region yet.')).toBeInTheDocument();
    expect(viewerScopeOf('extension_officer')).toBe('officer');
    expect(viewerScopeOf('agent')).toBe('officer'); // the legacy officer role, scoped as one by the backend
    expect(viewerScopeOf('regional_manager')).toBe('manager');
    expect(viewerScopeOf('admin')).toBe('organisation');
    expect(viewerScopeOf(undefined)).toBe('organisation');
  });

  it('shows the figures once they arrive, even while a refresh is loading', () => {
    render(<DistributionPanels dashboardData={withFarmers} isLoading isError t={t} cardClass="" />);
    expect(screen.getByText('Kisumu')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('says "none registered" once an empty answer has arrived, even while a refresh is loading', () => {
    const none: DashboardData = { ...withFarmers, overview: { ...withFarmers.overview, totalFarmers: 0 }, crops: [], geography: [] };
    render(<DistributionPanels dashboardData={none} isLoading isError t={t} cardClass="" />);
    expect(screen.getByText(/No farmers registered yet/)).toBeInTheDocument();
    expect(screen.getByText(/No crops recorded yet/)).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('lists the account\'s own crops and regions when it has farmers', () => {
    render(<DistributionPanels dashboardData={withFarmers} t={t} cardClass="" />);
    expect(screen.getByText('Beans')).toBeInTheDocument();
    expect(screen.getByText('Kisumu')).toBeInTheDocument();
    expect(screen.queryByText(/No crops recorded yet/)).not.toBeInTheDocument();
  });
});
