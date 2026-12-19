import { createHash } from 'node:crypto';
import { withTransaction } from '@/services/databaseService';
import type { AuthenticatedRequestUser } from '@/types/rowTypes';
import type { PoolClient } from 'pg';

type Execute = <T>(sql: string, params: unknown[]) => Promise<{ rows: T[] }>;
type Revision = { id: string; version: number };
type Outcome<T> = { kind: 'ok'; row: T } | { kind: 'conflict' | 'unavailable' };

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : item);
}

async function lockWorkflowAccount(client: PoolClient, actor: AuthenticatedRequestUser, expectedTenant?: string | null, presentedTokenHash?: string) {
    // Hold the current account snapshot until the receipt/write commits.
    const current = await client.query<{ role: string; tenant_id: string | null }>(
      `SELECT role, tenant_id FROM users WHERE id = $1 AND is_active IS TRUE AND is_demo IS FALSE
        AND (CASE WHEN role = 'agent' THEN 'extension_officer' ELSE role END) = $2
        AND role IN ('admin', 'regional_manager', 'extension_officer', 'agent')
        AND (role = 'admin' OR tenant_id IS NOT NULL) FOR SHARE`,
      [actor.userId, actor.role],
    );
    const account = current.rows[0];
    if (!account) return { kind: 'unavailable' } as const;
    if (expectedTenant !== undefined && account.tenant_id !== expectedTenant) return { kind: 'conflict' } as const;
    // Lock the presented session row after the account row. A committed DB
    // revocation must win before a later keyed mutation or wait for this one.
    if (presentedTokenHash) {
      const session = await client.query(
        `SELECT id FROM user_sessions WHERE token_hash = $1 AND user_id = $2
           AND is_revoked IS FALSE AND expires_at > clock_timestamp() FOR SHARE`,
        [presentedTokenHash, actor.userId],
      );
      if (!session.rows.length) return { kind: 'unavailable' } as const;
    }
    return { kind: 'ok', account } as const;
}

/** Legacy operations still require the same current account and session
 * authorization. Keep their response contract but hold the locks until commit.
 */
export async function executeWorkflowOperation<T>(
  actor: AuthenticatedRequestUser | undefined,
  operation: (execute: Execute) => Promise<T | undefined>,
  expectedTenant?: string | null,
  presentedTokenHash?: string,
): Promise<Outcome<T>> {
  if (!actor || actor.isDemo) return { kind: 'unavailable' };
  return withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '10s'");
    const authorization = await lockWorkflowAccount(client, actor, expectedTenant, presentedTokenHash);
    if (authorization.kind !== 'ok') return { kind: authorization.kind };
    const execute: Execute = async <R>(sql: string, params: unknown[]) => {
      const result = await client.query(sql, params);
      return { rows: result.rows as R[] };
    };
    const row = await operation(execute);
    return row === undefined ? { kind: 'unavailable' } : { kind: 'ok', row };
  });
}

/**
 * A keyed write commits its receipt and mutation in the same transaction.
 * Replay only a still-current revision, under current authorization. Never
 * retain a historical copy of advisory content in the receipt table.
 */
export async function executeWorkflowWrite<T extends Revision>(
  actor: AuthenticatedRequestUser | undefined,
  requestKey: string | undefined,
  operation: string,
  payload: unknown,
  write: (execute: Execute) => Promise<T | undefined>,
  expectedTenant?: string | null,
  presentedTokenHash?: string,
): Promise<Outcome<T>> {
  if (!requestKey) return executeWorkflowOperation(actor, write, expectedTenant, presentedTokenHash);
  if (!actor || actor.isDemo) return { kind: 'unavailable' };
  const keyHash = digest(requestKey);
  const requestHash = digest(canonical({ operation, payload }));
  return withTransaction(async client => {
    const execute: Execute = async <R>(sql: string, params: unknown[]) => {
      const result = await client.query(sql, params);
      return { rows: result.rows as R[] };
    };
    await client.query("SET LOCAL statement_timeout = '10s'");
    const authorization = await lockWorkflowAccount(client, actor, expectedTenant, presentedTokenHash);
    if (authorization.kind !== 'ok') return { kind: authorization.kind };
    const account = authorization.account;
    const reservation = await client.query(
      `INSERT INTO advisory_workflow_write_identities (created_by, request_key_hash, request_hash)
       VALUES ($1, $2, $3) ON CONFLICT (created_by, request_key_hash) DO NOTHING RETURNING created_by`,
      [actor.userId, keyHash, requestHash],
    );
    if (!reservation.rows.length) {
      const previous = await client.query<{ request_hash: string; workflow_id: string | null; workflow_version: number | null }>(
        `SELECT request_hash, workflow_id, workflow_version FROM advisory_workflow_write_identities
         WHERE created_by = $1 AND request_key_hash = $2`, [actor.userId, keyHash],
      );
      const receipt = previous.rows[0];
      if (!receipt || receipt.request_hash !== requestHash || !receipt.workflow_id || receipt.workflow_version === null) {
        return { kind: 'conflict' };
      }
      const result = await execute<T>(
        `SELECT * FROM advisory_workflows WHERE id = $1 AND version = $2
         AND ($3::boolean OR tenant_id = $4::uuid) FOR SHARE`,
        [receipt.workflow_id, receipt.workflow_version, account.role === 'admin', account.tenant_id],
      );
      const row = result.rows[0];
      return row ? { kind: 'ok', row } : { kind: 'conflict' };
    }
    const row = await write(execute);
    if (!row) {
      // No successful mutation: release this reservation inside the transaction.
      await client.query(
        'DELETE FROM advisory_workflow_write_identities WHERE created_by = $1 AND request_key_hash = $2',
        [actor.userId, keyHash],
      );
      return { kind: 'unavailable' };
    }
    const recorded = await client.query(
      `UPDATE advisory_workflow_write_identities SET workflow_id = $3, workflow_version = $4
        WHERE created_by = $1 AND request_key_hash = $2`,
      [actor.userId, keyHash, row.id, row.version],
    );
    if (recorded.rowCount !== 1) throw new Error('Workflow receipt was not recorded');
    return { kind: 'ok', row };
  });
}

type Settlement = { kind: 'ok'; row: { resolution: 'settled' } | { id: string; version: number; status: string } }
  | { kind: 'conflict' | 'unavailable' };

/** Explicitly retire an unknown key or recover a committed key. The unique
 * reservation serializes with the original writer, including a delayed retry.
 * Tombstones retain no protocol contents, and cannot match a write digest.
 */
export async function settleWorkflowWrite(actor: AuthenticatedRequestUser | undefined, requestKey: string,
  expectedTenant?: string | null, presentedTokenHash?: string): Promise<Settlement> {
  if (!actor || actor.isDemo) return { kind: 'unavailable' };
  const keyHash = digest(requestKey);
  const cancellationHash = digest('workflow-recovery-cancel-v1');
  return withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '10s'");
    const authorization = await lockWorkflowAccount(client, actor, expectedTenant, presentedTokenHash);
    if (authorization.kind !== 'ok') return { kind: authorization.kind };
    const account = authorization.account;
    await client.query(
      `INSERT INTO advisory_workflow_write_identities (created_by, request_key_hash, request_hash)
       VALUES ($1, $2, $3) ON CONFLICT (created_by, request_key_hash) DO NOTHING`,
      [actor.userId, keyHash, cancellationHash],
    );
    const result = await client.query<{ id: string; version: number; status: string }>(
      `SELECT workflow.id, workflow.version, workflow.status
         FROM advisory_workflow_write_identities AS receipt
         JOIN advisory_workflows AS workflow ON workflow.id = receipt.workflow_id
           AND workflow.version = receipt.workflow_version
        WHERE receipt.created_by = $1 AND receipt.request_key_hash = $2
          AND ($3::boolean OR workflow.tenant_id = $4::uuid)
          AND workflow.status IN ('draft', 'published') FOR SHARE OF workflow`,
      [actor.userId, keyHash, account.role === 'admin', account.tenant_id],
    );
    return { kind: 'ok', row: result.rows[0] ?? { resolution: 'settled' } };
  });
}

/** A delete receipt is a content-free tombstone bound to actor, tenant, ID and revision. */
export async function executeWorkflowDelete(
  actor: AuthenticatedRequestUser | undefined,
  requestKey: string | undefined,
  id: string,
  version: number | undefined,
  remove: (execute: Execute) => Promise<{ id: string } | undefined>,
  expectedTenant?: string | null,
  presentedTokenHash?: string,
): Promise<Outcome<{ id: string }>> {
  if (!requestKey) return executeWorkflowOperation(actor, remove, expectedTenant, presentedTokenHash);
  if (!actor || actor.isDemo || version === undefined) return { kind: 'unavailable' };
  const keyHash = digest(requestKey);
  return withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '10s'");
    const authorization = await lockWorkflowAccount(client, actor, expectedTenant, presentedTokenHash);
    if (authorization.kind !== 'ok') return { kind: authorization.kind };
    const requestHash = digest(canonical({ operation: 'delete', id, version, account: authorization.account }));
    const reservation = await client.query(
      `INSERT INTO advisory_workflow_write_identities (created_by, request_key_hash, request_hash)
       VALUES ($1, $2, $3) ON CONFLICT (created_by, request_key_hash) DO NOTHING RETURNING created_by`,
      [actor.userId, keyHash, requestHash],
    );
    if (!reservation.rows.length) {
      const previous = await client.query<{ request_hash: string; workflow_id: string | null; workflow_version: number | null }>(
        'SELECT request_hash, workflow_id, workflow_version FROM advisory_workflow_write_identities WHERE created_by = $1 AND request_key_hash = $2',
        [actor.userId, keyHash],
      );
      const receipt = previous.rows[0];
      return receipt?.request_hash === requestHash && receipt.workflow_id === null && receipt.workflow_version === version
        ? { kind: 'ok', row: { id } } : { kind: 'conflict' };
    }
    const execute: Execute = async <R>(sql: string, params: unknown[]) => ({ rows: (await client.query(sql, params)).rows as R[] });
    const row = await remove(execute);
    if (!row) {
      await client.query('DELETE FROM advisory_workflow_write_identities WHERE created_by = $1 AND request_key_hash = $2', [actor.userId, keyHash]);
      return { kind: 'unavailable' };
    }
    const recorded = await client.query(
      'UPDATE advisory_workflow_write_identities SET workflow_version = $3 WHERE created_by = $1 AND request_key_hash = $2',
      [actor.userId, keyHash, version],
    );
    if (recorded.rowCount !== 1) throw new Error('Workflow delete receipt was not recorded');
    return { kind: 'ok', row };
  });
}
