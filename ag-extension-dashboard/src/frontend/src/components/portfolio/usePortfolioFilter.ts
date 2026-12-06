import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '@/store/useAppStore';
import { farmerCoordinates } from '@/lib/farmerLocation';
import type { Farmer } from '@/types/dashboard';

/** Whether a farmer has a saved farm position, as the farm map decides it. */
export const hasSavedLocation = (farmer: Farmer): boolean => farmerCoordinates(farmer) !== null;

/**
 * The Farmers page's search, and its "no saved location" filter. The filter starts on when the page
 * was opened from the farm map's link (a one-time hint in the store, cleared once read).
 */
export function usePortfolioFilter(farmers: Farmer[]) {
  const hint = useAppStore(state => state.farmersFilter);
  const clearHint = useAppStore(state => state.setFarmersFilter);
  const [searchQuery, setSearchQuery] = useState('');
  const [noLocationOnly, setNoLocationOnly] = useState(hint === 'no_location');

  useEffect(() => {
    if (hint) clearHint(null);
  }, [hint, clearHint]);

  const noLocationCount = useMemo(
    () => farmers.filter(farmer => !hasSavedLocation(farmer)).length,
    [farmers]
  );
  const filteredFarmers = useMemo(() => {
    const term = searchQuery.toLowerCase();
    return farmers.filter(farmer => {
      if (noLocationOnly && hasSavedLocation(farmer)) return false;
      const fullName = `${farmer.firstName} ${farmer.lastName}`.toLowerCase();
      const place =
        `${farmer.district || ''} ${farmer.region || ''} ${farmer.village || ''}`.toLowerCase();
      const crops = (farmer.crops || []).join(' ').toLowerCase();
      return fullName.includes(term) || place.includes(term) || crops.includes(term);
    });
  }, [farmers, searchQuery, noLocationOnly]);

  return {
    searchQuery,
    setSearchQuery,
    noLocationOnly,
    setNoLocationOnly,
    noLocationCount,
    filteredFarmers,
  };
}
