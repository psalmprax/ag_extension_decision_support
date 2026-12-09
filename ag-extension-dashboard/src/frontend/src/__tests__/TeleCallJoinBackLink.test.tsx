import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { LanguageProvider } from '@/lib/LanguageContext';
import { TeleCallJoinPage } from '@/pages/TeleCallJoinPage';
import { useAppStore, type User } from '@/store/useAppStore';

// The call itself, reduced to joining it.
vi.mock('@/components/VideoCall', () => ({
  VideoCall: ({ onInCallChange }: { onInCallChange?: (inCall: boolean) => void }) => (
    <button type="button" onClick={() => onInCallChange?.(true)}>Join call</button>
  ),
}));

const farmer = (planName: string): User => ({ id: 'farmer-1', firstName: 'Chisomo', lastName: 'Banda', email: 'chisomo@example.com', role: 'farmer', planName });

async function openLink() {
  render(
    <LanguageProvider>
      <MemoryRouter initialEntries={['/tele-call/tele-89eee549']}>
        <Routes>
          <Route path="/tele-call/:roomId" element={<TeleCallJoinPage />} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe("the call page's way back", () => {
  beforeEach(() => {
    document.cookie = 'ag_csrf=test-token; path=/';
  });

  it('is hidden during the call, where one tap would leave it', async () => {
    useAppStore.setState({ user: farmer('Pro') });
    await openLink();
    expect(screen.getByRole('link', { name: 'My officer' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    expect(screen.queryByRole('link', { name: 'My officer' })).not.toBeInTheDocument();
  });

  it('leads a farmer whose plan locks the officer chat home rather than to the plan card', async () => {
    useAppStore.setState({ user: farmer('Free') });
    await openLink();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByRole('link', { name: 'My officer' })).not.toBeInTheDocument();
  });
});
