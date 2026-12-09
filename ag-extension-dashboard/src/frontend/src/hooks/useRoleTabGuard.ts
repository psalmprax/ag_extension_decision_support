import { useEffect } from 'react';

/**
 * Tabs opened from inside a page rather than the menu, keyed to the menu page
 * they belong to: a role may open the flow only if it can open that page (a
 * farmer has no Farmers page, so cannot reach farmer registration).
 */
const FLOW_TABS: Record<string, string> = {
  register_farmer: 'portfolio',
  visit_synthesis: 'visits',
};

/**
 * Keeps the user on a tab their role can open. Everyone lands on /dashboard
 * after sign-in, which is the officer dashboard: a farmer saw officer widgets
 * whose data the API then refused, and a role without a dashboard saw a page
 * it has no menu entry for. Such a tab is replaced by the screen the address
 * names, when the role can open it, and otherwise by the role's first menu item
 * (the farmer's own dashboard for farmers).
 *
 * The address matters because this runs in the same pass as the address sync
 * (useTabUrlSync), with the tab as it was before that pass: on a phone that had
 * no farmer tab stored, a farmer opening /knowledge from a link was sent to
 * their dashboard, because this saw the default 'dashboard' and replaced it last.
 */
/** Whether a role whose menu holds these tabs may open this tab (a flow counts as its menu page). */
export function canOpenTab(tab: string, menuTabIds: readonly string[]): boolean {
  const flowPage = FLOW_TABS[tab];
  return menuTabIds.includes(tab) || (flowPage !== undefined && menuTabIds.includes(flowPage));
}

export function useRoleTabGuard(
  activeTab: string,
  setActiveTab: (tab: string) => void,
  menuTabIds: string[],
  signedIn: boolean,
  /** The tab the current address names, if any (PATH_TO_TAB). */
  addressTab?: string
) {
  // A string key keeps the effect from re-running on every render's new array.
  const menuKey = menuTabIds.join('|');
  useEffect(() => {
    const ids = menuKey ? menuKey.split('|') : [];
    if (!signedIn || ids.length === 0) return;
    if (canOpenTab(activeTab, ids)) return;
    setActiveTab(addressTab && ids.includes(addressTab) ? addressTab : ids[0]);
  }, [activeTab, setActiveTab, menuKey, signedIn, addressTab]);
}
