import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { LOGO_ICON_SRC } from '@/lib/brandAssets';

const TALKING_ASSISTANT_HASH = '#talking-assistant';

/**
 * Where a link shows. "bar": in the top bar from 1280px. "wide": in the top bar from 1536px.
 * "menu": only in the menu. Translated labels run longer than English, so the bar keeps to what
 * fits without wrapping, and the menu holds the rest: at each width it lists only what the bar
 * does not show, so the two never repeat each other.
 */
type Placement = 'bar' | 'wide' | 'menu';

/** Every section of the landing page, in page order; the advisor is a floating panel, last. */
const NAV_LINKS: ReadonlyArray<{ href: string; labelKey: string; fallback: string; placement: Placement }> = [
  { href: '#services', labelKey: 'ui_navbar_services', fallback: 'Services', placement: 'bar' },
  { href: '#how-it-works', labelKey: 'ui_footer_how_it_works', fallback: 'How it works', placement: 'bar' },
  { href: '#problem', labelKey: 'ui_navbar_why_gpexts', fallback: 'Why GPExts', placement: 'wide' },
  { href: '#features', labelKey: 'ui_navbar_built_for_fields', fallback: 'Who it is for', placement: 'wide' },
  { href: '#trust-safety', labelKey: 'ui_navbar_trust_safety', fallback: 'Trust & safety', placement: 'bar' },
  { href: '#agent-os', labelKey: 'ui_navbar_for_organisations', fallback: 'For organisations', placement: 'wide' },
  { href: '#interactive-story', labelKey: 'landing_nav_pipeline', fallback: 'Data pipeline', placement: 'menu' },
  { href: '#capabilities', labelKey: 'landing_nav_capabilities', fallback: 'Capabilities', placement: 'menu' },
  { href: '#faq', labelKey: 'ui_navbar_faq', fallback: 'FAQ', placement: 'bar' },
  { href: '#mission', labelKey: 'landing_nav_mission', fallback: 'Mission', placement: 'menu' },
  { href: '#contact', labelKey: 'landing_nav_contact', fallback: 'Contact', placement: 'menu' },
  { href: TALKING_ASSISTANT_HASH, labelKey: 'ui_navbar_voice_advisor', fallback: 'Farm advisor', placement: 'wide' },
];

/** In the bar, the classes that show a link only from its width (menu links are left out of the bar). */
const BAR_CLASS: Record<Placement, string> = { bar: '', wide: 'hidden 2xl:inline', menu: 'hidden' };
/** In the menu, the classes that hide a link once the bar shows it. */
const MENU_CLASS: Record<Placement, string> = { bar: 'xl:hidden', wide: '2xl:hidden', menu: '' };

export function Navbar() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  // Escape closes the menu and gives focus back to the button that opened it.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // The advisor is a floating panel, not a section: open it in place.
  const handleLinkClick = (e: React.MouseEvent, href: string) => {
    setMenuOpen(false);
    if (href !== TALKING_ASSISTANT_HASH) return;
    e.preventDefault();
    window.location.hash = 'talking-assistant';
    window.dispatchEvent(new CustomEvent('open-talking-assistant'));
  };

  const links = NAV_LINKS.map(link => ({ ...link, label: t(link.labelKey, { defaultValue: link.fallback }) }));

  return (
    <>
      {/* Dims the page and covers the floating assistant button (z-[60]); a click outside closes the menu. */}
      {menuOpen && (
        <div data-testid="landing-menu-backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-[65] bg-black/40" />
      )}
      <nav aria-label={t('landing_nav_main', { defaultValue: 'Main' })}
        className={`fixed top-0 start-0 end-0 ${menuOpen ? 'z-[70]' : 'z-50'} bg-[#0d1a14]/90 backdrop-blur border-b border-white/[0.08]`}>
        <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            aria-label={t('app_title')}
            className="flex shrink-0 items-center gap-2.5 text-start rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <img src={LOGO_ICON_SRC} alt="" width={28} height={28} className="w-7 h-7 object-contain" />
            {/* Below 360px the logo alone, so the sign-up button keeps its label on one line. */}
            <span className="hidden min-[360px]:inline whitespace-nowrap text-base font-medium text-white">{t('app_title')}</span>
          </button>

          <div className="hidden xl:flex items-center gap-6 min-w-0">
            {links.filter(link => link.placement !== 'menu').map(link => (
              <a
                key={link.href}
                href={link.href}
                onClick={e => handleLinkClick(e, link.href)}
                className={`${BAR_CLASS[link.placement]} whitespace-nowrap text-sm text-[#9db2a6] hover:text-white transition-colors`}
              >
                {link.label}
              </a>
            ))}
          </div>

          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <LanguageSwitcher compact />
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="hidden sm:inline-flex h-9 items-center px-3 text-sm text-[#9db2a6] hover:text-white transition-colors"
            >
              {t('login_sign_in')}
            </button>
            <button
              type="button"
              onClick={() => navigate('/register')}
              className="h-9 shrink-0 whitespace-nowrap px-3 sm:px-4 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-md transition-colors"
            >
              {t('ui_demo_page_get_started')}
            </button>
            {/* Some sections are only in the menu, so the button shows at every width. */}
            <button
              ref={menuButton}
              type="button"
              aria-label={menuOpen ? t('landing_menu_close', { defaultValue: 'Close menu' }) : t('landing_menu_open', { defaultValue: 'Open menu' })}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(prev => !prev)}
              className="h-9 w-9 flex items-center justify-center rounded-md text-[#9db2a6] hover:text-white hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="bg-[#0d1a14] border-b border-white/[0.08] max-h-[calc(100dvh-4rem)] overflow-y-auto"
            >
              <div className="max-w-6xl w-full mx-auto px-6 py-4">
                <nav aria-label={t('landing_nav_sections', { defaultValue: 'Page sections' })} className="flex flex-col">
                  {links.map(link => (
                    <a
                      key={link.href}
                      href={link.href}
                      onClick={e => handleLinkClick(e, link.href)}
                      className={`${MENU_CLASS[link.placement]} py-2.5 text-base text-[#e6eee9] hover:text-white`}
                    >
                      {link.label}
                    </a>
                  ))}
                </nav>
                {/* The bar shows "Sign in" from 640px, so the menu offers it only on phones. */}
                <div className="sm:hidden pt-4 mt-2 border-t border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate('/login');
                    }}
                    className="w-full h-10 text-sm text-[#e6eee9] border border-white/[0.12] rounded-md"
                  >
                    {t('login_sign_in')}
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </nav>
    </>
  );
}
