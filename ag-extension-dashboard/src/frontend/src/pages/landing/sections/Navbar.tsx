import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { LOGO_ICON_SRC } from '@/lib/brandAssets';
import { linksThatFit } from './navFit';

const TALKING_ASSISTANT_HASH = '#talking-assistant';

/**
 * Every section of the landing page, in page order; the advisor is a floating panel, last.
 * `bar` ranks the links the top bar may show: it shows the most important ones that fit whole, in
 * whatever language and at whatever width (navFit.ts), and the menu lists the rest. Links without a
 * rank are only ever in the menu. The menu never repeats what the bar shows.
 */
const NAV_LINKS: ReadonlyArray<{ href: string; labelKey: string; fallback: string; bar?: number }> = [
  { href: '#services', labelKey: 'ui_navbar_services', fallback: 'Services', bar: 1 },
  { href: '#how-it-works', labelKey: 'ui_footer_how_it_works', fallback: 'How it works', bar: 2 },
  { href: '#problem', labelKey: 'ui_navbar_why_gpexts', fallback: 'Why GPExts', bar: 6 },
  { href: '#features', labelKey: 'ui_navbar_built_for_fields', fallback: 'Who it is for', bar: 7 },
  { href: '#trust-safety', labelKey: 'ui_navbar_trust_safety', fallback: 'Trust & safety', bar: 3 },
  { href: '#agent-os', labelKey: 'ui_navbar_for_organisations', fallback: 'For organisations', bar: 5 },
  { href: '#interactive-story', labelKey: 'landing_nav_pipeline', fallback: 'Data pipeline' },
  { href: '#capabilities', labelKey: 'landing_nav_capabilities', fallback: 'Capabilities' },
  { href: '#faq', labelKey: 'ui_navbar_faq', fallback: 'FAQ', bar: 4 },
  { href: '#mission', labelKey: 'landing_nav_mission', fallback: 'Mission' },
  { href: '#contact', labelKey: 'landing_nav_contact', fallback: 'Contact' },
  // Last to go in the bar: the floating "Ask the advisor" button is always on screen.
  { href: TALKING_ASSISTANT_HASH, labelKey: 'ui_navbar_voice_advisor', fallback: 'Farm advisor', bar: 8 },
];

/** The space between two links (gap-6) at the usual 16px text size; the bar reads the real one. */
const BAR_GAP = 24;
const BAR_MEASUREMENT_SAFETY_MARGIN = 1;
const BAR_LINK = 'whitespace-nowrap text-sm text-[#9db2a6] hover:text-white transition-colors';
/** The menu button. Before the logo it is the app header's size (40px), so the logo lines up with
 * the app's; on phones 36px. It never shrinks, so it stays easy to tap. */
const MENU_BUTTON =
  'shrink-0 items-center justify-center rounded-md text-[#9db2a6] hover:text-white hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400';

export function Navbar() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  // Two menu buttons, one shown at each width (MENU_BUTTON); this is the one that opened the menu.
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const toggleMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    menuButton.current = event.currentTarget;
    setMenuOpen(prev => !prev);
  };

  // Escape closes the menu and gives focus back to the button that opened it.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      // If the window crossed 768px while open, the opener is hidden now: use the one on screen.
      const shown = (button: HTMLElement) => button.getClientRects().length > 0;
      const opener = menuButton.current;
      const onScreen = [...document.querySelectorAll<HTMLElement>('[data-landing-menu-button]')].find(shown);
      (opener && shown(opener) ? opener : onScreen ?? opener)?.focus();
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
  // A link whose label is missing stays in the menu, so it cannot stop the bar from measuring.
  const candidates = links.filter(link => link.bar !== undefined && link.label.trim() !== '');

  // Measure each candidate in an unseen copy of the bar, and the room the bar has, then show the
  // most important links that fit. Again whenever the room, the language or the fonts change.
  const slot = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [inBar, setInBar] = useState<ReadonlySet<string>>(() => new Set());
  const labels = candidates.map(link => link.label).join('\n');
  useLayoutEffect(() => {
    const measure = () => {
      // Widths to the fraction of a pixel, rounded so the links never take more room than counted.
      const widths = [...(ruler.current?.children ?? [])].map(child => Math.ceil(child.getBoundingClientRect().width));
      const available = (slot.current?.getBoundingClientRect().width ?? 0) - BAR_MEASUREMENT_SAFETY_MARGIN;
      // The gap is in rem, so it widens with a larger text setting: read it rather than assume it.
      const gap = ruler.current ? parseFloat(getComputedStyle(ruler.current).columnGap) || BAR_GAP : BAR_GAP;
      const fit = linksThatFit(widths, candidates.map(link => link.bar ?? Infinity), available, Math.ceil(gap));
      const next = new Set(fit.map(index => candidates[index].href));
      setInBar(previous => (previous.size === next.size && [...next].every(href => previous.has(href)) ? previous : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    if (slot.current) observer.observe(slot.current);
    if (ruler.current) observer.observe(ruler.current);
    return () => observer.disconnect();
    // The candidates change only with their labels.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labels]);

  const menuButtonProps = {
    type: 'button' as const,
    'aria-label': menuOpen ? t('landing_menu_close', { defaultValue: 'Close menu' }) : t('landing_menu_open', { defaultValue: 'Open menu' }),
    'aria-expanded': menuOpen,
    'data-landing-menu-button': '',
    onClick: toggleMenu,
  };

  return (
    <>
      {/* Dims the page and covers the floating assistant button (z-[60]); a click outside closes the menu. */}
      {menuOpen && (
        <div data-testid="landing-menu-backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-[65] bg-black/40" />
      )}
      {/* Laid out as the app's own header (AppHeader), so the logo is in the same place on both:
          full width, the same edges, 64px tall with its line, below the notch, and from 768px the
          menu button before the logo. */}
      <nav aria-label={t('landing_nav_main', { defaultValue: 'Main' })}
        className={`fixed top-0 start-0 end-0 ${menuOpen ? 'z-[70]' : 'z-50'} pt-[env(safe-area-inset-top)] bg-[#0d1a14]/90 backdrop-blur border-b border-white/[0.08]`}>
        <div className="w-full px-3 sm:px-5 h-[calc(4rem-1px)] flex items-center justify-between gap-1 sm:gap-4">
          {/* When the bar is short of room (a narrow phone, a long sign-up label, a wider font),
              this group gives way first (shrink-[999]), down to the logo alone (min-w-7); from
              768px, down to the menu button and the logo (40 + 8 + 28px). */}
          <div className="flex min-w-7 md:min-w-[76px] shrink-[999] items-center gap-1 sm:gap-2">
            <button {...menuButtonProps} className={`hidden md:flex h-10 w-10 ${MENU_BUTTON}`}>
              {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              aria-label={t('app_title')}
              className="flex min-w-0 items-center text-start rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {/* The name sits beside the logo while there is room for all of it; with less, it
                  wraps to a second line, which is clipped, so the logo stands alone. The button
                  keeps the name as its accessible name either way. */}
              <span data-testid="landing-logo-and-name" className="flex h-7 min-w-0 flex-wrap items-center gap-x-2 sm:gap-x-2.5 overflow-hidden">
                <img src={LOGO_ICON_SRC} alt="" width={28} height={28} className="w-7 h-7 shrink-0 object-contain" />
                <span className="whitespace-nowrap text-base font-medium leading-7 text-white">{t('app_title')}</span>
              </span>
            </button>
          </div>

          {/* The room for links: whatever the logo and the buttons leave. Phones use the menu. */}
          <div ref={slot} data-testid="landing-bar-links" className="relative hidden sm:flex flex-1 min-w-0 items-center justify-center gap-6">
            {candidates.filter(link => inBar.has(link.href)).map(link => (
              <a key={link.href} href={link.href} onClick={e => handleLinkClick(e, link.href)} className={BAR_LINK}>
                {link.label}
              </a>
            ))}
            {/* An unseen copy of every candidate, to measure: not read out, not focusable, takes no room. */}
            <div aria-hidden="true" className="absolute start-0 top-0 h-0 w-0 overflow-hidden invisible pointer-events-none">
              <div ref={ruler} className="flex w-max gap-6">
                {candidates.map(link => <span key={link.href} className={`${BAR_LINK} shrink-0`}>{link.label}</span>)}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <LanguageSwitcher compact />
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="hidden sm:inline-flex h-9 items-center whitespace-nowrap px-3 text-sm text-[#9db2a6] hover:text-white transition-colors"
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
            {/* Some sections are only in the menu, so there is a menu button at every width: here
                on phones, before the logo from 768px. */}
            <button {...menuButtonProps} className={`flex md:hidden h-9 w-9 ${MENU_BUTTON}`}>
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
              className="bg-[#0d1a14] border-b border-white/[0.08] max-h-[calc(100dvh-4rem-env(safe-area-inset-top))] overflow-y-auto"
            >
              <div className="w-full px-3 sm:px-5 py-4">
                <nav aria-label={t('landing_nav_sections', { defaultValue: 'Page sections' })} className="flex flex-col">
                  {links.filter(link => !inBar.has(link.href)).map(link => (
                    <a
                      key={link.href}
                      href={link.href}
                      onClick={e => handleLinkClick(e, link.href)}
                      className="py-2.5 text-base text-[#e6eee9] hover:text-white"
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
