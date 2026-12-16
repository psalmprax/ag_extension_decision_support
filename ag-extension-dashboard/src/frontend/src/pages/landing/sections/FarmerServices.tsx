import React from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Camera, CloudRain, TrendingUp,
  ArrowRight, Check
} from 'lucide-react';
import { stagger, fadeUp } from '../variants';
import { MarketPriceCard } from './MarketPriceCard';
import { useLandingPrices } from './useLandingPrices';
import { useLanguage } from '@/lib/LanguageContext';
import { CARD_TITLE, SECTION_TITLE } from './sectionStyles';
import { PhotoBackdrop } from './PhotoBackdrop';
import { FarmerDialectCard } from './FarmerDialectCard';

export function FarmerServices() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const livePrices = useLandingPrices();

  return (
    <section id="services" className="relative py-20 sm:py-28 border-t border-white/[0.06]  overflow-hidden">
      {/* Her maize, cropped from the right so no face sits behind a card (she is in the first
          Features card too). Not the sunrise field: the hero just above already shows it. */}
      <PhotoBackdrop src="/images/landing/farmer-inspecting-ear.webp" width={999} height={666} position="right 30%" />

      <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 relative z-10">
        {/* Section Header */}
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
          variants={stagger}
          className="text-center max-w-3xl mx-auto mb-14 sm:mb-20"
        >
          <motion.h2 variants={fadeUp} className={`${SECTION_TITLE} mb-4`}>
            {t('ui_farmer_services_everything_you_need_to')}
          </motion.h2>
          <motion.p
            variants={fadeUp}
            className="text-sm sm:text-base lg:text-lg text-white/70 leading-relaxed font-normal"
          >
            {t('ui_farmer_services_designed_for_smallholder_farms_with')}
          </motion.p>
        </motion.div>

        {/* 4 Core Services Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
          {/* Service 1: Diagnose My Crop */}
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
                  <Camera className="w-7 h-7" />
                </div>
              </div>

              <div>
                <h3 className={`${CARD_TITLE} mb-2 group-hover:text-emerald-300 transition-colors`}>
                  {t('ui_farmer_services_diagnose_my_crop')}
                </h3>
                <p className="text-sm text-white/70 leading-relaxed">
                  {t('ui_farmer_services_share_a_crop_photo_or_symptoms_for_a')}
                </p>
              </div>

              <div className="pt-2 space-y-2 text-xs sm:text-sm text-white/80">
                <div className="flex items-center gap-2.5">
                  <div className="w-4 h-4 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{t('ui_farmer_services_explore_possible_causes_of_visible_s')}</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <div className="w-4 h-4 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{t('ui_farmer_services_consult_a_local_expert_before_treatm')}</span>
                </div>
              </div>
            </div>

            <div className="pt-6 mt-6 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => navigate('/diagnosis')}
                className="w-full sm:w-auto h-11 px-5 rounded-md border border-white/[0.16] text-[#e6eee9] hover:bg-white/[0.06] hover:text-white text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <Camera className="w-4 h-4" />
                <span>{t('ui_farmer_services_diagnose_a_crop_free')}</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </motion.div>

          {/* Service 2: Check Rain & Spray Weather */}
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
                  <CloudRain className="w-7 h-7" />
                </div>
              </div>

              <div>
                <h3 className={`${CARD_TITLE} mb-2 group-hover:text-emerald-300 transition-colors`}>
                  {t('ui_farmer_services_check_the_weather')}
                </h3>
                <p className="text-sm text-white/70 leading-relaxed">
                  {t('ui_farmer_services_review_available_forecasts_alongside')}
                </p>
              </div>

              <div className="pt-2 space-y-2 text-xs sm:text-sm text-white/80">
                <div className="flex items-center gap-2.5">
                  <div className="w-4 h-4 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{t('ui_farmer_services_forecasts_can_change_and_should_not')}</span>
                </div>
              </div>
            </div>

            <div className="pt-6 mt-6 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => navigate('/demo')}
                className="w-full sm:w-auto h-11 px-5 rounded-md border border-white/[0.16] text-[#e6eee9] hover:bg-white/[0.06] hover:text-white text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <CloudRain className="w-4 h-4" />
                <span>{t('ui_farmer_services_explore_platform_demo')}</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </motion.div>

          {/* Service 3: Check Fair Market Prices */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true, margin: '-60px' }}
            variants={fadeUp}
            className="group relative rounded-2xl backdrop-blur-xl bg-white/[0.03] border border-white/[0.08] hover:border-amber-500/50 p-6 sm:p-8 flex flex-col justify-between transition-all duration-300 shadow-xl"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="w-11 h-11 rounded-lg bg-white/[0.05] border border-white/[0.1] flex items-center justify-center text-emerald-300 ">
                  <TrendingUp className="w-7 h-7" />
                </div>
              </div>

              <div>
                <h3 className={`${CARD_TITLE} mb-2 group-hover:text-amber-300 transition-colors`}>
                  {t('ui_farmer_services_check_fair_market_prices')}
                </h3>
                <p className="text-sm text-white/70 leading-relaxed">
                  {t(livePrices ? 'ui_farmer_services_prices_live_desc' : 'ui_farmer_services_prices_demo_desc')}
                </p>
              </div>

              {/* Commodity Price Preview Snippet */}
              <MarketPriceCard snapshot={livePrices} />

              <div className="pt-2 space-y-2 text-xs sm:text-sm text-white/80">
                <div className="flex items-center gap-2.5">
                  <div className="w-4 h-4 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{t(livePrices ? 'ui_farmer_services_prices_live_crops' : 'ui_farmer_services_prices_demo_crops')}</span>
                </div>
                {livePrices && (
                  <div className="flex items-center gap-2.5">
                    <div className="w-4 h-4 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                      <Check className="w-3 h-3" />
                    </div>
                    <span>{t('ui_farmer_services_prices_live_source')}</span>
                  </div>
                )}
                <div className="flex items-center gap-2.5">
                  <div className="w-4 h-4 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{t(livePrices ? 'ui_farmer_services_prices_live_change' : 'ui_farmer_services_prices_demo_more')}</span>
                </div>
              </div>
            </div>

            <div className="pt-6 mt-6 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => navigate('/demo')}
                className="w-full sm:w-auto h-11 px-5 rounded-md border border-white/[0.16] text-[#e6eee9] hover:bg-white/[0.06] hover:text-white text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <TrendingUp className="w-4 h-4" />
                <span>{t('ui_farmer_services_open_market_demo')}</span>
                <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </motion.div>

          <FarmerDialectCard />
        </div>
      </div>
    </section>
  );
}

export default FarmerServices;
