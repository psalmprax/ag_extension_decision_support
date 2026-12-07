import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import apiClient from '@/api/client';
import { casesForFarmer, resetDecisionCasesSwitch } from '../decisionCasesApi';

vi.mock('@/api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const notFound = (data: Record<string, unknown>) =>
  new AxiosError('Not found', '404', undefined, undefined, { status: 404, statusText: 'Not Found', data, headers: {}, config: { headers: new AxiosHeaders() } });

beforeEach(() => {
  vi.clearAllMocks();
  resetDecisionCasesSwitch();
});

describe('casesForFarmer', () => {
  it('reads "turned off" from the server\'s code, and asks only once a session', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(notFound({ error: 'Decision cases are not enabled', code: 'DECISION_CASES_DISABLED' }));
    expect(await casesForFarmer('farmer-1')).toBeNull();
    expect(await casesForFarmer('farmer-2')).toBeNull();
    expect(apiClient.get).toHaveBeenCalledTimes(1);
  });

  it('treats any other 404 as an error, whatever its message says', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(notFound({ error: 'Decision cases are not enabled' }));
    await expect(casesForFarmer('farmer-1')).rejects.toBeInstanceOf(AxiosError);
  });
});
