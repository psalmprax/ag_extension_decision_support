import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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
      useTabUrlSync({ activeTab, setActiveTab, signedIn: true, onUnknownPath: vi.fn() });
      useRoleTabGuard(activeTab, setActiveTab, FARMER_MENU, true, PATH_TO_TAB[pathname]);
      return { activeTab, pathname };
    },
    { wrapper }
  );
}

describe('a farmer opening a link on a phone', () => {
  it('lands on the screen the link names, even with the default officer tab stored', async () => {
    // A new phone stores the default 'dashboard', which farmers cannot open.
    const { result } = openAsFarmer('/knowledge', 'dashboard');
    await act(async () => {});
    expect(result.current).toEqual({ activeTab: 'knowledge', pathname: '/knowledge' });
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
    expect(result.current).toEqual({ activeTab: 'farmer_dashboard', pathname: '/dashboard' });
  });
});
