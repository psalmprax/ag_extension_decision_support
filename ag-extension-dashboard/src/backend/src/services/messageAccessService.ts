import { query } from './databaseService';
import { logger } from '@/utils/logger';
import { viewerIsDemo } from '@/services/demoScope';
import { canSeeFarmer } from '@/services/access/farmerScope';
import { DEFAULT_CONVERSATION_KIND, parseConversationKind, type ConversationKind } from '@/services/chat/conversationKind';
import { phoneVariants } from '@/services/country/phone';

/** Error whose `statusCode` the route layer maps to an HTTP response. */
export class MessageAccessError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface MessageRecipient {
  /** Pre-resolved farmer id, if the caller passed one. */
  farmerId?: string | null;
  /** Raw phone number (SMS / WhatsApp). */
  phone?: string | null;
  /** Telegram chat id — resolved through `farmers.notes` LIKE '%tg:<id>%'. */
  telegramChatId?: string | null;
}

export interface MessagePrincipal {
  userId: string;
  role: string;
  region?: string | null;
  tenantId?: string | null;
  isDemo?: unknown;
}

interface FarmerWriteTarget {
  farmer_id: string | null;
  assigned_officer_id: string | null;
  user_id: string | null;
  region: string | null;
  tenant_id: string | null;
  is_active: boolean | null;
}

/**
 * Resolve a write target farmer from the caller's inputs (farmerId, phone, or a
 * Telegram chat id). Returns null when the recipient does not map to any farmer
 * (valid only for admin — officers/managers are denied by checkMessageAccess).
 */
async function resolveTargetFarmer(recipient: MessageRecipient): Promise<FarmerWriteTarget | null> {
  if (recipient.farmerId) {
    const { rows } = await query<FarmerWriteTarget>(
      `SELECT id AS farmer_id, assigned_officer_id, user_id, region, tenant_id, is_active
         FROM farmers WHERE id = $1`,
      [recipient.farmerId]
    );
    return rows[0] ?? null;
  }

  if (recipient.phone) {
    // Accept international, 0-prefixed, or bare forms; match on normalized digits.
    const variants = phoneVariants(recipient.phone).map(v => v.replace(/\D/g, ''));
    // Compare each candidate against the normalized DIGITS of the stored phone,
    // so formatting differences (+, 0-prefix, spaces) don't defeat the lookup.
    const { rows } = await query<FarmerWriteTarget>(
      `SELECT id AS farmer_id, assigned_officer_id, user_id, region, tenant_id, is_active
         FROM farmers
        WHERE phone IS NOT NULL
          AND (regexp_replace(phone, '\\D', '', 'g') = ANY($1))
        LIMIT 1`,
      [variants.map(v => v.replace(/\D/g, ''))]
    );
    return rows[0] ?? null;
  }

  if (recipient.telegramChatId) {
    const { rows } = await query<FarmerWriteTarget>(
      `SELECT id AS farmer_id, assigned_officer_id, user_id, region, tenant_id, is_active
         FROM farmers
        WHERE notes ILIKE '%tg:' || $1 || '%'
        LIMIT 1`,
      [String(recipient.telegramChatId)]
    );
    return rows[0] ?? null;
  }

  return null;
}

/**
 * Resolve a user's region. The JWT does not carry `region`, so it is loaded
 * from the DB on demand; callers may pass it in to skip the lookup.
 */
export async function resolvePrincipalRegion(userId: string): Promise<string | null> {
  const { rows } = await query<{ region: string | null }>(
    'SELECT region FROM users WHERE id = $1',
    [userId]
  );
  return rows[0]?.region ?? null;
}

/**
 * Enforce the outbound-message write scope:
 *  - extension_officer: recipient MUST be one of their assigned farmers; any
 *    other number / farmer / telegram chat id is denied (403).
 *  - regional_manager: recipient must be within their region.
 *  - admin / farmer-on-own-record: allowed.
 *
 * Returns the resolved farmerId (may be null for admins messaging ad-hoc
 * numbers). Throws MessageAccessError with a statusCode otherwise.
 */
export async function checkMessageAccess(
  principal: MessagePrincipal,
  recipient: MessageRecipient
): Promise<string | null> {
  const target = await resolveTargetFarmer(recipient);

  if (!target) {
    // No farmer matched — admins may contact ad-hoc numbers; scoped roles cannot.
    if (principal.role === 'admin') return recipient.farmerId ?? null;
    throw new MessageAccessError('You can only message farmers assigned to you.');
  }

  if (principal.role === 'admin') return target.farmer_id;

  if (principal.role === 'extension_officer') {
    if (target.assigned_officer_id === principal.userId) return target.farmer_id;
    throw new MessageAccessError('You can only message farmers assigned to you.');
  }

  if (principal.role === 'regional_manager') {
    // The farmer's region in the manager's own organisation, by the rule every list uses: a
    // region name is not unique across organisations.
    const visible = Boolean(target.farmer_id) && await canSeeFarmer({ userId: principal.userId, role: principal.role, isDemo: viewerIsDemo(principal) }, target.farmer_id as string);
    if (!visible) {
      throw new MessageAccessError('You can only message farmers within your region.');
    }
    return target.farmer_id;
  }

  // farmer writes to their own officer are handled by the chatbot resolver, not here.
  throw new MessageAccessError('This role cannot message farmers directly.', 403);
}

/**
 * Convenience guard for bulk recipients: verify every target is writable by the
 * principal. Returns the resolved farmerId list aligned to the given recipients,
 * or throws on the first disallowed one.
 */
export async function assertAllRecipientsAllowed(
  principal: MessagePrincipal,
  recipients: Array<{ phone: string; farmerId?: string | null }>
): Promise<Array<string | null>> {
  const resolved: Array<string | null> = [];
  for (const r of recipients) {
    const farmerId = await checkMessageAccess(principal, { farmerId: r.farmerId, phone: r.phone });
    resolved.push(farmerId);
  }
  return resolved;
}

/**
 * Resolve the farmer record id for a farmer user account. Shared by the chat
 * routes and the socket authorization guard so the lookup has one definition.
 */
export async function resolveFarmerId(userId: string): Promise<string | null> {
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM farmers WHERE user_id = $1 OR id = $1 LIMIT 1`,
    [userId]
  );
  return rows[0]?.id || null;
}

interface ConversationOwnershipRow {
  farmer_id: string | null;
  officer_id: string | null;
  region: string | null;
  is_demo: boolean | null;
  kind?: string | null;
}

/** What a caller learns about a conversation it may open. */
export interface ConversationAccess {
  kind: ConversationKind;
}

/**
 * Enforce read/write access to a single conversation.
 *
 *  - admin: unrestricted.
 *  - regional_manager: conversations whose farmer is in the manager's region, in their own organisation.
 *  - extension_officer: conversations they own (officer_id).
 *  - farmer: their own thread (farmer_id, matched via the farmer record or user id).
 *
 * Throws MessageAccessError (404 when the conversation does not exist) so callers
 * cannot distinguish "not yours" from "does not exist".
 */
export async function assertConversationAccess(
  principal: MessagePrincipal,
  conversationId: string
): Promise<ConversationAccess> {
  if (!conversationId) {
    throw new MessageAccessError('Conversation id is required.', 400);
  }
  const { rows } = await query<ConversationOwnershipRow>(
    `SELECT cv.farmer_id, cv.officer_id, cv.kind, f.region, COALESCE(f.is_demo, false) AS is_demo
       FROM chat_conversations cv
       LEFT JOIN farmers f ON f.id = cv.farmer_id
      WHERE cv.id = $1
      LIMIT 1`,
    [conversationId]
  );
  const row = rows[0];
  // A demo/real mismatch reads as "not found", like any conversation you may not see.
  if (!row || Boolean(row.is_demo) !== viewerIsDemo(principal)) {
    throw new MessageAccessError('Conversation not found.', 404);
  }
  const access: ConversationAccess = { kind: parseConversationKind(row.kind) ?? DEFAULT_CONVERSATION_KIND };
  if (access.kind === 'officer_ai') {
    // An officer's private AI chat: its owner and admins only. To everyone
    // else, the farmer it is about included, it does not exist.
    if (principal.role === 'admin' || (principal.role !== 'farmer' && row.officer_id === principal.userId)) return access;
    throw new MessageAccessError('Conversation not found.', 404);
  }
  if (await mayOpenFarmerThread(principal, row)) return access;
  throw new MessageAccessError('You do not have access to this conversation.', 403);
}

async function mayOpenFarmerThread(principal: MessagePrincipal, row: ConversationOwnershipRow): Promise<boolean> {
  if (principal.role === 'admin') return true;
  if (principal.role === 'farmer') {
    const farmerId = (await resolveFarmerId(principal.userId)) ?? principal.userId;
    return row.farmer_id === farmerId || row.officer_id === principal.userId;
  }
  if (principal.role === 'regional_manager') {
    // The farmer's region in the manager's own organisation, by the rule every list uses: a
    // region name is not unique across organisations. A thread with no farmer stays closed.
    if (!row.farmer_id) return false;
    return canSeeFarmer({ userId: principal.userId, role: principal.role, isDemo: viewerIsDemo(principal) }, row.farmer_id);
  }
  return row.officer_id === principal.userId;
}

/** Map an unknown thrown value from these guards into a safe log line. */
export function messageAccessErrorDetail(error: unknown): string {
  if (error instanceof MessageAccessError) return error.message;
  if (error instanceof Error) {
    logger.error('Message access resolution failed:', error);
    return 'Failed to resolve message recipient.';
  }
  return 'Failed to resolve message recipient.';
}