import { Layers, ShieldCheck } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { SavedProtocols } from './SavedProtocols';
import { PALETTE_ITEMS, renderStepIcon, type PaletteItem } from './studioModel';
import type { SavedProtocol } from './savedProtocols';

interface StudioSidebarProps {
  workflowId: string | null;
  handleOpenSaved: (protocol: SavedProtocol) => void;
  handleAddBlock: (item: PaletteItem) => void;
}

export function StudioSidebar({ workflowId, handleOpenSaved, handleAddBlock }: StudioSidebarProps) {
  const { t } = useLanguage();
  return (
    <aside className="w-full lg:w-72 border-b lg:border-b-0 lg:border-e border-slate-900/[0.08] dark:border-white/[0.08] bg-slate-50 dark:bg-white/[0.04] p-4 sm:p-5 flex flex-col gap-4 shrink-0 lg:overflow-y-auto">
      <SavedProtocols activeId={workflowId} onOpen={handleOpenSaved} />
      <div>
        <h3 className="text-xs font-medium text-slate-400 mb-1 flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-slate-400" />
          <span>{t('ui_advisory_studio_page_agronomic_blocks')}</span>
        </h3>
        <p className="text-xs text-slate-500 dark:text-theme-text-muted mb-3">{t('ui_advisory_studio_page_click_block_to_insert_into_workflow')}</p>

        <div className="space-y-2">
          {PALETTE_ITEMS.map((item) => (
            <button
              key={item.type}
              type="button"
              onClick={() => handleAddBlock(item)}
              className="w-full text-start p-2.5 rounded-lg bg-slate-50 dark:bg-white/[0.04] hover:bg-slate-100 dark:hover:bg-white/[0.07] border border-slate-900/[0.08] dark:border-white/[0.08] hover:border-slate-900/[0.08] dark:hover:border-white/[0.08] transition-colors group"
            >
              <div className="flex items-center gap-2.5 mb-1">
                <span className="w-6 h-6 rounded-md bg-slate-100 dark:bg-white/[0.07] border border-slate-900/[0.08] dark:border-white/[0.08] flex items-center justify-center shrink-0">
                  {renderStepIcon(item.type)}
                </span>
                <span className="text-xs font-medium text-slate-800 dark:text-theme-text-primary group-hover:text-slate-900 dark:group-hover:text-white">
                  {item.title}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-theme-text-muted leading-snug">{item.description}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="mt-auto pt-4 border-t border-slate-900/[0.08] dark:border-white/[0.08]">
        <div className="p-3 rounded-lg bg-slate-50 dark:bg-white/[0.04] border border-slate-900/[0.08] dark:border-white/[0.08] text-xs text-slate-500 dark:text-theme-text-muted flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
          <span>
            {t('ui_advisory_studio_page_zero_code_logic_conditional_branchin')}
          </span>
        </div>
      </div>
    </aside>
  );
}
