import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { BookOpenCheck, Volume2, ArrowRight } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { fadeUp } from '../variants';
import { CARD_TITLE } from './sectionStyles';

export function FarmerDialectCard() {
  const { t } = useLanguage();
  const [activeDialect, setActiveDialect] = useState<'sw' | 'lg' | 'en'>('sw');

  return (
    <motion.div
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, margin: '-60px' }}
      variants={fadeUp}
      className="group relative rounded-2xl backdrop-blur-xl bg-white/[0.03] border border-white/[0.08] hover:border-emerald-500/50 p-6 sm:p-8 flex flex-col justify-between transition-all duration-300 shadow-xl"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="w-11 h-11 rounded-lg bg-white/[0.05] border border-white/[0.1] flex items-center justify-center text-emerald-300 ">
            <BookOpenCheck className="w-7 h-7" />
          </div>
        </div>
    
        <div>
          <h3 className={`${CARD_TITLE} mb-2 group-hover:text-emerald-300 transition-colors`}>
            {t('ui_farmer_services_read_advice_in_your_dialect')}
          </h3>
          <p className="text-sm text-white/70 leading-relaxed">
            {t('ui_farmer_services_choose_a_language_to_read_a_sample_o')}
          </p>
        </div>
    
        {/* Interactive Dialect Transcript Card */}
        <div className="p-3.5 rounded-xl bg-black/40 border border-white/10 space-y-2.5">
          <div className="text-xs font-medium text-emerald-300 flex items-center justify-between">
            <span>{t('ui_farmer_services_advice_text_preview')}</span>
            <span className="text-xxs font-mono text-white/60">{t('ui_farmer_services_select_a_language')}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveDialect('sw')}
              aria-pressed={activeDialect === 'sw'}
              className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center ${
                activeDialect === 'sw'
                  ? 'bg-emerald-700 text-white shadow-md'
                  : 'bg-white/5 border border-white/10 text-white/80 hover:bg-white/10'
              }`}
            >
              <span>{t('ui_farmer_services_swahili_kiswahili')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveDialect('lg')}
              aria-pressed={activeDialect === 'lg'}
              className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center ${
                activeDialect === 'lg'
                  ? 'bg-emerald-700 text-white shadow-md'
                  : 'bg-white/5 border border-white/10 text-white/80 hover:bg-white/10'
              }`}
            >
              <span>{t('ui_farmer_services_luganda')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveDialect('en')}
              aria-pressed={activeDialect === 'en'}
              className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center ${
                activeDialect === 'en'
                  ? 'bg-emerald-700 text-white shadow-md'
                  : 'bg-white/5 border border-white/10 text-white/80 hover:bg-white/10'
              }`}
            >
              <span>{t('ui_bulk_update_modal_english')}</span>
            </button>
          </div>
          <div className="p-2.5 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-200">
            <span className="italic leading-snug">
              {activeDialect === 'sw' && '"Wasiliana na afisa ugani wa eneo lako."'}
              {activeDialect === 'lg' && '"Tuukirira omukugu mu by\'obulimi ow\'omu kitundu kyo."'}
              {activeDialect === 'en' && '"Contact your local extension officer."'}
            </span>
          </div>
        </div>
      </div>
    
      <div className="pt-6 mt-6 border-t border-white/[0.06]">
        <button
          type="button"
          onClick={() => {
            window.location.hash = '#talking-assistant';
            window.dispatchEvent(new CustomEvent('open-talking-assistant'));
          }}
          className="w-full sm:w-auto h-11 px-5 rounded-md border border-white/[0.16] text-[#e6eee9] hover:bg-white/[0.06] hover:text-white text-sm flex items-center justify-center gap-2 transition-colors"
        >
          <Volume2 className="w-4 h-4" />
          <span>{t('ui_farmer_services_open_talking_assistant')}</span>
          <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
        </button>
      </div>
    </motion.div>
  );
}
