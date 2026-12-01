import { query } from '@/services/databaseService';

/** A farmer thread is open (active) until an officer marks it resolved. */
export const THREAD_STATUSES = ['active', 'resolved'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const isThreadStatus = (value: unknown): value is ThreadStatus =>
  typeof value === 'string' && (THREAD_STATUSES as readonly string[]).includes(value);

/**
 * Mark a farmer thread resolved (recording when, for the time to resolution) or open it again.
 * Returns the new status, or null when there is no such farmer thread.
 */
export async function setThreadStatus(conversationId: string, status: ThreadStatus): Promise<ThreadStatus | null> {
  // $2 is cast once to text: used both as the varchar column's value and in a comparison,
  // Postgres would otherwise deduce two types for it and refuse the statement.
  const { rows } = await query<{ status: ThreadStatus }>(
    `UPDATE chat_conversations
        SET status = $2::text, ended_at = CASE WHEN $2::text = 'resolved' THEN NOW() ELSE NULL END
      WHERE id = $1 AND kind = 'farmer_thread'
      RETURNING status`,
    [conversationId, status],
  );
  return rows[0]?.status ?? null;
}

/** A farmer writing again reopens a resolved thread, so it is not counted as resolved. */
export async function reopenOnFarmerMessage(conversationId: string): Promise<void> {
  await query(
    `UPDATE chat_conversations SET status = 'active', ended_at = NULL WHERE id = $1 AND status = 'resolved'`,
    [conversationId],
  );
}
