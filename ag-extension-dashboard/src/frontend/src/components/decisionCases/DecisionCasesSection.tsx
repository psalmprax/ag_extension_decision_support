import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import { getApiErrorMessage } from '@/lib/apiError';
import { useAppStore } from '@/store/useAppStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { DecisionCaseDetail } from './DecisionCaseDetail';
import { statusLabel } from './caseLabels';
import { casesForFarmer, openCase, type DecisionCase } from './decisionCasesApi';

const when = (iso: string) => new Date(iso).toLocaleDateString(appLocale(), { dateStyle: 'medium' });

/**
 * A farmer's problem cases: one problem followed from the first report, through the checks and
 * advice, to how it ended. Shown to staff where the site has decision cases turned on.
 */
export function DecisionCasesSection({ farmerId, crops }: { farmerId: string; crops: string[] }) {
  const { t } = useLanguage();
  const role = useAppStore(state => state.user?.role);
  // The demo is read-only and has no cases: its sessions are refused before the API is reached.
  const demo = useAppStore(state => state.isDemo || state.user?.isDemo === true);
  const staff = !demo && (role === 'admin' || role === 'regional_manager' || role === 'extension_officer');
  const [cases, setCases] = useState<DecisionCase[] | null | undefined>(undefined);
  const [failed, setFailed] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [crop, setCrop] = useState(crops[0] ?? '');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState<string | null>(null);

  // Only the latest answer counts: an older one must not bring back an old status or drop a new case.
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const loaded = await casesForFarmer(farmerId);
      if (request !== latest.current) return;
      setCases(loaded);
      setFailed(null);
    } catch (error) {
      if (request === latest.current) setFailed(getApiErrorMessage(error, t('decision_case_list_failed', { defaultValue: 'The cases could not be loaded.' })));
    }
  }, [farmerId, t]);
  useEffect(() => { if (staff) void load(); }, [load, staff]);
  // Not staff, off on this site (null), or not known yet: nothing to show.
  if (!staff || cases === null || (cases === undefined && !failed)) return null;

  const create = async () => {
    setSaving(true);
    try {
      const created = await openCase(farmerId, { crop: crop.trim(), problem: problem.trim() });
      setProblem('');
      setOpening(false);
      setShown(created.id);
      await load();
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('decision_case_save_failed', { defaultValue: 'That could not be saved. Try again.' })));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-lg border border-slate-900/[0.08] dark:border-white/[0.08] bg-slate-50 dark:bg-theme-bg-secondary p-4 space-y-3" aria-labelledby={`cases-${farmerId}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`cases-${farmerId}`} className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{t('decision_case_title', { defaultValue: 'Problem cases' })}</h3>
          <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('decision_case_explainer', { defaultValue: 'Follow one farm problem from the first report to how it ended. Every step is kept in order and cannot be changed.' })}</p>
        </div>
        {!opening && <Button size="sm" variant="secondary" onClick={() => setOpening(true)}>{t('decision_case_open', { defaultValue: 'Open a case' })}</Button>}
      </div>

      {opening && (
        <form
          aria-label={t('decision_case_open', { defaultValue: 'Open a case' })}
          className="space-y-2"
          onSubmit={event => { event.preventDefault(); void create(); }}
        >
          <label className="block text-xs">
            <span className="block text-slate-600 dark:text-theme-text-muted mb-1">{t('decision_case_crop', { defaultValue: 'Crop' })}</span>
            <Input size="sm" list={`crops-${farmerId}`} maxLength={100} value={crop} onChange={event => setCrop(event.target.value)} required />
            <datalist id={`crops-${farmerId}`}>{crops.map(option => <option key={option} value={option} />)}</datalist>
          </label>
          <label className="block text-xs">
            <span className="block text-slate-600 dark:text-theme-text-muted mb-1">{t('decision_case_problem', { defaultValue: 'What is wrong' })}</span>
            <Textarea rows={2} maxLength={500} value={problem} onChange={event => setProblem(event.target.value)}
              placeholder={t('decision_case_problem_placeholder', { defaultValue: 'For example: yellow leaves spreading from the edge of the field' })} required />
          </label>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={saving || !crop.trim() || !problem.trim()}>{t('decision_case_create', { defaultValue: 'Open case' })}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpening(false)}>{t('common_cancel', { defaultValue: 'Cancel' })}</Button>
          </div>
        </form>
      )}

      {failed && <p className="text-xs text-rose-700 dark:text-rose-400" role="alert">{failed}</p>}
      {cases && cases.length === 0 && !opening && <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('decision_case_none', { defaultValue: 'No cases for this farmer yet.' })}</p>}
      {cases && cases.length > 0 && (
        <ul className="space-y-2" aria-label={t('decision_case_title', { defaultValue: 'Problem cases' })}>
          {cases.map(item => (
            <li key={item.id} className="rounded-md border border-slate-900/[0.08] dark:border-white/[0.08] bg-white dark:bg-white/[0.02] p-3">
              <button type="button" className="w-full text-start" aria-expanded={shown === item.id} onClick={() => setShown(shown === item.id ? null : item.id)}>
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-sm text-slate-900 dark:text-theme-text-primary">{item.crop}: {item.problem}</span>
                  <span className="text-xs text-slate-600 dark:text-theme-text-muted">{statusLabel(item.status, t)}</span>
                </span>
                <span className="block text-xs text-slate-500 dark:text-theme-text-muted">{t('decision_case_opened_on', { defaultValue: 'Opened {date}', date: when(item.opened_at) })}</span>
              </button>
              {shown === item.id && <DecisionCaseDetail caseId={item.id} onChanged={() => void load()} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
