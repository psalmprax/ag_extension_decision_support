import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LayoutDashboard, Users, Camera, BookOpen, Menu, Lock, MessageSquare } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useLanguage } from '@/lib/LanguageContext';
import { triggerHaptic } from '@/lib/haptics';
import { SCREENS_WITH_COMPOSER } from '@/lib/composerScreens';
import { isMenuItemLocked, type PaidService } from '@/lib/planAccess';
import { tabsFitBesideAiButton } from './bottomBarFit';

interface MobileBottomNavProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

interface NavItemConfig {
  id: string;
  label: string;
  icon: React.ElementType;
  isSpecial?: boolean;
  requiresPro?: boolean;
  service?: PaidService;
}

/**
 * One tab: icon over label; the selected one sits on a soft pill, as in the iOS tab bar. Each tab
 * starts at its label's width and shares what is left (flex-auto); when the labels do not all fit,
 * the tabs shrink (min-w-0) and a long label ends in "…", so a long translation never pushes
 * "Menu" out of the bar (it did in about half the languages, beside the AI button).
 */
const TAB_BUTTON =
  'min-w-0 flex-auto flex flex-col items-center justify-center gap-0.5 h-[52px] px-1 rounded-[22px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600';
const TAB_LABEL = 'block max-w-full truncate text-[11px] leading-none';
const tabTone = (isActive: boolean) =>
  isActive
    ? 'text-emerald-800 dark:text-emerald-200 bg-slate-900/[0.06] dark:bg-white/[0.1]'
    : 'text-slate-600 dark:text-theme-text-secondary active:bg-slate-900/[0.05] dark:active:bg-white/[0.06]';

/** The scan tab: same row height as the others, with a filled icon well. */
/** The Pro lock on a tab a Free plan cannot open yet. */
const LockBadge: React.FC = () => (
  <span className="absolute -top-1 -end-1 w-4 h-4 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center">
    <Lock className="w-2.5 h-2.5" aria-hidden="true" />
  </span>
);

const SpecialCenterButton: React.FC<{
  item: NavItemConfig;
  isActive: boolean;
  isLocked: boolean;
  onClick: () => void;
}> = ({ item, isActive, isLocked, onClick }) => {
  const Icon = item.icon;
  return (
    <button onClick={onClick} className={`${TAB_BUTTON} ${tabTone(isActive)}`} aria-label={item.label} aria-current={isActive ? 'page' : undefined}>
      <span className="relative w-7 h-7 flex items-center justify-center">
        <Icon className="w-[22px] h-[22px]" aria-hidden="true" />
        {isLocked && <LockBadge />}
      </span>
      <span data-tab-label className={TAB_LABEL}>{item.label}</span>
    </button>
  );
};

const StandardNavButton: React.FC<{
  item: NavItemConfig;
  isActive: boolean;
  isLocked: boolean;
  onClick: () => void;
}> = ({ item, isActive, isLocked, onClick }) => {
  const Icon = item.icon;
  return (
    <button onClick={onClick} className={`${TAB_BUTTON} ${tabTone(isActive)}`} aria-current={isActive ? 'page' : undefined}>
      <span className="relative w-7 h-7 flex items-center justify-center">
        <Icon className="w-[22px] h-[22px]" aria-hidden="true" />
        {isLocked && <LockBadge />}
      </span>
      <span data-tab-label className={`${TAB_LABEL} ${isActive ? 'font-medium' : ''}`}>{item.label}</span>
    </button>
  );
};

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  setActiveTab,
  sidebarOpen,
  setSidebarOpen,
}) => {
  const user = useAppStore(s => s.user);
  const { t } = useLanguage();


  const handleTabClick = (id: string) => {
    triggerHaptic('light');
    setActiveTab(id);
  };

  // Farmers get their own tabs; the officers' ones would bounce back to their menu.
  const farmerItems: NavItemConfig[] = [
    { id: 'farmer_dashboard', label: t('nav_home', { defaultValue: 'Home' }), icon: LayoutDashboard },
    { id: 'officerchat', label: t('nav_officerchat', { defaultValue: 'My officer' }), icon: MessageSquare, requiresPro: true, service: 'chat' },
    { id: 'disease_diagnosis', label: t('nav_ai_scan', { defaultValue: 'AI scan' }), icon: Camera, requiresPro: true },
    { id: 'knowledge', label: t('nav_knowledge', { defaultValue: 'Knowledge' }), icon: BookOpen },
  ];

  const officerItems: NavItemConfig[] = [
    {
      id: 'dashboard',
      label: t('nav_home', { defaultValue: 'Home' }),
      icon: LayoutDashboard,
      requiresPro: false,
    },
    {
      id: 'portfolio',
      label: t('nav_farmers', { defaultValue: 'Farmers' }),
      icon: Users,
      requiresPro: false,
    },
    {
      id: 'disease_diagnosis',
      label: t('nav_ai_scan', { defaultValue: 'AI scan' }),
      icon: Camera,
      isSpecial: true,
      requiresPro: true,
    },
    {
      id: 'knowledge',
      label: t('nav_knowledge', { defaultValue: 'Knowledge' }),
      icon: BookOpen,
      requiresPro: false,
    },
  ];
  const navItems = user?.role === 'farmer' ? farmerItems : officerItems;

  // A floating capsule above the home indicator. It leaves room on the right for the round AI
  // button, except on screens that have their own message box (no AI button there), and except
  // when the labels would not fit beside it: then the bar takes the whole width and the AI button
  // sits above it (FloatingAIPill reads --ai-button-lift).
  const menuLabel = t('nav_menu', { defaultValue: 'Menu' });
  // Every label as the active tab sets it (font-medium), so the layout does not change with the tab.
  const ruler = useRef<HTMLDivElement>(null);
  const [fitsBeside, setFitsBeside] = useState(true);
  const labelKey = [...navItems.map(item => item.label), menuLabel].join('|');
  useLayoutEffect(() => {
    const measure = () => {
      const labels = [...(ruler.current?.children ?? [])] as HTMLElement[];
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setFitsBeside(tabsFitBesideAiButton(labels.map(label => label.scrollWidth), window.innerWidth, rem));
    };
    measure();
    window.addEventListener('resize', measure);
    // The labels widen once the page's own font has loaded, or with a larger text setting.
    void document.fonts?.ready.then(measure);
    const labels = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    [...(ruler.current?.children ?? [])].forEach(label => labels?.observe(label));
    return () => {
      window.removeEventListener('resize', measure);
      labels?.disconnect();
    };
  }, [labelKey]);
  const aiButtonShown = !SCREENS_WITH_COMPOSER.has(activeTab);
  const aiButtonAbove = aiButtonShown && !fitsBeside;
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--ai-button-lift', aiButtonAbove ? '4.5rem' : '0px');
    return () => {
      root.style.removeProperty('--ai-button-lift');
    };
  }, [aiButtonAbove]);
  const navClass = `md:hidden fixed start-3 ${aiButtonShown && !aiButtonAbove ? 'end-[5.25rem]' : 'end-3'} bottom-[calc(env(safe-area-inset-bottom)+0.625rem)] z-40 ios-glass rounded-[30px] p-1.5`;

  return (
    <nav aria-label={t('nav_mobile_bar', { defaultValue: 'Main' })} data-testid="mobile-tab-bar" className={navClass}>
      <div aria-hidden="true" className="absolute h-0 w-0 overflow-hidden invisible pointer-events-none">
        <div ref={ruler} className="flex w-max">
          {[...navItems.map(item => item.label), menuLabel].map((label, index) => (
            <span key={index} className="text-[11px] leading-none font-medium whitespace-nowrap">{label}</span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-0.5 w-full">
        {navItems.map(item => {
          const isActive = activeTab === item.id;
          const isLocked = isMenuItemLocked(user, item);

          return item.isSpecial ? (
            <SpecialCenterButton
              key={item.id}
              item={item}
              isActive={isActive}
              isLocked={Boolean(isLocked)}
              onClick={() => handleTabClick(item.id)}
            />
          ) : (
            <StandardNavButton
              key={item.id}
              item={item}
              isActive={isActive}
              isLocked={Boolean(isLocked)}
              onClick={() => handleTabClick(item.id)}
            />
          );
        })}

        <button
          onClick={() => {
            triggerHaptic('light');
            setSidebarOpen(!sidebarOpen);
          }}
          className={`${TAB_BUTTON} ${tabTone(sidebarOpen)}`}
          aria-label={t('nav_menu', { defaultValue: 'Menu' })}
          aria-expanded={sidebarOpen}
        >
          <span className="w-7 h-7 flex items-center justify-center">
            <Menu className="w-[22px] h-[22px]" aria-hidden="true" />
          </span>
          <span data-tab-label className={TAB_LABEL}>{menuLabel}</span>
        </button>
      </div>
    </nav>
  );
};

export default MobileBottomNav;
