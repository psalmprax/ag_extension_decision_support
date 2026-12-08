import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { useLanguage } from '@/lib/LanguageContext';
import { DECISION_SCALES, SOURCE_USES, type DataSource, type DecisionScale, type RightsRecord, type SourceUse } from './dataSourcesApi';
import { initialState, toRecord, type FormState } from './rightsRecord';
import { scaleLabel, sourceUseLabel } from './sourceLabels';

const LABEL = 'block text-sm font-medium text-slate-800 dark:text-theme-text-primary mb-1';
const HINT = 'text-xs text-slate-600 dark:text-theme-text-muted';

/**
 * Records the publisher's terms for one exact product version. The platform does not decide what is
 * permitted: the administrator links the publisher's permission and says what they checked.
 */
export function RecordRightsForm({ source, saving, onSubmit, onCancel }: {
  source: DataSource;
  saving: boolean;
  onSubmit: (record: RightsRecord) => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const [form, setForm] = useState<FormState>(() => initialState(source));
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm(current => ({ ...current, [key]: value }));
  const toggleUse = (use: SourceUse, on: boolean) =>
    set('permittedUses', on ? [...form.permittedUses, use] : form.permittedUses.filter(item => item !== use));
  const ready = form.productVersion.trim() && form.publisherPermissionReference.trim() && form.reviewNotes.trim().length >= 20;
  const id = (field: string) => `rights-${source.id}-${field}`;

  return (
    <form
      aria-label={t('data_source_form_label', { defaultValue: 'Record rights for {name}', name: source.name })}
      className="space-y-4 rounded-lg border border-slate-900/[0.08] dark:border-white/[0.08] p-4"
      onSubmit={event => { event.preventDefault(); if (ready) onSubmit(toRecord(source, form)); }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor={id('version')}>{t('data_source_product_version', { defaultValue: 'Product and version' })}</label>
          <Input id={id('version')} value={form.productVersion} onChange={e => set('productVersion', e.target.value)} required maxLength={120} />
        </div>
        <div>
          <label className={LABEL} htmlFor={id('licence')}>{t('data_source_licence', { defaultValue: 'Licence' })}</label>
          <Input id={id('licence')} value={form.licence} onChange={e => set('licence', e.target.value)} required maxLength={160} />
        </div>
        <div>
          <label className={LABEL} htmlFor={id('licence-url')}>{t('data_source_licence_url', { defaultValue: 'Licence terms (link)' })}</label>
          <Input id={id('licence-url')} type="url" value={form.licenceUrl} onChange={e => set('licenceUrl', e.target.value)} required />
        </div>
        <div>
          <label className={LABEL} htmlFor={id('source-url')}>{t('data_source_source_url', { defaultValue: 'Where the data comes from (link)' })}</label>
          <Input id={id('source-url')} type="url" value={form.sourceUrl} onChange={e => set('sourceUrl', e.target.value)} required />
        </div>
      </div>
      <div>
        <label className={LABEL} htmlFor={id('permission')}>{t('data_source_permission', { defaultValue: "The publisher's permission (link)" })}</label>
        <Input id={id('permission')} type="url" value={form.publisherPermissionReference} onChange={e => set('publisherPermissionReference', e.target.value)} required />
        <p className={HINT}>{t('data_source_permission_hint', { defaultValue: 'A link to the letter, agreement or published terms that allow this use. It must start with https://.' })}</p>
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-800 dark:text-theme-text-primary">
        <input type="checkbox" className="mt-1" checked={form.rightsVerified} onChange={e => set('rightsVerified', e.target.checked)} />
        <span>{t('data_source_rights_verified', { defaultValue: "I have checked the publisher's terms for this exact product" })}</span>
      </label>
      {!form.rightsVerified && source.latest?.status === 'active' && source.latest.rightsVerified && (
        <p role="note" className="text-sm text-amber-800 dark:text-amber-300">
          {t('data_source_unverified_warning', { defaultValue: 'Saving without this ticked replaces the permission in force, and every use of this source stops.' })}
        </p>
      )}
      <fieldset disabled={!form.rightsVerified} className="space-y-1 disabled:opacity-60">
        <legend className={LABEL}>{t('data_source_permitted_uses', { defaultValue: 'What the terms allow' })}</legend>
        {SOURCE_USES.map(use => (
          <label key={use} className="flex items-center gap-2 text-sm text-slate-800 dark:text-theme-text-primary">
            <input type="checkbox" checked={form.permittedUses.includes(use)} onChange={e => toggleUse(use, e.target.checked)} />
            {sourceUseLabel(use, t)}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor={id('scale')}>{t('data_source_max_scale', { defaultValue: 'Largest area it may inform' })}</label>
          <Select id={id('scale')} value={form.maximumDecisionScale} onChange={e => set('maximumDecisionScale', e.target.value as DecisionScale)}
            options={DECISION_SCALES.map(scale => ({ value: scale, label: scaleLabel(scale, t) }))} />
        </div>
        <div>
          <label className={LABEL} htmlFor={id('expires')}>{t('data_source_expires', { defaultValue: 'Permission ends on (optional)' })}</label>
          <Input id={id('expires')} type="date" value={form.expiresOn} onChange={e => set('expiresOn', e.target.value)} />
        </div>
      </div>
      <div>
        <label className={LABEL} htmlFor={id('attribution')}>{t('data_source_attribution', { defaultValue: 'Credit shown with the data' })}</label>
        <Input id={id('attribution')} value={form.attribution} onChange={e => set('attribution', e.target.value)} required maxLength={1000} />
      </div>
      <div>
        <label className={LABEL} htmlFor={id('restrictions')}>{t('data_source_restrictions', { defaultValue: 'Conditions, one per line (optional)' })}</label>
        <Textarea id={id('restrictions')} rows={2} value={form.restrictions} onChange={e => set('restrictions', e.target.value)} />
      </div>
      <div>
        <label className={LABEL} htmlFor={id('notes')}>{t('data_source_review_notes', { defaultValue: 'What you checked' })}</label>
        <Textarea id={id('notes')} rows={3} value={form.reviewNotes} onChange={e => set('reviewNotes', e.target.value)} required maxLength={2000} />
        <p className={HINT}>{t('data_source_review_notes_hint', { defaultValue: 'At least 20 characters. Kept with the record and the audit log.' })}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || saving}>{t('data_source_record', { defaultValue: 'Record rights' })}</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>{t('common_cancel', { defaultValue: 'Cancel' })}</Button>
      </div>
    </form>
  );
}
