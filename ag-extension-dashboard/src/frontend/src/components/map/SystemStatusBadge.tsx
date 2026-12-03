import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { healthCheckNotRunning, systemStatus, useSystemHealth, type SystemStatus } from '@/hooks/useSystemHealth';
import { useLanguage } from '@/lib/LanguageContext';

const DOT: Record<SystemStatus, string> = {
  online: 'bg-emerald-500',
  degraded: 'bg-amber-400',
  checking: 'bg-slate-400',
  unavailable: 'bg-slate-400',
  offline: 'bg-amber-400',
  down: 'bg-red-500',
};

const LABEL: Record<SystemStatus, [key: string, english: string]> = {
  online: ['map_status_online', 'System online'],
  degraded: ['map_status_degraded', 'Some services unavailable'],
  checking: ['map_status_checking', 'Checking status'],
  unavailable: ['map_status_unavailable', 'Status unavailable'],
  offline: ['map_status_offline', "You're offline"],
  down: ['map_status_down', 'Server not responding'],
};

interface SystemStatusBadgeProps {
  className: string;
  style: React.CSSProperties;
  labelClassName: string;
}

/** The system's real state under the expanded map, from the shared health check and the browser. */
export function SystemStatusBadge({ className, style, labelClassName }: SystemStatusBadgeProps) {
  const { t } = useLanguage();
  const browserOnline = useOnlineStatus();
  const health = useSystemHealth();
  const status = systemStatus({ browserOnline, isError: health.isError, notRunning: healthCheckNotRunning(health), health: health.data });
  const [key, english] = LABEL[status];
  return (
    <div role="status" aria-live="polite" data-status={status} className={className} style={style}>
      <span className={`w-2 h-2 rounded-full ${DOT[status]}`} aria-hidden="true" />
      <span className={labelClassName}>{t(key, { defaultValue: english })}</span>
    </div>
  );
}
