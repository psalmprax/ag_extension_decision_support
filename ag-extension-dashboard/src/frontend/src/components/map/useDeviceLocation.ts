import { useEffect, useRef } from 'react';

type LatLng = [number, number];

interface DeviceLocationActions {
  /** Puts the "your location" marker there without moving the map. */
  mark: (at: LatLng) => void;
  /** Puts the marker there and moves the map to it. */
  moveTo: (at: LatLng) => void;
}

/**
 * When the browser already allows location, shows where the device is. With farms on the map only
 * the marker is placed, so the map keeps showing the farms; with no farms the map moves there.
 * Never asks for permission: the "show my location" button does that.
 */
export function useDeviceLocation(hasFarmers: boolean, actions: DeviceLocationActions): void {
  const latest = useRef({ hasFarmers, ...actions });
  useEffect(() => {
    latest.current = { hasFarmers, ...actions };
  });

  useEffect(() => {
    if (!('geolocation' in navigator) || !('permissions' in navigator)) return;
    let permissionStatus: PermissionStatus | undefined;
    let cancelled = false;
    const showIfAllowed = () => {
      if (permissionStatus?.state !== 'granted' || cancelled) return;
      navigator.geolocation.getCurrentPosition(
        pos => {
          if (cancelled) return;
          const at: LatLng = [pos.coords.latitude, pos.coords.longitude];
          if (latest.current.hasFarmers) latest.current.mark(at);
          else latest.current.moveTo(at);
        },
        error => console.warn('Device location unavailable:', error.message),
        { timeout: 5000, maximumAge: 60000 },
      );
    };
    navigator.permissions.query({ name: 'geolocation' }).then(result => {
      if (cancelled) return;
      permissionStatus = result;
      result.addEventListener('change', showIfAllowed);
      showIfAllowed();
    }).catch(error => console.warn('Location permission could not be read:', error));
    return () => {
      cancelled = true;
      permissionStatus?.removeEventListener('change', showIfAllowed);
    };
  }, []);
}
