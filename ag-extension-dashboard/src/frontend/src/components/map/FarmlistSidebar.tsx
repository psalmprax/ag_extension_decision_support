import React from 'react';
import { ChevronLeft, Search } from 'lucide-react';
import L from 'leaflet';
import { ThemeName } from '@/theme';
import { FarmerData, cropColor } from './mapConstants';
import { useLanguage } from '@/lib/LanguageContext';
import { useUnits } from '@/hooks/useUnits';

interface FarmlistSidebarProps {
  isFarmlistCollapsed: boolean;
  setIsFarmlistCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  filteredFarmers: FarmerData[];
  selectedFarmer: FarmerData | null;
  setSelectedFarmer: (f: FarmerData) => void;
  setMapCenter: (coords: [number, number]) => void;
  setMapZoom: (z: number) => void;
  setMapBounds: (b: L.LatLngBoundsExpression | undefined) => void;
  searchQuery: string;
  themeName: ThemeName;
}

export const FarmlistSidebar: React.FC<FarmlistSidebarProps> = ({
  isFarmlistCollapsed,
  setIsFarmlistCollapsed,
  filteredFarmers,
  selectedFarmer,
  setSelectedFarmer,
  setMapCenter,
  setMapZoom,
  setMapBounds,
  searchQuery,
  themeName,
}) => {
  const { t } = useLanguage();
  const units = useUnits();
  return (
    <div
      className={`transition-all duration-300 ease-in-out flex flex-col border-e shrink-0 z-20 ${
        isFarmlistCollapsed
          ? 'w-0 opacity-0 overflow-hidden border-e-0 pointer-events-none'
          : 'absolute inset-y-0 start-0 w-4/5 max-w-xs sm:relative sm:w-80 sm:inset-auto opacity-100 shadow-2xl sm:shadow-none'
      } ${
        themeName === 'cyber'
          ? 'border-gray-100 dark:border-white/[0.08] bg-gray-50/30 dark:bg-theme-bg-tertiary/30'
          : 'bg-white dark:bg-theme-bg-secondary'
      }`}
    >
      <div
        className={`p-4 border-b flex items-center justify-between ${
          themeName === 'cyber'
            ? 'border-gray-100 dark:border-white/[0.08] bg-white/50 dark:bg-theme-bg-secondary/50'
            : 'bg-gray-50 dark:bg-theme-bg-tertiary/50'
        }`}
      >
        <div className="text-xs-plus font-medium text-gray-400">
          {t('ui_farmlist_sidebar_farmlist', { length: filteredFarmers.length })}
        </div>
        <button
          onClick={() => setIsFarmlistCollapsed(true)}
          className="p-1 rounded-lg text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-white/[0.08] transition-colors"
          type="button"
          title={t('map_hide_farm_list', { defaultValue: 'Hide farm list' })}
          aria-label={t('map_hide_farm_list', { defaultValue: 'Hide farm list' })}
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1 custom-scrollbar">
        {filteredFarmers.length > 0 ? (
          filteredFarmers.map(farmer => {
            const isSelected = selectedFarmer?.id === farmer.id;
            return (
              <button
                key={farmer.id}
                onClick={() => {
                  setMapCenter([farmer.lat, farmer.lng]);
                  setMapZoom(16);
                  setMapBounds(undefined);
                  setSelectedFarmer(farmer);
                  if (typeof window !== 'undefined' && window.innerWidth < 640) {
                    setIsFarmlistCollapsed(true);
                  }
                }}
                className={`w-full text-start p-3 rounded-xl transition-all flex items-center gap-3 group ${
                  isSelected
                    ? 'bg-white dark:bg-theme-bg-tertiary shadow-md border border-gray-100 dark:border-white/[0.12]'
                    : 'hover:bg-white/60 dark:hover:bg-theme-bg-tertiary/60 border border-transparent hover:border-gray-100 dark:border-white/[0.12]'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: cropColor(farmer.crop) }}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate text-gray-800 dark:text-white">
                    {farmer.name}
                  </div>
                  <div className="text-xxs font-medium truncate text-gray-400">
                    {farmer.region} • {units.area(farmer.size)}
                  </div>
                </div>
              </button>
            );
          })
        ) : (
          <div className="p-8 text-center">
            <div className="w-12 h-12 rounded-xl flex items-center justify-center mx-auto mb-3 bg-gray-100 dark:bg-theme-bg-tertiary">
              <Search className="w-6 h-6 text-gray-300" />
            </div>
            <p className="text-sm text-gray-500">{t('ui_farmlist_sidebar_no_farmers_found_for', { searchQuery })}</p>
          </div>
        )}
      </div>
    </div>
  );
};
