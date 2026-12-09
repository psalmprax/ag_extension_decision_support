import { useCallback } from 'react';
import { useAppStore } from '@/store/useAppStore';
import { getNavItems } from '@/config/navItems';
import { isMenuItemLocked } from '@/lib/planAccess';

/**
 * Whether a screen is outside this account's plan, by the same menu entry and rule the tab bar
 * and menu use for their padlocks. Buttons elsewhere that open a screen use it to show the same
 * padlock: the demo dashboard's "Plan visits" and "Farmer messages" opened locked screens without
 * a sign beforehand.
 */
export function useIsTabLocked(): (tab: string) => boolean {
  const user = useAppStore(state => state.user);
  return useCallback(
    (tab: string) => {
      const item = getNavItems().find(entry => entry.id === tab);
      return item ? isMenuItemLocked(user, item) : false;
    },
    [user]
  );
}
