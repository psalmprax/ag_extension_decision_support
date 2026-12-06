/**
 * Device GPS helpers for field workflows (e.g. saving a farmer's field
 * location so satellite soil estimates can load). Pure capability wrapper —
 * UI state and persistence stay in the calling component.
 */

export interface GpsFix {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
}

const UNAVAILABLE_MESSAGE =
  'Location is not available on this device — enter the field location on the farmer profile instead.';
const PERMISSION_MESSAGE =
  'Location permission denied — allow it in the browser settings, or enter the field location on the farmer profile.';
const UNREADABLE_MESSAGE = 'Could not read GPS. Try again outdoors with a clear view of the sky.';

/** Why no fix came back, for screens that word it in the user's language. */
export type GpsFailure = 'unavailable' | 'denied' | 'unreadable';

/** A failed fix: `message` is safe to show as it is (English); `kind` says which failure it was. */
export class GpsError extends Error {
  constructor(
    readonly kind: GpsFailure,
    message: string
  ) {
    super(message);
    this.name = 'GpsError';
  }
}

/**
 * Resolves with one GPS fix or rejects with a GpsError whose message is safe
 * to show directly to field users. `maximumAgeMs` is how old a cached fix may be
 * (0: a fresh one, for marking where a farm is).
 */
export function requestGpsFix(timeoutMs = 15000, maximumAgeMs = 60000): Promise<GpsFix> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new GpsError('unavailable', UNAVAILABLE_MESSAGE));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos =>
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyM: typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : null,
        }),
      err => {
        reject(
          err.code === err.PERMISSION_DENIED
            ? new GpsError('denied', PERMISSION_MESSAGE)
            : new GpsError('unreadable', UNREADABLE_MESSAGE)
        );
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maximumAgeMs }
    );
  });
}
