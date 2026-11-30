import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useDeviceLocation } from '../useDeviceLocation';

const KAMPALA = { coords: { latitude: 0.35, longitude: 32.58 } } as GeolocationPosition;

function allowLocation(state: PermissionState) {
  const getCurrentPosition = vi.fn((ok: PositionCallback) => ok(KAMPALA));
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  Object.defineProperty(navigator, 'permissions', {
    value: { query: vi.fn().mockResolvedValue({ state, addEventListener: vi.fn(), removeEventListener: vi.fn() }) },
    configurable: true,
  });
  return getCurrentPosition;
}

describe('useDeviceLocation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks the device but keeps the map on the farms when there are farms', async () => {
    allowLocation('granted');
    const mark = vi.fn();
    const moveTo = vi.fn();
    renderHook(() => useDeviceLocation(true, { mark, moveTo }));
    await waitFor(() => expect(mark).toHaveBeenCalledWith([0.35, 32.58]));
    expect(moveTo).not.toHaveBeenCalled();
  });

  it('moves the map to the device when there are no farms to show', async () => {
    allowLocation('granted');
    const mark = vi.fn();
    const moveTo = vi.fn();
    renderHook(() => useDeviceLocation(false, { mark, moveTo }));
    await waitFor(() => expect(moveTo).toHaveBeenCalledWith([0.35, 32.58]));
    expect(mark).not.toHaveBeenCalled();
  });

  it('never asks for the location by itself', async () => {
    const getCurrentPosition = allowLocation('prompt');
    renderHook(() => useDeviceLocation(true, { mark: vi.fn(), moveTo: vi.fn() }));
    await waitFor(() => expect(navigator.permissions.query).toHaveBeenCalled());
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });
});
