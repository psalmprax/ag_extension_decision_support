import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import { getApiErrorMessage } from '@/lib/apiError';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { checkLabel, stepLabel } from './caseLabels';
import {
  OBSERVATION_KINDS, STEP_KINDS, addStep, caseWithSteps, closeWithoutOutcome, nextChecks,
  type CaseEvent, type DecisionCase, type NextCheck, type ObservationKind, type StepKind,
} from './decisionCasesApi';

const when = (iso: string) => new Date(iso).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' });
const LABEL = 'block text-xs text-slate-600 dark:text-theme-text-muted mb-1';

/** One case: what happened, in order and unchangeable; what to check next; and the next step. */
export function DecisionCaseDetail({ caseId, onChanged }: { caseId: string; onChanged: () => void }) {
  const { t } = useLanguage();
  const [item, setItem] = useState<{ case: DecisionCase; events: CaseEvent[] } | null>(null);
  const [checks, setChecks] = useState<NextCheck[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [kind, setKind] = useState<StepKind>('observation');
  const [observationKind, setObservationKind] = useState<ObservationKind>('field_photo');
  const [summary, setSummary] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const loaded = await caseWithSteps(caseId);
      if (request !== latest.current) return;
      setItem(loaded);
      setFailed(null);
      // What to check next is a guide: the case shows without it, and a closed case does not need it.
      const open = !['closed', 'abandoned'].includes(loaded.case.status);
      const next = open ? await nextChecks(caseId).catch(() => [] as NextCheck[]) : [];
      if (request === latest.current) setChecks(next);
    } catch (error) {
      if (request === latest.current) setFailed(getApiErrorMessage(error, t('decision_case_load_failed', { defaultValue: 'The case could not be loaded.' })));
    }
  }, [caseId, t]);
  useEffect(() => { void load(); }, [load]);

  const save = async (action: () => Promise<void>, after: () => void) => {
    setSaving(true);
    try {
      await action();
      after();
      await load();
      onChanged();
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('decision_case_save_failed', { defaultValue: 'That could not be saved. Try again.' })));
    } finally {
      setSaving(false);
    }
  };

  if (failed) return <p className="text-xs text-rose-700 dark:text-rose-400" role="alert">{failed}</p>;
  if (!item) return <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('decision_case_loading', { defaultValue: 'Loading the case…' })}</p>;
  const open = !['closed', 'abandoned'].includes(item.case.status);

  return (
    <div className="space-y-4 pt-2">
      <div>
        <h5 className="text-xs font-medium text-slate-900 dark:text-theme-text-primary mb-1">{t('decision_case_timeline', { defaultValue: 'What happened' })}</h5>
        <ol className="space-y-1.5" aria-label={t('decision_case_timeline', { defaultValue: 'What happened' })}>
          {item.events.map(event => (
            <li key={event.id} className="text-xs text-slate-700 dark:text-theme-text-secondary">
              <span className="font-medium text-slate-900 dark:text-theme-text-primary">{stepLabel(event.kind, t)}</span>
              {' '}<span className="text-slate-500 dark:text-theme-text-muted">{when(event.created_at)}</span>
              <p className="whitespace-pre-line">{event.summary}</p>
            </li>
          ))}
        </ol>
      </div>

      {open && checks.length > 0 && (
        <div>
          <h5 className="text-xs font-medium text-slate-900 dark:text-theme-text-primary">{t('decision_case_next_checks', { defaultValue: 'What to check next' })}</h5>
          <p className="text-xs text-slate-500 dark:text-theme-text-muted mb-1">{t('decision_case_next_checks_note', { defaultValue: 'Ordered by how much each check would tell you. A guide, not a probability.' })}</p>
          <ul className="space-y-1" aria-label={t('decision_case_next_checks', { defaultValue: 'What to check next' })}>
            {checks.map(check => (
              <li key={check.kind} className="text-xs text-slate-700 dark:text-theme-text-secondary">
                <span className="font-medium text-slate-900 dark:text-theme-text-primary">{checkLabel(check.kind, t, check).title}</span>
                {checkLabel(check.kind, t, check).request && `: ${checkLabel(check.kind, t, check).request}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {open ? (
        <>
          <form
            aria-label={t('decision_case_add_step', { defaultValue: 'Add a step' })}
            className="space-y-2"
            onSubmit={event => {
              event.preventDefault();
              void save(() => addStep(caseId, { kind, summary: summary.trim(), observationKind }), () => setSummary(''));
            }}
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {/* Labels point at their control (htmlFor) rather than wrapping it, so the control's name is the label alone. */}
              <div className="text-xs">
                <label htmlFor={`${caseId}-kind`} className={LABEL}>{t('decision_case_step_kind', { defaultValue: 'Step' })}</label>
                <Select id={`${caseId}-kind`} size="sm" value={kind} onChange={event => setKind(event.target.value as StepKind)}
                  options={STEP_KINDS.map(option => ({ value: option, label: stepLabel(option, t) }))} />
              </div>
              {kind === 'observation' && (
                <div className="text-xs">
                  <label htmlFor={`${caseId}-checked`} className={LABEL}>{t('decision_case_checked', { defaultValue: 'What was checked' })}</label>
                  <Select id={`${caseId}-checked`} size="sm" value={observationKind} onChange={event => setObservationKind(event.target.value as ObservationKind)}
                    options={OBSERVATION_KINDS.map(option => ({ value: option, label: checkLabel(option, t).title }))} />
                </div>
              )}
            </div>
            <div className="text-xs">
              <label htmlFor={`${caseId}-summary`} className={LABEL}>{t('decision_case_step_summary', { defaultValue: 'What you found or did' })}</label>
              <Textarea id={`${caseId}-summary`} rows={2} maxLength={500} value={summary} onChange={event => setSummary(event.target.value)} required />
            </div>
            <Button type="submit" size="sm" disabled={saving || !summary.trim()}>{t('decision_case_save_step', { defaultValue: 'Save step' })}</Button>
          </form>

          <form
            aria-label={t('decision_case_close', { defaultValue: 'Close without an outcome' })}
            className="flex flex-col sm:flex-row sm:items-end gap-2 pt-2 border-t border-slate-900/[0.06] dark:border-white/[0.06]"
            onSubmit={event => {
              event.preventDefault();
              void save(() => closeWithoutOutcome(caseId, reason.trim()), () => setReason(''));
            }}
          >
            <div className="flex-1 text-xs">
              <label htmlFor={`${caseId}-close-reason`} className={LABEL}>{t('decision_case_close_reason', { defaultValue: 'Why it is closed without an outcome' })}</label>
              <Textarea id={`${caseId}-close-reason`} rows={1} minLength={3} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} required />
            </div>
            <Button type="submit" size="sm" variant="secondary" disabled={saving || reason.trim().length < 3}>
              {t('decision_case_close', { defaultValue: 'Close without an outcome' })}
            </Button>
          </form>
        </>
      ) : (
        <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('decision_case_closed_note', { defaultValue: 'This case is closed. Its steps are kept as they were.' })}</p>
      )}
    </div>
  );
}
