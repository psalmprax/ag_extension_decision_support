import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { useState, type ReactNode } from 'react';
import { PATH_TO_TAB, useTabUrlSync } from '@/hooks/useTabUrlSync';
import { useRoleTabGuard } from '@/hooks/useRoleTabGuard';

const FARMER_MENU = ['farmer_dashboard', 'aiassistant', 'officerchat', 'knowledge', 'visits', 'fields'];

/** Both hooks as App runs them, in the same order, with real state. */
function openAsFarmer(path: string, storedTab: string) {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
  return renderHook(
    () => {
      const [activeTab, setActiveTab] = useState(storedTab);
      const { pathname } = useLocation();
      const navigate = useNavigate();
      useTabUrlSync({ activeTab, setActiveTab, signedIn: true, onUnknownPath: vi.fn(), menuTabIds: FARMER_MENU });
      useRoleTabGuard(activeTab, setActiveTab, FARMER_MENU, true, PATH_TO_TAB[pathname]);
      return { activeTab, pathname, navigate, setActiveTab };
    },
    { wrapper }
  );
}

describe('a farmer opening a link on a phone', () => {
  it('lands on the screen the link names, even with the default officer tab stored', async () => {
    // A new phone stores the default 'dashboard', which farmers cannot open.
    const { result } = openAsFarmer('/knowledge', 'dashboard');
    await act(async () => {});
    expect(result.current).toMatchObject({ activeTab: 'knowledge', pathname: '/knowledge' });
  });

  it('lands on their own dashboard from the officer dashboard address', async () => {
    const { result } = openAsFarmer('/dashboard', 'dashboard');
    await act(async () => {});
    expect(result.current.activeTab).toBe('farmer_dashboard');
  });

  it('lands on their own dashboard from an address for a screen farmers do not have, and the address follows', async () => {
    const { result } = openAsFarmer('/billing', 'farmer_dashboard');
    await act(async () => {});
    // The address said /billing over the dashboard.
    expect(result.current).toMatchObject({ activeTab: 'farmer_dashboard', pathname: '/dashboard' });
  });

  it('can go back past a link to a screen farmers do not have', async () => {
    const { result } = openAsFarmer('/knowledge', 'knowledge');
    await act(async () => {});
    await act(async () => result.current.navigate('/portfolio'));
    expect(result.current).toMatchObject({ activeTab: 'farmer_dashboard', pathname: '/dashboard' });
    // Back used to land on /portfolio, which sent the farmer to /dashboard again.
    await act(async () => result.current.navigate(-1));
    expect(result.current).toMatchObject({ activeTab: 'knowledge', pathname: '/knowledge' });
  });

  it('still adds a history entry for a screen the farmer picks', async () => {
    const { result } = openAsFarmer('/dashboard', 'farmer_dashboard');
    await act(async () => {});
    await act(async () => result.current.setActiveTab('knowledge'));
    expect(result.current.pathname).toBe('/knowledge');
    await act(async () => result.current.navigate(-1));
    expect(result.current).toMatchObject({ activeTab: 'farmer_dashboard', pathname: '/dashboard' });
  });
});
