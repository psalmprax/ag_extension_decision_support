import { describe, expect, it } from 'vitest';
import { systemStatus } from '../useSystemHealth';

describe('the system status shown under the map', () => {
  it('is offline when the browser has no connection, whatever the last check said', () => {
    expect(systemStatus({ browserOnline: false, isError: false, health: { status: 'healthy' } })).toBe('offline');
  });

  it('is down when the health check fails (an unhealthy server answers 503)', () => {
    expect(systemStatus({ browserOnline: true, isError: true })).toBe('down');
  });

  it('is still checking before the first answer', () => {
    expect(systemStatus({ browserOnline: true, isError: false })).toBe('checking');
  });

  it('is online when the server reports healthy, warm-up included', () => {
    expect(systemStatus({ browserOnline: true, isError: false, health: { status: 'healthy' } })).toBe('online');
    expect(systemStatus({ browserOnline: true, isError: false, health: { status: 'healthy (warmup)' } })).toBe('online');
  });

  it('is degraded when some services are down or the server is still starting', () => {
    expect(systemStatus({ browserOnline: true, isError: false, health: { status: 'degraded' } })).toBe('degraded');
    expect(systemStatus({ browserOnline: true, isError: false, health: { status: 'starting (warmup)' } })).toBe('degraded');
  });
});
