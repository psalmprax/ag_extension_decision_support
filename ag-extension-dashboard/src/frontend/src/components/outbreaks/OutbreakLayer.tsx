import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { CircleMarker, Popup } from 'react-leaflet';
import { Biohazard } from 'lucide-react';
import { outbreakService, OutbreakCluster } from '@/api/efficacyService';
import { useLanguage } from '@/lib/LanguageContext';
import { cn } from '@/lib/cn';
import { MAP_CONTROL } from '@/components/map/MapCornerControls';

/**
 * Outbreak layer for FarmerMap: k-anonymized disease clusters from field reports, as scaled
 * circles at their district centroid. Clusters below the backend k-anonymity floor are never
 * returned, so nothing here is identifiable. It shows where reports are, not where a disease
 * will spread: no spread model here has a source.
 */
export function OutbreakLayer() {
  const { t } = useLanguage();
  const [enabled, setEnabled] = useState(false);
  const control = useRef<HTMLDivElement | null>(null);
  const label = t('ui_outbreak_layer_outbreaks');

  // A tap on the button is not a tap on the map.
  useEffect(() => {
    if (!control.current) return;
    L.DomEvent.disableClickPropagation(control.current);
    L.DomEvent.disableScrollPropagation(control.current);
  }, []);

  const { data } = useQuery({
    queryKey: ['outbreak-clusters'],
    queryFn: () => outbreakService.getClusters({ days: 14 }),
    enabled,
    refetchInterval: 10 * 60 * 1000,
  });

  return (
    <>
      {/* A map control on the second row at the start edge, as the layer switcher is at the end
          edge: it had no place of its own and sat under the find-me and search buttons, in white
          text meant for a dark map. On phones the icon alone, so it never meets the switcher. */}
      <div className="leaflet-top leaflet-left" style={{ marginTop: '56px', marginLeft: '12px' }}>
        <div ref={control} className="leaflet-control !m-0">
          <button
            type="button"
            onClick={() => setEnabled(prev => !prev)}
            aria-pressed={enabled}
            aria-label={label}
            title={label}
            className={cn(MAP_CONTROL, enabled && 'bg-red-50 text-red-800 border-red-300 dark:bg-red-500/20 dark:text-red-200 dark:border-red-500/40')}
          >
            <Biohazard className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{label}</span>
          </button>
        </div>
      </div>
      {enabled && (data || [])
        .filter((c: OutbreakCluster) => c.centroid)
        .map(c => (
          <CircleMarker
            key={`${c.district}-${c.diseaseLabel}`}
            center={[c.centroid!.lat, c.centroid!.lng]}
            radius={Math.min(6 + Math.sqrt(c.caseCount) * 3, 24)}
            pathOptions={{
              color: c.alert ? '#ef4444' : '#f59e0b',
              fillColor: c.alert ? '#ef4444' : '#f59e0b',
              fillOpacity: 0.35,
              weight: 2,
            }}
          >
            <Popup>
              <div className="text-xs space-y-1 min-w-[200px]">
                <p className="font-medium capitalize text-slate-100">
                  {c.diseaseLabel.replace(/_/g, ' ')} — {c.crop}
                </p>
                <p className="text-slate-300 text-[11px]">
                  {t('ui_outbreak_layer_cases_farms', { caseCount: c.caseCount, distinctFarmers: c.distinctFarmers, district: c.district })}
                </p>
                <p className="text-gray-400 text-[10px]">
                  {t('ui_outbreak_layer_last_14_days_anonymized_k_3')}{c.differentialPrivacyApplied ? ', ε=1.0 DP' : ''})
                </p>
              </div>
            </Popup>
          </CircleMarker>
        ))}
    </>
  );
}
