import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/lib/LanguageContext';
import { fetchSignedInDevices, signOutDevice, signOutOtherDevices, type SignedInDevice } from '@/api/authService';
import { SignedInDevices } from '../SignedInDevices';

vi.mock('@/api/authService', () => ({ fetchSignedInDevices: vi.fn(), signOutDevice: vi.fn(), signOutOtherDevices: vi.fn() }));

const thisDevice: SignedInDevice = { id: 's1', device: 'Chrome on Windows', ipAddress: '203.0.113.7', location: 'Kampala', createdAt: '2026-11-30T20:00:00Z', isCurrent: true };
const phone: SignedInDevice = { id: 's2', device: 'Chrome on Android', ipAddress: '198.51.100.4', location: null, createdAt: '2026-11-29T08:00:00Z', isCurrent: false };

const renderDevices = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <LanguageProvider><SignedInDevices /></LanguageProvider>
  </QueryClientProvider>,
);

describe('SignedInDevices', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists the devices, marks this one, and signs another out', async () => {
    vi.mocked(fetchSignedInDevices).mockResolvedValue([thisDevice, phone]);
    vi.mocked(signOutDevice).mockResolvedValue();
    renderDevices();
    expect(await screen.findByText('Chrome on Android')).toBeInTheDocument();
    expect(screen.getByText('Current device')).toBeInTheDocument();
    expect(screen.getByText(/Kampala • 203\.0\.113\.7 • Signed in/)).toBeInTheDocument();
    // Only the other device can be signed out from here.
    const signOut = screen.getAllByRole('button', { name: 'Sign out' });
    expect(signOut).toHaveLength(1);
    fireEvent.click(signOut[0]);
    await waitFor(() => expect(vi.mocked(signOutDevice).mock.calls).toEqual([['s2']]));
    await waitFor(() => expect(fetchSignedInDevices).toHaveBeenCalledTimes(2));
  });

  it('signs out every other device at once', async () => {
    vi.mocked(fetchSignedInDevices).mockResolvedValue([thisDevice, phone]);
    vi.mocked(signOutOtherDevices).mockResolvedValue(1);
    renderDevices();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke all other devices' }));
    await waitFor(() => expect(signOutOtherDevices).toHaveBeenCalled());
  });

  it('says when only this device is signed in', async () => {
    vi.mocked(fetchSignedInDevices).mockResolvedValue([thisDevice]);
    renderDevices();
    expect(await screen.findByText('Only this device is signed in.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke all other devices' })).not.toBeInTheDocument();
  });

  it('leaves the device state unknown when the list does not include this device', async () => {
    vi.mocked(fetchSignedInDevices).mockResolvedValue([]);
    renderDevices();
    expect(await screen.findByRole('list')).toBeEmptyDOMElement();
    expect(screen.queryByText('No other devices are signed in.')).not.toBeInTheDocument();
    expect(screen.queryByText('Only this device is signed in.')).not.toBeInTheDocument();
  });

  it('shows a load failure with a way to try again, never an empty list', async () => {
    vi.mocked(fetchSignedInDevices).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([thisDevice]);
    renderDevices();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your signed-in devices.");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Chrome on Windows')).toBeInTheDocument();
  });
});
