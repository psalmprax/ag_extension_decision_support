import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { LanguageProvider } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { DashboardToolbar } from '@/components/dashboard/DashboardToolbar';

vi.mock('@/demo', () => ({ useDemoMode: () => ({ isDemo: false }) }));
vi.mock('@/components/chat/UnreadCount', () => ({ UnreadCount: () => <span data-testid="unread" /> }));

const officer = { id: 'o-1', email: 'o@example.test', firstName: 'Amina', lastName: 'K', role: 'extension_officer' as const };

async function renderToolbar(user: Record<string, unknown>) {
  act(() => useAppStore.setState({ user: user as never }));
  await act(async () => {
    render(<LanguageProvider><DashboardToolbar farmers={[]} /></LanguageProvider>);
  });
}

describe('dashboard quick actions and the plan', () => {
  beforeEach(() => act(() => useAppStore.setState({ user: null })));

  it('marks a button whose screen is not in the account, as the tab bar does', async () => {
    // A Free account: field visits and farmer messages are paid services.
    await renderToolbar({ ...officer, planName: 'Free' });
    expect(screen.getByRole('button', { name: /Plan visits.*Not included in your account yet/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Farmer messages.*Not included in your account yet/ })).toBeInTheDocument();
    // No unread count on a screen the account cannot open.
    expect(screen.queryByTestId('unread')).toBeNull();
  });

  it('leaves the buttons plain where the account includes them', async () => {
    await renderToolbar({ ...officer, planName: 'Pro' });
    expect(screen.getByRole('button', { name: 'Plan visits' })).toBeInTheDocument();
    expect(screen.queryByText('Not included in your account yet')).toBeNull();
    expect(screen.getByTestId('unread')).toBeInTheDocument();
  });

  it('follows a service the administrator opened to a Free account', async () => {
    await renderToolbar({ ...officer, planName: 'Free', serviceAccess: ['field_visits'] });
    expect(screen.getByRole('button', { name: 'Plan visits' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Farmer messages.*Not included/ })).toBeInTheDocument();
  });
});

describe('which screens are outside the plan', () => {
  it("locks a Free farmer's AI agronomist, as their tab bar does, and never an administrator's", async () => {
    const { renderHook } = await import('@testing-library/react');
    const { useIsTabLocked } = await import('@/hooks/useIsTabLocked');
    act(() => useAppStore.setState({ user: { id: 'f-1', email: 'f@example.test', firstName: 'G', lastName: 'W', role: 'farmer', planName: 'Free' } as never }));
    expect(renderHook(() => useIsTabLocked()).result.current('aiassistant')).toBe(true);
    expect(renderHook(() => useIsTabLocked()).result.current('knowledge')).toBe(false);
    act(() => useAppStore.setState({ user: { id: 'a-1', email: 'a@example.test', firstName: 'A', lastName: 'O', role: 'admin' } as never }));
    expect(renderHook(() => useIsTabLocked()).result.current('visits')).toBe(false);
  });
});
