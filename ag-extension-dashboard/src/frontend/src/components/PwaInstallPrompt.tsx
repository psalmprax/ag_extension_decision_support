import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Download, X, Smartphone, Share, PlusSquare, ShieldCheck, WifiOff } from 'lucide-react';
import { useThemeClasses } from '@/hooks/useThemeClasses';
import { useLanguage } from '@/lib/LanguageContext';
import { safeStorage } from '@/lib/safeStorage';
import { LOGO_ICON_SRC } from '@/lib/brandAssets';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const PwaInstallPrompt: React.FC = () => {
  const { t } = useLanguage();
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showPrompt, setShowPrompt] = useState<boolean>(false);
  const [isIOS, setIsIOS] = useState<boolean>(false);
  const [showIOSInstructions, setShowIOSInstructions] = useState<boolean>(false);
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [isChatOpen, setIsChatOpen] = useState(false);

  const { radiusClass } = useThemeClasses();

  useEffect(() => {
    const handleChatVisibility = (event: Event) => {
      setIsChatOpen((event as CustomEvent<{ open: boolean }>).detail.open);
    };
    window.addEventListener('gpexts:chat-visibility', handleChatVisibility);
    return () => window.removeEventListener('gpexts:chat-visibility', handleChatVisibility);
  }, []);

  useEffect(() => {
    // Check if running in standalone mode (already installed as PWA or native app)
    const isRunningStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      // @ts-expect-error - iOS Safari standalone property
      window.navigator.standalone === true;

    setIsStandalone(isRunningStandalone);

    if (isRunningStandalone) return;

    // Check if user dismissed prompt recently
    const dismissedUntil = safeStorage.get('pwa_prompt_dismissed_until');
    if (dismissedUntil && new Date().getTime() < parseInt(dismissedUntil, 10)) {
      return;
    }

    // Detect iOS
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIOSDevice = /iphone|ipad|ipod/.test(userAgent);
    setIsIOS(isIOSDevice);

    // Listen for beforeinstallprompt event (Android / Desktop Chrome / Edge)
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setShowPrompt(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    // If on iOS and not standalone, show after a short delay
    if (isIOSDevice && !isRunningStandalone) {
      const timer = setTimeout(() => {
        setShowPrompt(true);
      }, 3000);
      return () => clearTimeout(timer);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIOSInstructions(true);
      return;
    }

    if (!deferredPrompt) return;

    try {
      await deferredPrompt.prompt();
      const choiceResult = await deferredPrompt.userChoice;
      if (choiceResult.outcome === 'accepted') {
        setShowPrompt(false);
      }
      setDeferredPrompt(null);
    } catch {
      // User cancelled or error
    }
  };

  const handleDismiss = () => {
    setShowPrompt(false);
    // Dismiss for 7 days
    const sevenDaysFromNow = new Date().getTime() + 7 * 24 * 60 * 60 * 1000;
    safeStorage.set('pwa_prompt_dismissed_until', sevenDaysFromNow.toString());
  };

  if (isStandalone || !showPrompt || isChatOpen) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: 50 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 50 }}
        className="fixed bottom-[calc(8.5rem+env(safe-area-inset-bottom)+var(--ai-button-lift,0px))] start-3 end-auto max-w-[340px] sm:max-w-md md:bottom-6 md:start-6 md:end-auto z-40 pointer-events-auto"
      >
        <div
          className={`p-4 bg-slate-900/95 dark:bg-theme-bg-primary/95 text-white border border-emerald-500/30 backdrop-blur-xl shadow-2xl ${radiusClass}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <img src={LOGO_ICON_SRC} alt="GPExts" className="w-7 h-7 object-contain rounded-md" />
              </div>
              <div>
                <h4 className="text-sm font-medium tracking-tight text-white flex items-center gap-1.5">
                  {t('ui_pwa_install_prompt_install_gpexts_app')}
                  <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                    {t('ui_pwa_install_prompt_mobile')}
                  </span>
                </h4>
                <p className="text-xs text-slate-300 font-medium mt-0.5">
                  {t('ui_pwa_install_prompt_offline_field_records_instant_camera')}
                </p>
              </div>
            </div>

            <button
              onClick={handleDismiss}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              aria-label="Dismiss app install banner"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Quick Perks */}
          <div className="grid grid-cols-2 gap-2 my-3 text-xs font-medium text-slate-300 bg-white/[0.03] p-2.5 rounded-xl border border-white/5">
            <div className="flex items-center gap-1.5">
              <WifiOff className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{t('ui_pwa_install_prompt_works_offline_in_field')}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{t('ui_pwa_install_prompt_instant_ai_camera')}</span>
            </div>
          </div>

          {/* iOS Instructions Modal/Accordion */}
          {showIOSInstructions && isIOS && (
            <div className="mb-3 p-3 bg-white/5 border border-white/10 rounded-xl text-xs space-y-2 text-slate-200">
              <div className="font-medium text-emerald-400 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5" />
                {t('ui_pwa_install_prompt_how_to_install_on_ios_safari')}
              </div>
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-white/10 flex items-center justify-center font-medium text-xxs shrink-0">
                  1
                </span>
                <span>
                  {t('ui_pwa_install_prompt_tap_the')} <Share className="w-3.5 h-3.5 inline mx-1 text-primary-400" /> {t('ui_pwa_install_prompt_share_button_in_safari_menu')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-white/10 flex items-center justify-center font-medium text-xxs shrink-0">
                  2
                </span>
                <span>
                  {t('ui_pwa_install_prompt_scroll_down_and_tap')}{' '}
                  <span className="font-medium text-emerald-400">
                    <PlusSquare className="w-3.5 h-3.5 inline mx-1" /> {t('ui_pwa_install_prompt_add_to_home_screen')}
                  </span>
                  .
                </span>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center gap-2 mt-2">
            <button
              onClick={handleInstallClick}
              className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isIOS ? 'View install steps' : 'Install to home screen'}</span>
            </button>
            <button
              onClick={handleDismiss}
              className="py-2.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-slate-200 text-xs font-medium transition-all"
            >
              {t('ui_pwa_install_prompt_not_now')}
            </button>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};

export default PwaInstallPrompt;
