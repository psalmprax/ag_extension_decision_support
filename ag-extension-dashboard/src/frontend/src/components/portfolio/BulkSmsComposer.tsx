import { motion } from 'framer-motion';
import { Send, X } from 'lucide-react';
import { useLanguage } from '../../lib/LanguageContext';

interface BulkSmsComposerProps {
  selectedFarmers: Set<string>;
  setShowBulkSmsComposer: (show: boolean) => void;
  bulkSmsMessage: string;
  setBulkSmsMessage: (msg: string) => void;
  handleBulkSMS: () => void;
}

export function BulkSmsComposer({
  selectedFarmers,
  setShowBulkSmsComposer,
  bulkSmsMessage,
  setBulkSmsMessage,
  handleBulkSMS,
}: BulkSmsComposerProps) {
  const { t } = useLanguage();
  return (
    <motion.div
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      className="p-5 backdrop-blur-xl bg-white dark:bg-theme-bg-secondary/80 border border-slate-200 dark:border-white/[0.08] rounded-xl shadow-sm space-y-3"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Send className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <h4 className="text-xs font-medium text-slate-900 dark:text-white">
            {t('ui_portfolio_page_multi_channel_broadcast_to')} {selectedFarmers.size} {t('ui_portfolio_page_client')}{selectedFarmers.size !== 1 ? 's' : ''}
          </h4>
        </div>
        <button
          onClick={() => setShowBulkSmsComposer(false)}
          className="p-1 text-slate-400 hover:text-slate-700 dark:text-white/40 dark:hover:text-white rounded-lg transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <textarea
        value={bulkSmsMessage}
        onChange={e => setBulkSmsMessage(e.target.value)}
        placeholder="Type advisory alert message... (e.g. Warning: Heavy rain forecast over next 48 hours. Ensure field drainage channels are cleared.)"
        rows={3}
        className="w-full p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-white/[0.02] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-white/30 focus:ring-1 focus:ring-emerald-500/40 outline-none text-xs resize-none"
      />
      <div className="flex items-center justify-between pt-1">
        <span className="text-xxs text-slate-500 dark:text-theme-text-muted font-mono tabular-nums">{t('ui_ussd_gateway_tester_characters', { length: bulkSmsMessage.length })}</span>
        <button
          onClick={handleBulkSMS}
          className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-xl transition-colors flex items-center gap-2"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{t('ui_portfolio_page_dispatch_to')} {selectedFarmers.size} {t('register_role_farmer')}{selectedFarmers.size !== 1 ? 's' : ''}</span>
        </button>
      </div>
    </motion.div>
  );
}
