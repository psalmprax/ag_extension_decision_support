import { useQuery } from '@tanstack/react-query';
import apiClient from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { workflowActorArgs } from './workflowRecoveryJournal';

export interface SavedProtocol {
  id: string;
  title: string;
  description: string | null;
  category: string;
  status: 'draft' | 'published';
  version: number;
  stepsJson: unknown[];
  updatedAt: string;
}

export const SAVED_PROTOCOLS_KEY = ['advisory-workflows'];

/** Protocols saved by this organisation, newest first. */
export function useSavedProtocols() {
  const actorId = useAppStore(state => state.user?.id);
  const role = useAppStore(state => state.user?.role);
  const tenantId = useAppStore(state => state.user?.tenantId);
  return useQuery({
    queryKey: [...SAVED_PROTOCOLS_KEY, actorId ?? null, role ?? null, tenantId === undefined ? 'unknown' : tenantId],
    queryFn: async () => (await apiClient.get<{ data: SavedProtocol[] }>('/workflows', ...workflowActorArgs(actorId, role, tenantId))).data.data,
  });
}
