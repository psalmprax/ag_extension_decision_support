import { describe, it, expect } from 'vitest';
import type { User as ApiUser } from '@ag-extension/shared/api';
import { toStoreUser } from '../useAppAuth';

describe('toStoreUser', () => {
  const profile: ApiUser = {
    id: 'u1', email: 'officer@example.org', firstName: 'Grace', lastName: 'Wanjiru', role: 'extension_officer',
    region: null, phone: null, country: 'Kenya', planName: 'Pro', serviceAccess: ['chat'],
  };

  it('leaves out an empty region or phone instead of storing null', () => {
    const user = toStoreUser(profile);
    expect(user.region).toBeUndefined();
    expect(user.phone).toBeUndefined();
  });

  it('keeps every other field as the server sent it, including ones beyond the schema', () => {
    const sent = { ...profile, region: 'Rift Valley', phone: '+254711000301', profileSettings: { areaUnit: 'acres' as const }, timeZone: 'Africa/Nairobi' };
    expect(toStoreUser(sent)).toEqual(sent);
  });
});
