import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PortfolioPage } from '@/pages/PortfolioPage';
import { useAppStore } from '@/store/useAppStore';
import type { Farmer } from '@/types/dashboard';

vi.mock('@/demo', () => ({ useDemoMode: () => ({ isDemo: false }) }));

const farmer = (
  id: string,
  firstName: string,
  location?: { lat: string | number; lng: string | number }
): Farmer =>
  ({
    id,
    firstName,
    lastName: 'Njeri',
    region: 'Rift Valley',
    crops: ['maize'],
    farmSize: 1,
    ...(location ? { locationLat: location.lat, locationLng: location.lng } : {}),
  }) as Farmer;

/** Mary has a saved location (as the API sends it, decimals as strings); Samuel and Alice have none. */
const FARMERS = [
  farmer('f-1', 'Mary', { lat: '-0.2833', lng: '36.0667' }),
  farmer('f-2', 'Samuel'),
  farmer('f-3', 'Alice'),
];

function renderPortfolio(farmers = FARMERS) {
  return render(
    <PortfolioPage
      effectiveFarmers={farmers}
      selectedFarmers={new Set()}
      handleSelectFarmer={vi.fn()}
      handleOpenFarmerDetail={vi.fn()}
      showBulkSmsComposer={false}
      setShowBulkSmsComposer={vi.fn()}
      bulkSmsMessage=""
      setBulkSmsMessage={vi.fn()}
      handleBulkSMS={vi.fn()}
      handleBulkExport={vi.fn()}
      handleBulkDelete={vi.fn()}
      setSelectedFarmers={vi.fn()}
    />
  );
}

describe('the Farmers page finds farmers with no saved location', () => {
  beforeEach(() => {
    useAppStore.setState({ farmersFilter: null });
  });

  it('offers the filter with how many there are, and shows only them when it is on', async () => {
    renderPortfolio();
    const toggle = screen.getByRole('button', { name: 'No saved location (2)' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/Mary/)).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    // Cards leave with an exit animation.
    await waitFor(() => expect(screen.queryByText(/Mary/)).toBeNull());
    expect(screen.getByText(/Samuel/)).toBeInTheDocument();
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
  });

  it('opens with the filter on when the farm map sent the person here, and uses that hint once', () => {
    useAppStore.setState({ farmersFilter: 'no_location' });
    renderPortfolio();

    expect(screen.getByRole('button', { name: 'No saved location (2)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByText(/Mary/)).toBeNull();
    expect(useAppStore.getState().farmersFilter).toBeNull();
  });

  it('does not offer the filter when every farmer has a saved location', () => {
    renderPortfolio([FARMERS[0]]);
    expect(screen.queryByRole('button', { name: /No saved location/ })).toBeNull();
  });
});
