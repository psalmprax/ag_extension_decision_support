import { MessageSquare, Phone, UserRound } from 'lucide-react';
import { AudioReaderButton } from '@/components/audio/AudioReaderButton';
import { formatNumber } from '@/components/charts/chartFormat';
import { useUnits } from '@/hooks/useUnits';
import { useLanguage } from '@/lib/LanguageContext';
import type { FarmerData } from './mapConstants';

interface FarmerPopupCardProps {
  farmer: FarmerData;
  /** Whether this person may phone farmers (officers, managers, administrators). */
  canCall: boolean;
  /** Whether this person may chat with farmers; others open the farmer's details instead. */
  canChat: boolean;
  onCall: (farmer: FarmerData) => void;
  /** Opens the farmer's chat, or their details for someone who may not chat. */
  onOpen: (farmer: FarmerData) => void;
}

const TILE = 'p-2 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-100 dark:border-white/[0.08]';
const TILE_VALUE = 'text-sm font-medium tabular-nums text-slate-800 dark:text-white mt-0.5';
const ACTION = 'flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-medium transition-all active:scale-95';

/**
 * A farm's card on the map. Everything it says fits inside the card: the map clips what
 * spills past a popup's edge, so it holds no floating info boxes.
 */
export function FarmerPopupCard({ farmer, canCall, canChat, onCall, onOpen }: FarmerPopupCardProps) {
  const { t, language } = useLanguage();
  const units = useUnits();
  const area = units.area(farmer.size);
  const harvest = farmer.lastHarvest != null && Number.isFinite(farmer.lastHarvest) ? formatNumber(farmer.lastHarvest, 1) : null;
  const spoken = [
    t('map_farm_read_aloud', { defaultValue: '{name}, {region}. Main crop: {crop}. Farm area: {area}.', name: farmer.name, region: farmer.region, crop: farmer.crop, area }),
    harvest ? t('map_farm_read_aloud_harvest', { defaultValue: 'Last recorded harvest: {value} tonnes per hectare.', value: harvest }) : '',
  ].filter(Boolean).join(' ');

  return (
    <div className="p-0 overflow-hidden">
      <div className="p-4 bg-emerald-800 text-white">
        <span className="text-xs capitalize bg-white/20 px-2 py-0.5 rounded-md">{farmer.crop}</span>
        <div className="flex items-center justify-between gap-2 mt-2">
          <h3 className="text-base font-medium tracking-tight">{farmer.name}</h3>
          {/* The text is written in the app's language, so the voice speaks that language too,
              even when another audio language is chosen elsewhere. */}
          <AudioReaderButton text={spoken} language={language} size="xs" variant="ghost" className="text-white hover:text-emerald-100 hover:bg-white/20" />
        </div>
        {/* Not a <p>: Leaflet gives paragraphs in a popup a wide margin. */}
        <div className="text-xs opacity-90">{farmer.region}</div>
      </div>

      <div className="p-4 space-y-3 bg-white dark:bg-theme-bg-secondary text-slate-800 dark:text-theme-text-primary">
        <div className={`grid gap-2 text-xxs ${harvest ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <div className={TILE}>
            <div className="text-slate-500">{t('ui_farmer_map_farm_area')}</div>
            <div className={TILE_VALUE}>{area}</div>
          </div>
          {harvest && (
            <div className={TILE}>
              <div className="text-slate-500">{t('map_last_harvest', { defaultValue: 'Last harvest' })}</div>
              <div className={TILE_VALUE}>{harvest} t/ha</div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 pt-1">
          {canCall && farmer.phone && (
            <button
              type="button"
              onClick={() => onCall(farmer)}
              className={`${ACTION} text-white shadow-md bg-emerald-500 hover:bg-emerald-600`}
              aria-label={`${t('action_call')} ${farmer.name}`}
            >
              <Phone className="w-3.5 h-3.5" aria-hidden="true" />
              {t('action_call')}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpen(farmer)}
            className={`${ACTION} bg-slate-100 hover:bg-slate-200 dark:bg-theme-bg-tertiary dark:hover:bg-white/[0.08] text-slate-700 dark:text-theme-text-primary`}
          >
            {canChat ? <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" /> : <UserRound className="w-3.5 h-3.5" aria-hidden="true" />}
            {canChat ? t('action_chat') : t('table_farmer_details')}
          </button>
        </div>
      </div>
    </div>
  );
}
