import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAppStore, type User } from '@/store/useAppStore';
import { AppRoot } from '../AppRoot';

const loaded = vi.hoisted(() => ({ signedInApp: 0 }));
vi.mock('../App', () => {
  loaded.signedInApp += 1;
  return { default: () => <div>signed-in app</div> };
});
vi.mock('../pages/LandingPage', () => ({ LandingPage: () => <div>landing page</div> }));
vi.mock('../pages/Login', () => ({ Login: () => <div>sign-in page</div> }));

const renderAt = (path: string) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[path]}><AppRoot /></MemoryRouter>
  </QueryClientProvider>,
);

describe('AppRoot', () => {
  beforeEach(() => useAppStore.setState({ user: null }));

  it('shows the landing page to a visitor without downloading the signed-in app', async () => {
    renderAt('/');
    expect(await screen.findByText('landing page')).toBeInTheDocument();
    expect(loaded.signedInApp).toBe(0);
  });

  it('shows the sign-in page at /login', async () => {
    renderAt('/login');
    expect(await screen.findByText('sign-in page')).toBeInTheDocument();
  });

  it('opens the signed-in app once there is a user', async () => {
    const officer: User = { id: 'u1', firstName: 'Grace', lastName: 'Wanjiru', email: 'officer@example.org', role: 'extension_officer' };
    useAppStore.setState({ user: officer });
    renderAt('/dashboard');
    expect(await screen.findByText('signed-in app')).toBeInTheDocument();
    expect(loaded.signedInApp).toBe(1);
  });
});
