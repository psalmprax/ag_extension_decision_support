import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { CardHeading } from '@/components/ui/CardHeading';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import type { DataSource, RightsRecord } from './dataSourcesApi';
import { RecordRightsForm } from './RecordRightsForm';
import { recordStatus, scaleLabel, sourceUseLabel } from './sourceLabels';

const CARD = 'bg-white dark:bg-theme-bg-secondary border border-slate-900/[0.08] dark:border-white/[0.08] rounded-lg p-5 space-y-4';
const TEXT = 'text-sm text-slate-700 dark:text-theme-text-secondary';
const day = (iso: string) => new Date(iso).toLocaleDateString(appLocale(), { dateStyle: 'medium' });

/** What the platform may do with one source now, why, and the rights recorded for it. */
export function SourceCard({ source, saving, onRecord, onRevoke }: {
  source: DataSource;
  saving: boolean;
  onRecord: (record: RightsRecord) => Promise<boolean>;
  onRevoke: (sourceId: string) => void;
}) {
  const { t } = useLanguage();
  const [recording, setRecording] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const headingId = `source-${source.id}`;
  const latest = source.latest;
  const inForce = latest?.status === 'active' && !(latest.expiresAt && new Date(latest.expiresAt).getTime() <= Date.now());

  return (
    <section className={CARD} aria-labelledby={headingId}>
      <CardHeading
        id={headingId}
        title={source.name}
        subtitle={<>
          {source.licence} ·{' '}
          <a className="underline underline-offset-2" href={source.licenceUrl} target="_blank" rel="noopener noreferrer">
            {t('data_source_licence_terms', { defaultValue: 'licence terms' })}
          </a>
        </>}
      />
      <ul className="grid gap-1 sm:grid-cols-2" aria-label={t('data_source_uses_now', { defaultValue: 'What it may be used for now' })}>
        {source.uses.map(item => (
          <li key={item.use} className={`flex items-start gap-2 ${TEXT}`} title={item.reason}>
            {item.allowed
              ? <Check className="w-4 h-4 mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              : <X className="w-4 h-4 mt-0.5 shrink-0 text-slate-500 dark:text-theme-text-muted" aria-hidden="true" />}
            <span>
              {sourceUseLabel(item.use, t)}:{' '}
              <span className="font-medium">{item.allowed
                ? t('data_source_allowed', { defaultValue: 'allowed' })
                : t('data_source_not_allowed', { defaultValue: 'not allowed' })}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className={TEXT}>
        {t('data_source_max_scale_now', { defaultValue: 'Largest area it may inform: {scale}.', scale: scaleLabel(source.maximumDecisionScale, t) })}
      </p>
      {latest ? (
        <p className={TEXT}>
          {t('data_source_latest', {
            defaultValue: 'Recorded rights: {version}, reviewed {date}. {status}.',
            version: latest.productVersion, date: day(latest.reviewedAt), status: recordStatus(latest, t),
          })}
          {latest.expiresAt && ` ${t('data_source_ends', { defaultValue: 'Ends {date}.', date: day(latest.expiresAt) })}`}
        </p>
      ) : (
        <p className={TEXT}>{t('data_source_no_record', { defaultValue: 'No rights recorded here yet: the built-in terms apply.' })}</p>
      )}
      {recording ? (
        <RecordRightsForm
          source={source}
          saving={saving}
          onCancel={() => setRecording(false)}
          onSubmit={record => { void onRecord(record).then(saved => { if (saved) setRecording(false); }); }}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setRecording(true)}>
            {t('data_source_record', { defaultValue: 'Record rights' })}
          </Button>
          {inForce && !confirmRevoke && (
            <Button size="sm" variant="secondary" onClick={() => setConfirmRevoke(true)}>
              {t('data_source_revoke', { defaultValue: 'Revoke' })}
            </Button>
          )}
          {inForce && confirmRevoke && (
            <>
              <span className={TEXT}>{t('data_source_revoke_confirm', { defaultValue: 'This stops every use of this source, including those its built-in terms allowed, until a new version is recorded.' })}</span>
              <Button size="sm" variant="danger" disabled={saving} onClick={() => { setConfirmRevoke(false); onRevoke(source.id); }}>
                {t('data_source_revoke_yes', { defaultValue: 'Revoke rights' })}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setConfirmRevoke(false)}>
                {t('common_cancel', { defaultValue: 'Cancel' })}
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
