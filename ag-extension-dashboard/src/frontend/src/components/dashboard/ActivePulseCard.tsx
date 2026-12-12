import React from 'react';
import { Loader2 } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { useSystemHealth } from '@/hooks/useSystemHealth';
import { CardHeading } from '@/components/ui/CardHeading';
import { formatLabel } from '@/lib/formatLabel';

/** The administrator's dashboard card: whether the database and cache are up, and for how long. */
export const ActivePulseCard: React.FC<{ cardClass: string; isLoading: boolean }> = ({ cardClass, isLoading }) => {
  const { t } = useLanguage();
  const { data: health, isLoading: hl, isError } = useSystemHealth();

  // A failed /health call must not spin forever: surface an honest degraded
  // state; refetchInterval keeps retrying automatically.
  const showLoading = isLoading || hl || (!health && !isError);
  const dbConnected = health?.services?.database === 'connected';
  const cacheConnected = health?.services?.cache === 'connected';
  const uptime = health?.uptime ? formatPulseUptime(health.uptime) : null;

  return (
    <div className={`${cardClass} p-4 sm:p-6`}>
      <CardHeading
        className="mb-4 sm:mb-6"
        icon={<span className={`w-2 h-2 rounded-full ${health?.status?.startsWith('healthy') ? 'bg-emerald-400' : 'bg-amber-400'}`} aria-hidden="true" />}
        title={t('dashboard_active_pulse', { defaultValue: 'System health' })}
      />
      <div className="space-y-3 sm:space-y-4">
        {isError ? (
          <div className="flex items-center justify-center py-6">
            <p className="text-xs text-slate-500">
              {t('dashboard_pulse_unavailable', { defaultValue: 'Health status unavailable — retrying' })}
            </p>
          </div>
        ) : showLoading ? (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="w-5 h-5 animate-spin text-primary-400" />
          </div>
        ) : (
          <>
            {[
              {
                label: t('dashboard_database', { defaultValue: 'Database' }),
                status: dbConnected ? t('dashboard_connected', { defaultValue: 'Connected' }) : t('dashboard_disconnected', { defaultValue: 'Disconnected' }),
                ok: dbConnected,
              },
              {
                label: t('dashboard_redis_cache', { defaultValue: 'Redis cache' }),
                status: cacheConnected ? t('dashboard_connected', { defaultValue: 'Connected' }) : t('dashboard_disconnected', { defaultValue: 'Disconnected' }),
                ok: cacheConnected,
              },
              {
                label: t('dashboard_uptime', { defaultValue: 'Uptime' }),
                status: uptime || t('dashboard_unknown', { defaultValue: 'Unknown' }),
                ok: !!uptime,
              },
            ].map((item, i) => (
              <div
                key={i}
                className="flex justify-between items-center border-b border-white/5 pb-2.5 sm:pb-3 last:border-0 last:pb-0"
              >
                <div>
                  <p className="text-xs font-medium text-gray-900 dark:text-white">
                    {item.label}
                  </p>
                  <p className="text-xxs text-slate-500">{health?.environment || ''}</p>
                </div>
                <span className={`text-xxs font-medium  ${item.ok ? 'text-emerald-400' : 'text-amber-400'}`}>{formatLabel(item.status)}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};

function formatPulseUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
