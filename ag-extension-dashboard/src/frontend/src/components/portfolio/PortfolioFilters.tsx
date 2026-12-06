import React from 'react';
import { MapPinOff, Search } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

interface PortfolioFiltersProps {
  searchQuery: string;
  onSearch: (query: string) => void;
  noLocationOnly: boolean;
  onNoLocationOnly: (on: boolean) => void;
  /** How many farmers have no saved location; the filter is offered only when some do. */
  noLocationCount: number;
}

/** Search the farmers, and show only those with no saved location (the ones missing from the farm map). */
export function PortfolioFilters({
  searchQuery,
  onSearch,
  noLocationOnly,
  onNoLocationOnly,
  noLocationCount,
}: PortfolioFiltersProps) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
      <div className="relative w-full sm:w-80">
        <Search className="w-4 h-4 text-slate-400 dark:text-white/40 absolute start-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => onSearch(e.target.value)}
          placeholder={t('portfolio_search_placeholder', {
            defaultValue: 'Search by name, region or crop',
          })}
          className="w-full h-10 ps-10 pe-4 text-sm rounded-md border border-slate-900/[0.12] dark:border-white/[0.12] bg-white dark:bg-white/[0.02] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-white/40 focus:ring-2 focus:ring-emerald-600 outline-none"
        />
      </div>
      {(noLocationCount > 0 || noLocationOnly) && (
        <button
          type="button"
          aria-pressed={noLocationOnly}
          onClick={() => onNoLocationOnly(!noLocationOnly)}
          className={`h-10 px-3 inline-flex items-center gap-2 rounded-md border text-sm whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
            noLocationOnly
              ? 'border-emerald-700 bg-emerald-50 text-emerald-900 dark:border-emerald-400/50 dark:bg-emerald-400/[0.1] dark:text-emerald-100'
              : 'border-slate-900/[0.12] dark:border-white/[0.12] text-slate-700 dark:text-theme-text-secondary hover:bg-slate-50 dark:hover:bg-white/[0.04]'
          }`}
        >
          <MapPinOff className="w-4 h-4" aria-hidden="true" />
          {t('portfolio_no_location', {
            count: noLocationCount,
            defaultValue: 'No saved location ({count})',
          })}
        </button>
      )}
    </div>
  );
}
