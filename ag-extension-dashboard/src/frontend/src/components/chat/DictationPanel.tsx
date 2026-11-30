import React from 'react';
import { Mic } from 'lucide-react';
import { VoiceNoteTaker } from '@/components/audio/VoiceNoteTaker';
import { useLanguage } from '@/lib/LanguageContext';

/**
 * Voice dictation under the farmer chat thread. It takes at most half the column and scrolls
 * inside, so the thread above and the reply box below keep their room.
 */
export const DictationPanel: React.FC<{ onClose: () => void; onText: (transcript: string) => void }> = ({ onClose, onText }) => {
  const { t } = useLanguage();
  return (
    <div className="p-3 max-h-[50%] min-h-0 overflow-y-auto bg-white dark:bg-theme-bg-secondary/95 border-t border-emerald-500/20 backdrop-blur-md">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xxs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 font-medium">
          <Mic className="w-3 h-3" />
          {t('ui_farmer_chat_page_multilingual_voice_dictation')}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-500 hover:text-slate-800 dark:text-white/40 dark:hover:text-white text-xxs px-2 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-white/10"
        >
          {t('common_close')}
        </button>
      </div>
      <VoiceNoteTaker
        compact
        placeholder={t('voice_dictation_prompt', 'The text goes into your reply, so you can check it before sending.')}
        onSaveNote={onText}
      />
    </div>
  );
};
