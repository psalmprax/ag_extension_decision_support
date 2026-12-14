import { CheckCircle, Save, Download } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import type { WriteAction } from './workflowRetry';

interface StudioHeaderProps {
  title: string;
  setTitle: (value: string) => void;
  status: 'draft' | 'published';
  version: number;
  isSaving: boolean;
  pendingAction?: WriteAction;
  conflict: boolean;
  handleSelectTemplate: (key: string) => void;
  handleExportJson: () => void;
  handleSaveDraft: () => void;
  handlePublish: () => void;
}

export function StudioHeader({
  title, setTitle, status, version, isSaving, pendingAction, conflict,
  handleSelectTemplate, handleExportJson, handleSaveDraft, handlePublish,
}: StudioHeaderProps) {
  const { t } = useLanguage();
  return (
    <header className="min-h-16 border-b border-slate-900/[0.08] dark:border-white/[0.08] bg-slate-50 dark:bg-white/[0.04] backdrop-blur-md px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 z-20 shrink-0">
      <div className="flex items-center gap-3 min-w-0 max-w-full">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <input
              type="text"
              disabled={isSaving || !!pendingAction || conflict}
              value={title} onChange={(e) => setTitle(e.target.value)}
              size={Math.max(12, Math.min(title.length + 1, 48))} aria-label={t('advisory_studio_protocol_name', { defaultValue: 'Protocol name' })}
              className="min-w-0 font-medium text-base bg-transparent border-b border-transparent hover:border-slate-900/[0.08] dark:hover:border-white/[0.08] focus:border-emerald-400 focus:outline-none text-slate-900 dark:text-white transition px-1"
            />
            <span className="shrink-0 px-2 py-0.5 text-xs tabular-nums rounded bg-slate-100 dark:bg-white/[0.07] text-slate-700 dark:text-theme-text-secondary">
              {status === 'published'
                ? t('advisory_status_published', { version, defaultValue: 'Published, version {version}' })
                : t('advisory_status_draft', { defaultValue: 'Draft' })}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-theme-text-muted px-1">{t('ui_advisory_studio_page_visual_no_code_agronomic_protocol_fo')}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <select aria-label="Workflow template" disabled={isSaving || !!pendingAction || conflict}
          onChange={(e) => handleSelectTemplate(e.target.value)}
          className="px-2.5 py-1.5 text-xs rounded-md bg-slate-100 dark:bg-white/[0.07] border border-slate-900/[0.08] dark:border-white/[0.08] text-slate-700 dark:text-theme-text-secondary focus:outline-none focus:border-emerald-500"
        >
          <option value="maize_armyworm">{t('ui_advisory_studio_page_template_maize_fall_armyworm')}</option>
          <option value="soil_lime">{t('ui_advisory_studio_page_template_soil_ph_lime')}</option>
        </select>

        <button
          type="button"
          onClick={handleExportJson}
          className="px-3 py-1.5 text-xs font-medium rounded-md bg-slate-100 dark:bg-white/[0.07] hover:bg-slate-200 dark:hover:bg-white/[0.1] text-slate-800 dark:text-theme-text-primary border border-slate-900/[0.08] dark:border-white/[0.08] transition flex items-center gap-1.5"
          title="Export workflow schema JSON"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{t('common_export')}</span>
        </button>

        <button
          type="button"
          disabled={isSaving || conflict || pendingAction === 'publish'}
          onClick={handleSaveDraft}
          className="px-3 py-1.5 text-xs font-medium rounded-md bg-slate-100 dark:bg-white/[0.07] hover:bg-slate-200 dark:hover:bg-white/[0.1] text-slate-800 dark:text-theme-text-primary border border-slate-900/[0.08] dark:border-white/[0.08] transition flex items-center gap-1.5 disabled:opacity-50"
        >
          <Save className="w-3.5 h-3.5" />
          <span>{isSaving ? t('common_saving', { defaultValue: 'Saving…' }) : t('advisory_save_draft', { defaultValue: 'Save draft' })}</span>
        </button>

        <button
          type="button"
          disabled={isSaving || conflict || pendingAction === 'save'}
          onClick={handlePublish}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-emerald-600 hover:bg-emerald-500 text-white transition shadow-sm flex items-center gap-1.5 disabled:opacity-50"
        >
          <CheckCircle className="w-3.5 h-3.5" />
          <span>{t('ui_advisory_studio_page_publish_to_field_pwa')}</span>
        </button>
      </div>
    </header>
  );
}
