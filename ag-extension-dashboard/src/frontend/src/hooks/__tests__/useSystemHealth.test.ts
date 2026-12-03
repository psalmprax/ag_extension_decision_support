import { describe, expect, it } from 'vitest';
import { healthCheckNotRunning, systemStatus } from '../useSystemHealth';

describe('the system status shown under the map', () => {
  it('is offline when the browser has no connection, whatever the last check said', () => {
    expect(systemStatus({ browserOnline: false, isError: false, notRunning: false, health: { status: 'healthy' } })).toBe('offline');
  });

  it('is down when the health check fails (an unhealthy server answers 503)', () => {
    expect(systemStatus({ browserOnline: true, isError: true, notRunning: false })).toBe('down');
  });

  it('is still checking before the first answer of a check that is under way', () => {
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: false })).toBe('checking');
  });

  it('is unavailable, not checking, when the check never runs (no session)', () => {
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: true })).toBe('unavailable');
  });

  it('tells a check that is not enabled from one under way or paused offline', () => {
    expect(healthCheckNotRunning({ isPending: true, fetchStatus: 'idle' })).toBe(true);
    expect(healthCheckNotRunning({ isPending: true, fetchStatus: 'fetching' })).toBe(false);
    expect(healthCheckNotRunning({ isPending: true, fetchStatus: 'paused' })).toBe(false);
    expect(healthCheckNotRunning({ isPending: false, fetchStatus: 'idle' })).toBe(false);
  });

  it('is online when the server reports healthy, warm-up included', () => {
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: false, health: { status: 'healthy' } })).toBe('online');
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: false, health: { status: 'healthy (warmup)' } })).toBe('online');
  });

  it('is degraded when some services are down or the server is still starting', () => {
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: false, health: { status: 'degraded' } })).toBe('degraded');
    expect(systemStatus({ browserOnline: true, isError: false, notRunning: false, health: { status: 'starting (warmup)' } })).toBe('degraded');
  });
});
