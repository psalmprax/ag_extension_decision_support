import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SystemStatusBadge } from '../SystemStatusBadge';
import type { SystemHealth } from '@/hooks/useSystemHealth';

const state = vi.hoisted(() => ({ online: true, data: undefined as SystemHealth | undefined, isError: false, fetchStatus: 'fetching' }));

vi.mock('@/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => state.online }));
vi.mock('@/hooks/useSystemHealth', async importOriginal => ({
  ...(await importOriginal<typeof import('@/hooks/useSystemHealth')>()),
  useSystemHealth: () => ({ data: state.data, isError: state.isError, isPending: !state.data && !state.isError, fetchStatus: state.fetchStatus }),
}));

const badge = () => {
  render(<SystemStatusBadge className="badge" style={{}} labelClassName="" />);
  return screen.getByRole('status');
};

describe('the status badge under the expanded map', () => {
  beforeEach(() => {
    state.online = true;
    state.data = undefined;
    state.isError = false;
    state.fetchStatus = 'fetching';
  });

  it('says the system is online only when the server reports healthy', () => {
    state.data = { status: 'healthy' };
    expect(badge()).toHaveTextContent('System online');
  });

  it('says some services are unavailable when the server is degraded', () => {
    state.data = { status: 'degraded' };
    expect(badge()).toHaveTextContent('Some services unavailable');
  });

  it('says the server is not responding when the check fails', () => {
    state.isError = true;
    expect(badge()).toHaveTextContent('Server not responding');
  });

  it('says the person is offline when the browser has no connection', () => {
    state.online = false;
    state.data = { status: 'healthy' };
    expect(badge()).toHaveTextContent("You're offline");
  });

  it('says it is checking before the first answer, rather than claiming anything', () => {
    expect(badge()).toHaveTextContent('Checking status');
  });

  it('says the status is unavailable when the check never runs, instead of checking forever', () => {
    state.fetchStatus = 'idle';
    expect(badge()).toHaveTextContent('Status unavailable');
  });
});
