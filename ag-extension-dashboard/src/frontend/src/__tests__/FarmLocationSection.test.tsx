import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FarmLocationSection } from '@/components/farmerDetail/FarmLocationSection';
import { parseCoordinates } from '@/lib/farmerLocation';
import { updateFarmer } from '@/api/farmerService';
import { GpsError, requestGpsFix } from '@/lib/geo';
import type { Farmer } from '@/types/dashboard';

vi.mock('@/api/farmerService', () => ({ updateFarmer: vi.fn() }));
vi.mock('@/lib/geo', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/geo')>()),
  requestGpsFix: vi.fn(),
}));

const farmer = {
  id: 'f-2',
  firstName: 'Samuel',
  lastName: 'Kiprop',
  region: 'Rift Valley',
  crops: ['maize'],
  farmSize: 1,
} as Farmer;

function renderSection(subject: Farmer = farmer) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = (next: Farmer) => (
    <QueryClientProvider client={client}>
      <FarmLocationSection farmer={next} radiusClass="rounded-lg" />
    </QueryClientProvider>
  );
  const { rerender } = render(view(subject));
  return { invalidate, rerender: (next: Farmer) => rerender(view(next)) };
}

describe("saving a farm's location from the farmer record", () => {
  beforeEach(() => {
    vi.mocked(updateFarmer).mockReset();
    vi.mocked(requestGpsFix).mockReset();
  });

  it('saves typed coordinates, shows them, and refreshes the farmer lists so the farm reaches the map', async () => {
    vi.mocked(updateFarmer).mockResolvedValue({ success: true, data: farmer });
    const { invalidate } = renderSection();
    expect(
      screen.getByText('No saved location, so this farm is not on the farm map.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enter coordinates' }));
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '-0,2833' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '36.0667' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    await screen.findByText('Location saved. The farm is on the farm map.');
    expect(updateFarmer).toHaveBeenCalledWith('f-2', {
      locationLat: -0.2833,
      locationLng: 36.0667,
    });
    expect(screen.getByText('-0.28330, 36.06670')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['farmers'] });
  });

  it('refuses coordinates out of range without saving', () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Enter coordinates' }));
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '36' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    expect(
      screen.getByText('Enter a latitude from -90 to 90 and a longitude from -180 to 180.')
    ).toBeInTheDocument();
    expect(updateFarmer).not.toHaveBeenCalled();
  });

  it("saves this device's position when the officer is standing on the farm", async () => {
    vi.mocked(requestGpsFix).mockResolvedValue({
      latitude: -0.5,
      longitude: 36.3167,
      accuracyM: 8,
    });
    vi.mocked(updateFarmer).mockResolvedValue({ success: true, data: farmer });
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Use this device’s location' }));

    await screen.findByText('Location saved. The farm is on the farm map.');
    expect(updateFarmer).toHaveBeenCalledWith('f-2', { locationLat: -0.5, locationLng: 36.3167 });
    // A fresh fix, not one cached from earlier.
    expect(requestGpsFix).toHaveBeenCalledWith(15000, 0);
  });

  it.each([
    ['too rough, as on an office laptop', 1500, 'only exact to about 1500 m'],
    ['of unknown accuracy', null, 'did not say how exact its position is'],
  ])('does not mark the farm with a device position %s', async (_case, accuracyM, message) => {
    vi.mocked(requestGpsFix).mockResolvedValue({ latitude: -1.29, longitude: 36.82, accuracyM });
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Use this device’s location' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
    expect(updateFarmer).not.toHaveBeenCalled();
  });

  it('says how to go on when location is turned off for the site', async () => {
    vi.mocked(requestGpsFix).mockRejectedValue(new GpsError('denied', 'English-only message'));
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Use this device’s location' }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Location is turned off for this site.')
    );
    expect(screen.queryByText('English-only message')).toBeNull();
  });

  it('says so when the location could not be saved, and keeps showing none', async () => {
    vi.mocked(updateFarmer).mockRejectedValue(new Error('offline'));
    const { invalidate } = renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Enter coordinates' }));
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '-0.2833' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '36.0667' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Could not save the location.')
    );
    expect(
      screen.getByText('No saved location, so this farm is not on the farm map.')
    ).toBeInTheDocument();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('shows the location of a newer record for the same farmer, as after a refetch', () => {
    const { rerender } = renderSection();
    expect(
      screen.getByText('No saved location, so this farm is not on the farm map.')
    ).toBeInTheDocument();

    rerender({ ...farmer, locationLat: '-0.2833', locationLng: '36.0667' });

    expect(screen.getByText('-0.28330, 36.06670')).toBeInTheDocument();
  });

  it('keeps what the officer is typing when an unrelated field of the farmer changes', () => {
    const { rerender } = renderSection();
    fireEvent.click(screen.getByRole('button', { name: 'Enter coordinates' }));
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '-0.28' } });

    rerender({ ...farmer, crops: ['maize', 'beans'] });

    expect(screen.getByLabelText('Latitude')).toHaveValue('-0.28');
  });

  it('shows a saved location', () => {
    renderSection({
      ...farmer,
      locationLat: '-0.2833',
      locationLng: '36.0667',
    } as unknown as Farmer);
    expect(screen.getByText('-0.28330, 36.06670')).toBeInTheDocument();
  });
});

describe('parseCoordinates', () => {
  it.each([
    ['-0.2833', '36.0667', { lat: -0.2833, lng: 36.0667 }],
    ['-0,2833', '36,0667', { lat: -0.2833, lng: 36.0667 }],
    ['', '36', null],
    ['abc', '36', null],
    ['-91', '36', null],
    ['0', '181', null],
  ])('reads %s, %s', (lat, lng, expected) => {
    expect(parseCoordinates(lat, lng)).toEqual(expected);
  });
});
