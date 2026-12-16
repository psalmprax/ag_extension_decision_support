import apiClient from '@/api/client';
import type { SavedProtocol } from './savedProtocols';
import { workflowActorArgs } from './workflowRecoveryJournal';

/** Require the exact acknowledged workflow revision, never an assumed success. */
export function confirmedVersion(value: unknown, id: string | undefined, expected: number): number {
  if (!value || typeof value !== 'object') throw new Error('Workflow write was not confirmed');
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id || (id !== undefined && row.id !== id)
      || typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version !== expected) {
    throw new Error('Workflow write was not confirmed');
  }
  return row.version;
}

/** Explicit recovery settles the key before allowing another write. A returned
 * current receipt may become obsolete during the subsequent detail lookup. */
export async function recoverCommittedWorkflow(requestKey: string, actorId?: string, role?: string, tenantId?: string | null): Promise<SavedProtocol | undefined> {
  const { data: receiptResponse } = await apiClient.post<{ data: { resolution: 'settled' } | { id: string; version: number; status: string } }>(
    '/workflows/write-receipt', { requestKey, settle: true }, ...workflowActorArgs(actorId, role, tenantId),
  );
  const receipt = receiptResponse?.data;
  if (receipt && 'resolution' in receipt && receipt.resolution === 'settled') return undefined;
  if (!receipt || !('id' in receipt) || typeof receipt.id !== 'string' || !receipt.id
      || !Number.isSafeInteger(receipt.version) || receipt.version < 1
      || !['draft', 'published'].includes(receipt.status)) throw new Error('Current workflow receipt unavailable');
  try {
  const { data: response } = await apiClient.get<{ data: SavedProtocol }>(`/workflows/${encodeURIComponent(receipt.id)}`, ...workflowActorArgs(actorId, role, tenantId));
  const protocol = response?.data;
  confirmedVersion(protocol, receipt.id, receipt.version);
  if (!protocol || protocol.status !== receipt.status || !Array.isArray(protocol.stepsJson)
      || typeof protocol.title !== 'string' || typeof protocol.category !== 'string'
      || (protocol.description !== null && typeof protocol.description !== 'string')) {
    throw new Error('Current workflow receipt unavailable');
  }
  return protocol;
  } catch { return undefined; } // Key is already terminal; review the current saved revision.
}
