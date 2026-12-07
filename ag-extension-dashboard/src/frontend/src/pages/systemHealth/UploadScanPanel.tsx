import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { appLocale } from '@/lib/appLocale';
import { fetchUploadScanSummary, rescanWaitingUploads, type UploadRescanResult, type UploadScanSummary } from '@/api/systemHealthService';
import { useLanguage } from '@/lib/LanguageContext';
import { getApiErrorMessage } from '@/lib/apiError';
import { StatTile } from '@/components/ui/StatTile';
import { formatNumber } from '@/components/charts/chartFormat';
import { SECONDARY_BUTTON } from '@/components/ui/controlStyles';

const when = (iso: string) => new Date(iso).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Uploads accepted while the virus scanner was unreachable wait here until it answers again;
 * any found infected afterwards are quarantined and no longer served.
 */
function ScanOutcome({ result }: { result: UploadRescanResult }) {
  const { t } = useLanguage();
  return (
    <p className="text-sm text-slate-700 dark:text-theme-text-secondary" role="status">
      {result.scannerUnavailable
        ? t('upload_scan_now_unavailable', { defaultValue: 'The scanner did not answer, so nothing was scanned. Try again once it is back.' })
        : t('upload_scan_now_done', {
          defaultValue: 'Scanned: {scanned}. Found infected: {infected}. Could not scan: {failed}.',
          scanned: formatNumber(result.scanned, 0), infected: formatNumber(result.infected, 0), failed: formatNumber(result.failed, 0),
        })}
    </p>
  );
}

/** The uploads an administrator should look at, newest first, and why. */
function AttentionList({ items }: { items: UploadScanSummary['attention'] }) {
  const { t } = useLanguage();
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{t('upload_scan_attention_title', { defaultValue: 'Uploads to look at' })}</h4>
      <ul className="divide-y divide-slate-900/[0.06] dark:divide-white/[0.06] rounded-md border border-slate-900/[0.08] dark:border-white/[0.08]">
        {items.map(item => (
          <li key={item.id} className="p-3 space-y-0.5">
            <p className="text-sm text-slate-900 dark:text-theme-text-primary break-all">{item.name}</p>
            <p className="text-xs text-slate-600 dark:text-theme-text-muted">
              {t('upload_scan_uploaded_by', { defaultValue: 'Uploaded by {owner} on {date}.', owner: item.owner, date: when(item.uploadedAt) })}{' '}
              {item.scanStatus === 'infected' && t('upload_scan_reason_infected', { defaultValue: 'Found infected ({signature}) and removed.', signature: item.detail ?? '—' })}
              {item.scanStatus === 'infected_unremoved' && t('upload_scan_reason_unremoved', { defaultValue: 'Found infected ({signature}), but its file could not be removed from storage. Remove it by hand.', signature: item.detail ?? '—' })}
              {item.scanStatus === 'scan_failed' && t('upload_scan_reason_failed', { defaultValue: 'The scanner could not check it ({detail}). Open it only if you trust who sent it.', detail: item.detail ?? '—' })}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const UploadScanPanel: React.FC = () => {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['upload-scan-summary'], queryFn: fetchUploadScanSummary, refetchInterval: 60_000 });
  const scan = useMutation({
    mutationFn: rescanWaitingUploads,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['upload-scan-summary'] }),
  });

  return (
    <section aria-labelledby="upload-scan-title" className="bg-white dark:bg-white/[0.03] border border-slate-900/[0.08] dark:border-white/[0.08] rounded-lg p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 id="upload-scan-title" className="text-sm font-medium text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-slate-500" aria-hidden="true" />
            {t('upload_scan_title', { defaultValue: 'Virus scan of uploads' })}
          </h3>
          <p className="text-xs text-slate-600 dark:text-theme-text-muted max-w-prose">
            {t('upload_scan_explainer', { defaultValue: 'Uploads accepted while the virus scanner was unreachable are scanned when it answers again.' })}
          </p>
        </div>
        {data?.scannerConfigured && data.awaitingScan > 0 && (
          <button type="button" onClick={() => scan.mutate()} disabled={scan.isPending} className={SECONDARY_BUTTON}>
            {scan.isPending ? t('upload_scan_now_running', { defaultValue: 'Scanning…' }) : t('upload_scan_now', { defaultValue: 'Scan waiting uploads now' })}
          </button>
        )}
      </div>

      {scan.data && <ScanOutcome result={scan.data} />}
      {scan.error && <p className="text-sm text-red-800 dark:text-red-200" role="alert">{getApiErrorMessage(scan.error, t('upload_scan_now_failed', { defaultValue: 'The scan could not run. Try again.' }))}</p>}

      {error && <p className="text-sm text-red-800 dark:text-red-200" role="alert">{getApiErrorMessage(error, t('upload_scan_failed', { defaultValue: 'The upload scan status could not be loaded.' }))}</p>}

      {data && (
        <div className="space-y-3">
          {!data.scannerConfigured && (
            <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-200" role="status">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              {t('upload_scan_not_configured', { defaultValue: 'No virus scanner is set up, so uploads are stored without a scan.' })}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <StatTile label={t('upload_scan_waiting', { defaultValue: 'Waiting for a scan' })} value={formatNumber(data.awaitingScan, 0)} className="p-4" />
            <StatTile label={t('upload_scan_quarantined', { defaultValue: 'Found infected' })} value={formatNumber(data.quarantined, 0)} className="p-4" />
          </div>
          <p className="text-xs text-slate-600 dark:text-theme-text-muted">
            {data.oldestAwaitingAt
              ? t('upload_scan_oldest', { defaultValue: 'Oldest waiting since {date}.', date: when(data.oldestAwaitingAt) })
              : t('upload_scan_none_waiting', { defaultValue: 'No upload is waiting for a scan.' })}
          </p>
          {data.scanFailed > 0 && (
            <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-200" role="status">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              {t('upload_scan_failed_note', { defaultValue: '{count} uploads could not be scanned after several attempts, for example because they are too large for the scanner. They are listed below.', count: formatNumber(data.scanFailed, 0) })}
            </p>
          )}
          {data.attention.length > 0 && <AttentionList items={data.attention} />}
          {data.quarantined > 0 && (
            <p className="flex items-start gap-2 text-sm text-red-800 dark:text-red-200" role="alert">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              {t('upload_scan_quarantined_note', { defaultValue: '{count} uploads were found infected after they were accepted. They were removed and are no longer shown or served.', count: formatNumber(data.quarantined, 0) })}
            </p>
          )}
        </div>
      )}
    </section>
  );
};
