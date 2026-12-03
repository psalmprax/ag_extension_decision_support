import React from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Search,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import L from 'leaflet';
import { themes, ThemeName } from '@/theme';
import { FarmerData, cropColor } from './mapConstants';
import { FarmlistSidebar } from './FarmlistSidebar';
import { SystemStatusBadge } from './SystemStatusBadge';
import { useLanguage } from '@/lib/LanguageContext';

interface ExpandedMapModalProps {
  theme: (typeof themes)[ThemeName];
  themeName: ThemeName;
  farmers: FarmerData[];
  filteredFarmers: FarmerData[];
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  isFarmlistCollapsed: boolean;
  setIsFarmlistCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  selectedFarmer: FarmerData | null;
  setSelectedFarmer: (f: FarmerData) => void;
  setMapCenter: (coords: [number, number]) => void;
  setMapZoom: (z: number) => void;
  setMapBounds: (b: L.LatLngBoundsExpression | undefined) => void;
  setIsExpanded: (exp: boolean) => void;
  mapContent: React.ReactNode;
  stats: {
    cropCounts: Record<string, number>;
    topCrops: [string, number][];
    totalFarms: number;
  };
}

export const ExpandedMapModal: React.FC<ExpandedMapModalProps> = ({
  theme,
  themeName,
  farmers,
  filteredFarmers,
  searchQuery,
  setSearchQuery,
  isFarmlistCollapsed,
  setIsFarmlistCollapsed,
  selectedFarmer,
  setSelectedFarmer,
  setMapCenter,
  setMapZoom,
  setMapBounds,
  setIsExpanded,
  mapContent,
  stats,
}) => {
  const { t } = useLanguage();
  const farmListLabel = isFarmlistCollapsed
    ? t('map_show_farm_list', { defaultValue: 'Show farm list' })
    : t('map_hide_farm_list', { defaultValue: 'Hide farm list' });

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="map-modal-title"
      className="fixed inset-0 z-[99999] flex items-center justify-center p-2 sm:p-4 md:p-8 animate-in fade-in duration-300"
    >
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-xl transition-opacity"
        onClick={() => setIsExpanded(false)}
      />

      <div
        className={`relative w-full max-w-7xl h-[96dvh] sm:h-full max-h-[96dvh] sm:max-h-[90vh] rounded-xl overflow-hidden flex flex-col shadow-2xl border ${
          themeName === 'cyber'
            ? 'bg-gray-900 border-gray-800'
            : 'bg-white dark:bg-theme-bg-secondary border-gray-100 dark:border-white/[0.08]'
        }`}
      >
        <div
          className={`px-4 sm:px-8 py-3 sm:py-5 border-b flex items-center justify-between gap-2 sm:gap-4 ${
            themeName === 'cyber'
              ? 'border-gray-800 bg-gray-900/50'
              : 'border-gray-100 dark:border-white/[0.08] bg-white/50 dark:bg-theme-bg-secondary/50'
          }`}
        >
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setIsFarmlistCollapsed(!isFarmlistCollapsed)}
              className="p-2 sm:p-2.5 rounded-xl border text-gray-500 hover:text-gray-900 dark:hover:text-white transition-all shrink-0"
              title={farmListLabel}
              aria-label={farmListLabel}
              aria-expanded={!isFarmlistCollapsed}
            >
              {isFarmlistCollapsed ? (
                <PanelLeftOpen className="w-4 sm:w-5 h-4 sm:h-5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-4 sm:w-5 h-4 sm:h-5" aria-hidden="true" />
              )}
            </button>
            <div className="min-w-0">
              <h2 id="map-modal-title" className="text-base sm:text-xl font-medium truncate text-gray-900 dark:text-white">
                {t('interactive_farmer_map') || 'Interactive map'}
              </h2>
              <p className="text-xxs sm:text-xs text-gray-400 font-medium truncate">
                {farmers.length === 1
                  ? t('map_registered_farm_one', { defaultValue: '1 registered farm' })
                  : t('map_registered_farms', { defaultValue: '{count} registered farms', count: farmers.length })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="relative hidden md:block w-64">
              <Search className="w-4 h-4 absolute start-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder={t('search_farmer_crop') || 'Search farmers, crops...'}
                aria-label={t('search_farmer_crop') || 'Search farmers, crops...'}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full ps-9 pe-4 py-2 text-xs rounded-xl bg-gray-100 dark:bg-theme-bg-tertiary text-gray-900 dark:text-white border-0 focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <button
              type="button"
              onClick={() => setIsExpanded(false)}
              aria-label={t('common_close', { defaultValue: 'Close' })}
              title={t('common_close', { defaultValue: 'Close' })}
              className="p-2 sm:p-2.5 rounded-xl bg-gray-100 dark:bg-theme-bg-tertiary text-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors"
            >
              <X className="w-4 sm:w-5 h-4 sm:h-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex overflow-hidden relative">
          <FarmlistSidebar
            isFarmlistCollapsed={isFarmlistCollapsed}
            setIsFarmlistCollapsed={setIsFarmlistCollapsed}
            filteredFarmers={filteredFarmers}
            selectedFarmer={selectedFarmer}
            setSelectedFarmer={setSelectedFarmer}
            setMapCenter={setMapCenter}
            setMapZoom={setMapZoom}
            setMapBounds={setMapBounds}
            searchQuery={searchQuery}
            themeName={themeName}
          />
          <div className="flex-1 h-full relative">{mapContent}</div>
        </div>

        <div className="px-4 sm:px-8 py-3 sm:py-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 backdrop-blur-sm bg-gray-50/80 dark:bg-theme-bg-tertiary/80 border-gray-100 dark:border-white/[0.08]">
          <div className="flex flex-wrap items-center gap-4 sm:gap-8">
            <div className="flex flex-col">
              <span className="text-xxs font-medium text-gray-400">
                {t('map_farms') || 'Total Farms'}
              </span>
              <span className="text-lg sm:text-xl font-medium text-gray-800 dark:text-white">{farmers.length}</span>
            </div>
            <div className="h-8 w-px bg-gray-200 dark:bg-white/[0.08] hidden sm:block" />
            <div className="flex flex-wrap items-center gap-3 sm:gap-6">
              {stats.topCrops.map(([crop]) => (
                <div key={crop} className="flex items-center gap-1.5 sm:gap-2">
                  <div
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: cropColor(crop) }}
                  />
                  <span className="text-xs sm:text-sm font-medium capitalize text-gray-600 dark:text-theme-text-secondary">
                    {crop}: <span className="font-normal text-gray-400">{stats.cropCounts[crop]}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
          <SystemStatusBadge
            className="flex items-center gap-2 text-xs font-medium px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl border"
            style={{
              color: theme.primary[600],
              backgroundColor: themeName === 'cyber' ? 'var(--color-outline)' : `${theme.primary[50]}`,
              borderColor: themeName === 'cyber' ? 'var(--color-outline)' : `${theme.primary[100]}`,
            }}
            labelClassName={themeName === 'cyber' ? 'text-primary-300' : ''}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
