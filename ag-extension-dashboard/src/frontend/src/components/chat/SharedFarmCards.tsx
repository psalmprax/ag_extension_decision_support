import React from 'react';
import { AlertTriangle, CalendarCheck, CloudSun, MapPin } from 'lucide-react';
import type { SharedAlertCard, SharedConditionsCard, SharedLocationCard, SharedVisitCard } from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { useUnits } from '@/hooks/useUnits';
import { formatDate, formatDayMonth } from '@/lib/appLocale';
import { formatLabel } from '@/lib/formatLabel';
import { visitTypeLabel } from '@/lib/visitType';
import { TranslationNotice } from '@/components/diagnosis/TranslationNotice';
import { LocationMap } from './LocationMap';

/** Card styles shared by every kind of shared item. */
export const CARD = 'mt-1 p-3 rounded-lg space-y-2 bg-white text-slate-800 border border-slate-900/[0.08] dark:bg-theme-bg-primary dark:text-theme-text-secondary dark:border-white/[0.08]';
export const CARD_TITLE = 'flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-theme-text-primary';
const ICON = 'w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400';
const NOTE = 'text-xxs text-slate-600 dark:text-theme-text-muted';

/** A forecast day (YYYY-MM-DD) as "1 Dec", read at midday so no time zone moves it. */
const forecastDay = (date: string | null) => (date ? formatDayMonth(`${date}T12:00:00`) : '');

/** An alert about the farmer, worded from its facts in the reader's language. */
export const AlertCard: React.FC<{ card: SharedAlertCard }> = ({ card }) => {
  const { t } = useLanguage();
  // The place is a name, so it stays as it is; the rest is translated for the reader.
  const translation = useTranslatedTexts([card.crop ?? '', card.disease ?? '', card.condition ?? '', card.headline ?? '']);
  const [crop, disease, condition, headline] = translation.texts;
  const place = card.place ?? '';
  const lines: string[] = [];
  if (card.alertType === 'crop_stress') {
    lines.push(card.field
      ? t('share_card_crop_stress_field', { defaultValue: 'Satellite images show your field “{field}” ({crop}) was less green last month than usual for the time of year.', field: card.field, crop })
      : t('share_card_crop_stress', { defaultValue: 'Satellite images show your {crop} was less green last month than usual for the time of year.', crop }));
    if (card.lessRain) lines.push(t('share_card_less_rain', { defaultValue: 'Rain was also below average that month.' }));
  } else if (card.alertType === 'outbreak') {
    lines.push(t('share_card_outbreak', { defaultValue: 'Checks by farmers in {place} suggest {disease} on {crop}. It is not confirmed yet.', disease, crop, place }));
  } else if (card.alertType === 'weather' || card.alertType === 'harvest_rain') {
    lines.push(card.alertType === 'harvest_rain' && card.harvestDate
      ? t('share_card_harvest_rain', { defaultValue: '{condition} expected on {date}, before your {crop} harvest on {harvest}.', condition, date: forecastDay(card.date), crop, harvest: forecastDay(card.harvestDate) })
      : t('share_card_weather', { defaultValue: '{condition} expected on {date}.', condition, date: forecastDay(card.date) }));
    if (card.rainMm) lines.push(t('share_card_rain', { defaultValue: '{mm} mm rain', mm: card.rainMm }));
  } else {
    lines.push(headline || t('share_card_alert_other', { defaultValue: 'An alert about your farm.' }));
  }
  return (
    <div className={CARD} data-shared="alert">
      <p className={CARD_TITLE}>
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        {t('share_card_alert', { defaultValue: 'Alert, {date}', date: formatDayMonth(card.issuedAt) })}
      </p>
      {lines.map(line => <p key={line} className="text-sm">{line}</p>)}
      <TranslationNotice translation={translation} />
    </div>
  );
};

/** The farmer's field conditions when shared: the next days' forecast and modelled soil readings. */
export const ConditionsCard: React.FC<{ card: SharedConditionsCard }> = ({ card }) => {
  const { t } = useLanguage();
  const units = useUnits();
  const translation = useTranslatedTexts(card.forecast.map(day => day.condition));
  const date = formatDayMonth(card.builtAt);
  const missing = card.forecast.length === 0 || !card.soil;
  return (
    <div className={CARD} data-shared="conditions">
      <p className={CARD_TITLE}>
        <CloudSun className={ICON} aria-hidden="true" />
        {card.place
          ? t('share_card_conditions_place', { defaultValue: 'Field conditions in {place}, {date}', place: card.place, date })
          : t('share_card_conditions', { defaultValue: 'Field conditions, {date}', date })}
      </p>
      {card.forecast.length > 0 && (
        <ul className="space-y-0.5 text-xs">
          {card.forecast.map((day, index) => {
            const parts = [
              translation.texts[index] || day.condition,
              `${units.temp(day.minC)} – ${units.temp(day.maxC)}`,
              day.rainMm ? t('share_card_rain', { defaultValue: '{mm} mm rain', mm: day.rainMm }) : '',
            ].filter(Boolean);
            return (
              <li key={day.date} className="tabular-nums">
                <span className="font-medium text-slate-900 dark:text-theme-text-primary">{forecastDay(day.date)}</span>
                {`: ${parts.join(', ')}`}
              </li>
            );
          })}
        </ul>
      )}
      {card.soil && (card.soil.moisturePct !== null || card.soil.temperatureC !== null) && (
        <>
          <p className="text-xs tabular-nums">
            {t('share_card_soil', {
              defaultValue: 'Soil: {moisture} moisture, {temperature}',
              moisture: card.soil.moisturePct === null ? '—' : `${card.soil.moisturePct}%`,
              temperature: card.soil.temperatureC === null ? '—' : units.temp(card.soil.temperatureC),
            })}
          </p>
          <p className={NOTE}>{t('share_card_soil_modelled', { defaultValue: 'Soil readings are estimates for the farm’s location, not measured on it.' })}</p>
        </>
      )}
      {missing && <p className={NOTE}>{t('share_card_conditions_missing', { defaultValue: 'Some readings were not available.' })}</p>}
      <TranslationNotice translation={translation} />
    </div>
  );
};

/** A visit with the farmer: when, what kind, and where it stands. */
export const VisitShareCard: React.FC<{ card: SharedVisitCard }> = ({ card }) => {
  const { t } = useLanguage();
  const translation = useTranslatedTexts([visitTypeLabel(card.visitType), formatLabel(card.status)]);
  const [kind, status] = translation.texts;
  const when = card.scheduledAt
    ? formatDate(card.scheduledAt, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : t('ui_visit_card_flexible_as_needed');
  return (
    <div className={CARD} data-shared="visit">
      <p className={CARD_TITLE}>
        <CalendarCheck className={ICON} aria-hidden="true" />
        {t('share_card_visit', { defaultValue: 'Farm visit' })}
      </p>
      <p className="text-sm font-medium text-slate-900 dark:text-theme-text-primary tabular-nums">{when}</p>
      <p className="text-xs">{`${kind}, ${status}`}</p>
      {card.followUpDate && (
        <p className="text-xs">{t('share_card_follow_up', { defaultValue: 'Next check: {date}', date: forecastDay(card.followUpDate) })}</p>
      )}
      <TranslationNotice translation={translation} />
    </div>
  );
};

/** A location the sender shared: a small map, its coordinates, how exact it is, and a link to a full map. */
export const LocationCard: React.FC<{ card: SharedLocationCard }> = ({ card }) => {
  const { t } = useLanguage();
  const coordinates = `${card.lat.toFixed(5)}, ${card.lng.toFixed(5)}`;
  const mapUrl = `https://www.openstreetmap.org/?mlat=${card.lat}&mlon=${card.lng}#map=17/${card.lat}/${card.lng}`;
  return (
    <div className={CARD} data-shared="location">
      <p className={CARD_TITLE}>
        <MapPin className={ICON} aria-hidden="true" />
        {t('share_card_location', { defaultValue: 'Shared location' })}
      </p>
      <LocationMap lat={card.lat} lng={card.lng} label={t('share_card_location_map', { defaultValue: 'Map of the shared location, {coordinates}', coordinates })} />
      <p className="text-xs tabular-nums">
        {coordinates}
        {card.accuracyM !== null && `, ${t('share_card_accuracy', { defaultValue: 'within about {m} m', m: card.accuracyM })}`}
      </p>
      <p className="flex items-center justify-between gap-2 text-xs">
        <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 text-emerald-800 dark:text-emerald-300">
          {t('share_card_open_map', { defaultValue: 'Open in maps' })}
        </a>
        <span className={NOTE}>© OpenStreetMap</span>
      </p>
    </div>
  );
};
