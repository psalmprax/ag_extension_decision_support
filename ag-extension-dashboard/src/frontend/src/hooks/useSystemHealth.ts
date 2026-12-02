import { useQuery } from '@tanstack/react-query';
import apiClient from '@/api/client';
import { useDemoMode } from '@/demo';
import { hasAuthSession } from '@/hooks/useAppAuth';

/** What GET /health reports: an overall status and each dependency's state. */
export interface SystemHealth {
  /** 'healthy', 'degraded', 'healthy (warmup)' or 'starting (warmup)'; an unhealthy server answers 503. */
  status?: string;
  environment?: string;
  /** Seconds since the server started. */
  uptime?: number;
  services?: Record<string, string | undefined>;
}

const DEMO_HEALTH: SystemHealth = {
  status: 'healthy',
  environment: 'demo-sandbox',
  uptime: 1234567,
  services: { database: 'connected', cache: 'connected' },
};

/**
 * The server's health, checked every 30 seconds. Every caller shares one query, so the
 * dashboard's health card and the map's status badge never disagree or double the requests.
 */
export function useSystemHealth() {
  const { isDemo } = useDemoMode();
  return useQuery<SystemHealth>({
    queryKey: ['active-pulse-health', isDemo],
    queryFn: async () => {
      if (isDemo) return DEMO_HEALTH;
      const res = await apiClient.get<SystemHealth>('/health');
      return res.data;
    },
    enabled: isDemo || hasAuthSession(),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

export type SystemStatus = 'online' | 'degraded' | 'down' | 'offline' | 'checking';

/** One word for the system's state, as far as this browser can tell. */
export function systemStatus(input: { browserOnline: boolean; isError: boolean; health?: SystemHealth }): SystemStatus {
  if (!input.browserOnline) return 'offline';
  if (input.isError) return 'down';
  if (!input.health?.status) return 'checking';
  return input.health.status.startsWith('healthy') ? 'online' : 'degraded';
}
