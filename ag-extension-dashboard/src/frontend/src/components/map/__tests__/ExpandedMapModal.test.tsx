import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ExpandedMapModal } from '../ExpandedMapModal';
import { themes } from '@/theme';
import type { FarmerData } from '../mapConstants';

vi.mock('../SystemStatusBadge', () => ({ SystemStatusBadge: () => <div role="status">status</div> }));

const farm = (id: string): FarmerData => ({ id, name: `Farmer ${id}`, lat: -11.46, lng: 34.02, crop: 'maize', region: 'Mzuzu', size: 2 });

function renderModal(farmers: FarmerData[], collapsed = false) {
  const setIsFarmlistCollapsed = vi.fn();
  const setIsExpanded = vi.fn();
  render(
    <ExpandedMapModal
      theme={themes.forest}
      themeName="forest"
      farmers={farmers}
      filteredFarmers={farmers}
      searchQuery=""
      setSearchQuery={vi.fn()}
      isFarmlistCollapsed={collapsed}
      setIsFarmlistCollapsed={setIsFarmlistCollapsed}
      selectedFarmer={null}
      setSelectedFarmer={vi.fn()}
      setMapCenter={vi.fn()}
      setMapZoom={vi.fn()}
      setMapBounds={vi.fn()}
      setIsExpanded={setIsExpanded}
      mapContent={<div />}
      stats={{ cropCounts: { maize: farmers.length }, topCrops: [['maize', farmers.length]], totalFarms: farmers.length }}
    />,
  );
  return { setIsFarmlistCollapsed, setIsExpanded };
}

describe('the expanded map header', () => {
  it('counts registered farms in a sentence-case phrase, singular for one', () => {
    renderModal([farm('a')]);
    expect(screen.getByText('1 registered farm')).toBeInTheDocument();
  });

  it('puts the count inside the phrase for several farms', () => {
    renderModal([farm('a'), farm('b'), farm('c')]);
    expect(screen.getByText('3 registered farms')).toBeInTheDocument();
  });

  it('names its icon buttons, and says whether the farm list is open', () => {
    const { setIsExpanded } = renderModal([farm('a')]);
    // The header toggle and the list's own collapse arrow both hide the list.
    const hide = screen.getAllByRole('button', { name: 'Hide farm list' });
    expect(hide).toHaveLength(2);
    expect(hide.some(button => button.getAttribute('aria-expanded') === 'true')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(setIsExpanded).toHaveBeenCalledWith(false);
  });

  it('offers to show the farm list when it is hidden', () => {
    renderModal([farm('a')], true);
    expect(screen.getByRole('button', { name: 'Show farm list' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the real system status, not a fixed "System Online"', () => {
    renderModal([farm('a')]);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByText('System Online')).toBeNull();
  });
});
