import { useState } from 'react';
import { Crosshair, Maximize2, Search } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

/** A button on the map: white over any tile layer, as the map's own controls. */
export const MAP_CONTROL = 'h-9 min-w-9 px-2 rounded-md bg-white/95 dark:bg-theme-bg-primary/95 text-slate-700 dark:text-theme-text-primary border border-slate-900/[0.1] dark:border-white/[0.12] shadow-sm hover:bg-white dark:hover:bg-theme-bg-secondary transition-colors flex items-center justify-center gap-1.5 text-sm';

interface MapCornerControlsProps {
  onLocate: () => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  onExpand: () => void;
}

/** The small map's own buttons: find me and filter at the top start, expand at the top end. */
export function MapCornerControls({ onLocate, searchQuery, setSearchQuery, onExpand }: MapCornerControlsProps) {
  const { t } = useLanguage();
  const [showFilter, setShowFilter] = useState(false);
  const locate = t('map_show_my_location', { defaultValue: 'Show my location' });
  const search = t('map_search_farmers', { defaultValue: 'Search farmers' });
  const filter = t('map_filter_placeholder', { defaultValue: 'Filter by crop or region' });
  const expand = t('map_expand', { defaultValue: 'Expand map' });

  return (
    <>
      <div className="absolute top-3 start-3 z-[400] flex items-center gap-1.5 sm:gap-2">
        <button type="button" onClick={onLocate} className={MAP_CONTROL} title={locate} aria-label={locate}>
          <Crosshair className="w-4 h-4" aria-hidden="true" />
        </button>
        <button type="button" onClick={() => setShowFilter(!showFilter)} className={MAP_CONTROL} title={search} aria-label={search} aria-expanded={showFilter}>
          <Search className="w-4 h-4" aria-hidden="true" />
        </button>
        {showFilter && (
          <div className="animate-in fade-in slide-in-from-left duration-200">
            <input
              type="text"
              placeholder={filter}
              aria-label={filter}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="h-9 px-3 text-sm rounded-md bg-white dark:bg-theme-bg-primary text-slate-900 dark:text-white border border-slate-900/[0.1] dark:border-white/[0.12] shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 w-40 sm:w-56"
            />
          </div>
        )}
      </div>

      <div className="absolute top-3 end-3 z-[400]">
        <button type="button" onClick={onExpand} className={MAP_CONTROL} title={expand} aria-label={expand}>
          <Maximize2 className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('ui_farmer_map_expand')}</span>
        </button>
      </div>
    </>
  );
}
