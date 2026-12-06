import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { updateFarmer } from '@/api/farmerService';
import { GpsError, requestGpsFix } from '@/lib/geo';
import { farmerCoordinates, parseCoordinates } from '@/lib/farmerLocation';
import { useLanguage } from '@/lib/LanguageContext';
import { Button } from '@/components/ui/Button';
import { Input, InputLabel } from '@/components/ui/Input';
import type { Farmer } from '@/types/dashboard';

type Place = { lat: number; lng: number };

/** A device position less exact than this (metres) is not used to mark a farm. */
const MAX_ACCURACY_M = 100;

/**
 * Where the farm is, which puts it on the farm map: from this device's GPS (standing on the farm),
 * or typed in (from the office). The farm map's "No saved location" link leads here.
 */
export function FarmLocationSection({
  farmer,
  radiusClass,
}: {
  farmer: Farmer;
  radiusClass: string;
}) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [place, setPlace] = useState<Place | null>(() => farmerCoordinates(farmer));
  const [typing, setTyping] = useState(false);
  const [latText, setLatText] = useState('');
  const [lngText, setLngText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const saving = useRef(false);

  // A newer record for this farmer (a refetch, an edit elsewhere) shows its saved location, unless
  // a save from here is under way. Only the position fields count, so other edits keep this state.
  const { latitude, longitude, locationLat, locationLng } = farmer;
  useEffect(() => {
    if (!saving.current)
      setPlace(farmerCoordinates({ latitude, longitude, locationLat, locationLng }));
  }, [latitude, longitude, locationLat, locationLng]);

  const save = async (next: Place) => {
    saving.current = true;
    try {
      const result = await updateFarmer(farmer.id, {
        locationLat: next.lat,
        locationLng: next.lng,
      });
      if (!result.success) throw new Error('not saved');
      setPlace(next);
      setTyping(false);
      setNotice({
        text: t('farm_location_saved', {
          defaultValue: 'Location saved. The farm is on the farm map.',
        }),
        failed: false,
      });
      // The Farmers list and the map read farmers from the server: show the new location there too.
      await queryClient.invalidateQueries({ queryKey: ['farmers'] });
    } catch {
      setNotice({
        text: t('farm_location_failed', {
          defaultValue: 'Could not save the location. Check the connection and try again.',
        }),
        failed: true,
      });
    } finally {
      saving.current = false;
    }
  };

  const useDevice = async () => {
    setBusy(true);
    setNotice({
      text: t('farm_location_locating', { defaultValue: 'Finding this device’s location…' }),
      failed: false,
    });
    try {
      // A fresh fix: one cached from a minute ago (in the car, at the office) would mark the wrong place.
      const fix = await requestGpsFix(15000, 0);
      const rough = roughFix(fix.accuracyM);
      if (rough) setNotice({ text: rough, failed: true });
      else await save({ lat: fix.latitude, lng: fix.longitude });
    } catch (error) {
      setNotice({ text: gpsFailure(error), failed: true });
    } finally {
      setBusy(false);
    }
  };

  /** Why this fix is too rough to mark a farm (an office's Wi-Fi position, say), or null when it will do. */
  const roughFix = (accuracyM: number | null): string | null => {
    if (accuracyM === null) {
      return t('farm_location_accuracy_unknown', {
        defaultValue:
          'This device did not say how exact its position is. Stand on the farm with location turned on, or enter the coordinates.',
      });
    }
    if (accuracyM <= MAX_ACCURACY_M) return null;
    return t('farm_location_too_rough', {
      metres: Math.round(accuracyM),
      defaultValue:
        'This device’s position is only exact to about {metres} m, too rough for a farm. Stand on the farm with location turned on, or enter the coordinates.',
    });
  };

  const gpsFailure = (error: unknown): string => {
    if (!(error instanceof GpsError)) {
      return t('farm_location_failed', {
        defaultValue: 'Could not save the location. Check the connection and try again.',
      });
    }
    if (error.kind === 'denied') {
      return t('farm_location_gps_denied', {
        defaultValue:
          'Location is turned off for this site. Allow it in the browser settings, or enter the coordinates.',
      });
    }
    if (error.kind === 'unavailable') {
      return t('farm_location_gps_unavailable', {
        defaultValue: 'This device cannot give its location. Enter the coordinates instead.',
      });
    }
    return t('farm_location_gps_unreadable', {
      defaultValue:
        'Could not read this device’s position. Try again outdoors, or enter the coordinates.',
    });
  };

  const saveTyped = async (event: React.FormEvent) => {
    event.preventDefault();
    const next = parseCoordinates(latText, lngText);
    if (!next) {
      setNotice({
        text: t('farm_location_invalid', {
          defaultValue: 'Enter a latitude from -90 to 90 and a longitude from -180 to 180.',
        }),
        failed: true,
      });
      return;
    }
    setBusy(true);
    await save(next);
    setBusy(false);
  };

  return (
    <section
      className={`p-6 ${radiusClass} border shadow-sm bg-theme-bg-card dark:bg-theme-bg-tertiary/80 border-gray-100 dark:border-white/[0.12]`}
    >
      <h3 className="text-xs font-medium mb-3 flex items-center gap-2 text-slate-600 dark:text-theme-text-muted">
        <MapPin className="w-4 h-4 text-emerald-600" aria-hidden="true" />
        {t('farm_location_title', { defaultValue: 'Farm location' })}
      </h3>
      <p className="text-sm text-slate-800 dark:text-theme-text-primary">
        {place
          ? `${place.lat.toFixed(5)}, ${place.lng.toFixed(5)}`
          : t('farm_location_none', {
              defaultValue: 'No saved location, so this farm is not on the farm map.',
            })}
      </p>
      {typing ? (
        <form onSubmit={saveTyped} className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <InputLabel htmlFor={`lat-${farmer.id}`}>
              {t('latitude', { defaultValue: 'Latitude' })}
            </InputLabel>
            <Input
              id={`lat-${farmer.id}`}
              inputMode="decimal"
              value={latText}
              onChange={e => setLatText(e.target.value)}
              placeholder="-0.28330"
            />
          </div>
          <div>
            <InputLabel htmlFor={`lng-${farmer.id}`}>
              {t('longitude', { defaultValue: 'Longitude' })}
            </InputLabel>
            <Input
              id={`lng-${farmer.id}`}
              inputMode="decimal"
              value={lngText}
              onChange={e => setLngText(e.target.value)}
              placeholder="36.06670"
            />
          </div>
          <div className="col-span-2 flex gap-2">
            <Button type="submit" size="sm" loading={busy} disabled={busy}>
              {t('farm_location_save', { defaultValue: 'Save location' })}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setTyping(false);
                setNotice(null);
              }}
            >
              {t('common_cancel', { defaultValue: 'Cancel' })}
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={useDevice} disabled={busy}>
            {t('farm_location_use_device', { defaultValue: 'Use this device’s location' })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setTyping(true);
              setNotice(null);
            }}
            disabled={busy}
          >
            {t('farm_location_enter', { defaultValue: 'Enter coordinates' })}
          </Button>
        </div>
      )}
      <p
        role="status"
        aria-live="polite"
        className={`mt-2 text-xs ${notice?.failed ? 'text-red-700 dark:text-red-400' : 'text-slate-600 dark:text-theme-text-secondary'}`}
      >
        {notice?.text}
      </p>
    </section>
  );
}
