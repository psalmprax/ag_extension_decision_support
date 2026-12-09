import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAppStore, type User } from '@/store/useAppStore';
import { AppRoot } from '../AppRoot';

const loaded = vi.hoisted(() => ({ signedInApp: 0 }));
// Whether the browser still holds a session cookie; the profile check itself is not under test.
const session = vi.hoisted(() => ({ live: true }));
vi.mock('../hooks/useAppAuth', () => ({
  useAppAuth: () => ({ user: undefined, isOfficer: false }),
  hasAuthSession: () => session.live,
}));
vi.mock('../App', () => {
  loaded.signedInApp += 1;
  return { default: () => <div>signed-in app</div> };
});
vi.mock('../pages/LandingPage', () => ({ LandingPage: () => <div>landing page</div> }));
vi.mock('../pages/Login', () => ({ Login: () => <div>sign-in page</div> }));
vi.mock('../pages/TeleCallJoinPage', async () => {
  const { useParams } = await import('react-router-dom');
  return { TeleCallJoinPage: () => <div>call join page for {useParams().roomId}</div> };
});

const renderAt = (path: string) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[path]}><AppRoot /></MemoryRouter>
  </QueryClientProvider>,
);

describe('AppRoot', () => {
  beforeEach(() => {
    useAppStore.setState({ user: null });
    session.live = true;
  });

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

  it("opens a signed-in farmer's call invite on the join page, not the app", async () => {
    // The farmer is signed in on their phone and taps the officer's link: the app used to say
    // "There is no page at /tele-call/…" and show their officer chat instead.
    const farmer: User = { id: 'f1', firstName: 'Chisomo', lastName: 'Banda', email: 'farmer@example.org', role: 'farmer' };
    useAppStore.setState({ user: farmer });
    renderAt('/tele-call/tele-89eee549d34d00af1e932d0b4cef8869');
    expect(await screen.findByText('call join page for tele-89eee549d34d00af1e932d0b4cef8869')).toBeInTheDocument();
    expect(screen.queryByText('signed-in app')).not.toBeInTheDocument();
  });

  it('signs out a remembered farmer whose session lapsed, on a call link, so the join page asks them to sign in', async () => {
    // Kept signed in without a session, they saw the call page but the call could not connect.
    const farmer: User = { id: 'f1', firstName: 'Chisomo', lastName: 'Banda', email: 'farmer@example.org', role: 'farmer' };
    useAppStore.setState({ user: farmer });
    session.live = false;
    renderAt('/tele-call/tele-89eee549');
    expect(await screen.findByText('call join page for tele-89eee549')).toBeInTheDocument();
    expect(useAppStore.getState().user).toBeNull();
    expect(screen.queryByText('signed-in app')).not.toBeInTheDocument();
  });

  it("keeps a remembered user signed in elsewhere when the cookie is gone: the app's own checks handle that", async () => {
    const farmer: User = { id: 'f1', firstName: 'Chisomo', lastName: 'Banda', email: 'farmer@example.org', role: 'farmer' };
    useAppStore.setState({ user: farmer });
    session.live = false;
    renderAt('/my-officer');
    expect(await screen.findByText('signed-in app')).toBeInTheDocument();
    expect(useAppStore.getState().user).not.toBeNull();
  });

  it('opens a call invite on the join page for a visitor too, who is asked to sign in there', async () => {
    renderAt('/tele-call/tele-89eee549');
    expect(await screen.findByText('call join page for tele-89eee549')).toBeInTheDocument();
  });
});
