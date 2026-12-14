import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppStore } from '@/store/useAppStore';
import { useLanguage } from '@/lib/LanguageContext';
import { appLocale } from '@/lib/appLocale';
import { fetchAdvisoryReviewBacklog, requeueAdvisoryReviews } from '@/api/systemHealthService';
import { StatTile } from '@/components/ui/StatTile';
import { SECONDARY_BUTTON } from '@/components/ui/controlStyles';

function RecoveryControls({ operatorId }: { operatorId: string }) {
  const { t } = useLanguage();
  const client = useQueryClient();
  const queryKey = ['advisory-review-backlog', operatorId];
  const status = useQuery({
    queryKey, queryFn: fetchAdvisoryReviewBacklog, retry: false, gcTime: 0,
    refetchInterval: 60_000, refetchOnMount: 'always',
  });
  const recovery = useMutation({
    mutationFn: requeueAdvisoryReviews, retry: false,
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  // An unsuccessful refresh must not leave stale controls enabled.
  const data = status.isError ? undefined : status.data;
  const eligible = data ? Math.max(0, data.dead_letters - data.exhausted) : 0;
  return (
    <section aria-labelledby="advisory-recovery-title" className="bg-white dark:bg-white/[0.03] border border-slate-900/[0.08] dark:border-white/[0.08] rounded-lg p-6 space-y-4">
      <h3 id="advisory-recovery-title" className="text-sm font-medium">{t('advisory_recovery_title', { defaultValue: 'Advisory review recovery' })}</h3>
      <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('advisory_recovery_description', { defaultValue: 'Monitor review delivery. Each recovery request requeues up to 20 eligible failed reviews; exhausted reviews require investigation.' })}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={SECONDARY_BUTTON} disabled={status.isFetching || recovery.isPending} onClick={() => void status.refetch()}>{t('advisory_recovery_refresh', { defaultValue: 'Refresh review backlog' })}</button>
        <button type="button" className={SECONDARY_BUTTON} disabled={!eligible || status.isFetching || recovery.isPending} onClick={() => recovery.mutate()}>{t('advisory_recovery_retry', { defaultValue: 'Requeue failed reviews' })}</button>
      </div>
      {status.isPending && <p role="status">{t('advisory_recovery_loading', { defaultValue: 'Loading review backlog…' })}</p>}
      {status.isError && <p role="alert">{t('advisory_recovery_load_error', { defaultValue: 'Review backlog unavailable. Refresh before attempting recovery.' })}</p>}
      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatTile label={t('advisory_recovery_pending', { defaultValue: 'Pending reviews' })} value={data.pending} className="p-4" />
            <StatTile label={t('advisory_recovery_due', { defaultValue: 'Due for delivery' })} value={data.due} className="p-4" />
            <StatTile label={t('advisory_recovery_dead', { defaultValue: 'Failed reviews' })} value={data.dead_letters} className="p-4" />
            <StatTile label={t('advisory_recovery_exhausted', { defaultValue: 'Recovery exhausted' })} value={data.exhausted} className="p-4" />
          </div>
          <p className="text-xs">{data.oldest_pending_at
            ? t('advisory_recovery_oldest', { defaultValue: 'Oldest pending: {date}', date: new Date(data.oldest_pending_at).toLocaleString(appLocale()) })
            : t('advisory_recovery_no_pending', { defaultValue: 'No pending review delivery.' })}</p>
        </>
      )}
      {recovery.data && <p role="status">{t('advisory_recovery_requeued', { defaultValue: 'Requeued {count} reviews. Delivery is not yet confirmed.', count: recovery.data.requeued })}</p>}
      {recovery.isError && <p role="alert">{t('advisory_recovery_uncertain', { defaultValue: 'Recovery could not be confirmed. Refresh the backlog before trying again.' })}</p>}
    </section>
  );
}

/** UI visibility is not authorization: the API independently checks the current database principal. */
export function AdvisoryReviewRecoveryPanel() {
  const operatorId = useAppStore(state => state.user?.role === 'admin' && state.user.isSystemAdmin === true
    && !state.user.isDemo && !state.isDemo ? state.user.id : null);
  return operatorId ? <RecoveryControls key={operatorId} operatorId={operatorId} /> : null;
}
