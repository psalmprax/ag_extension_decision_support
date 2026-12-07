import { query } from '@/services/databaseService';
import { REAL_WORLD_EMAIL_DOMAIN, REAL_WORLD_REGIONS, REAL_WORLD_TENANT_ID } from '@/seed/realWorldSeed';
import { logger } from '@/utils/logger';

/**
 * The test population (the real-world fixtures that user stories run on, on stage and
 * production) and the demo records carry well-formed phone numbers, and a stranger may own
 * any of them. No SMS or WhatsApp message may reach them, whichever feature sends it: this
 * is the last check before a message leaves, in smsService and whatsappService.
 *
 * A number is reserved when it falls in one of the number blocks the test and demo seeds use
 * (and the user stories draw new numbers from), or belongs to a farmer
 * or account in the fixture tenant, a demo farmer or account, a farmer whose own account or
 * officer is one of those, or an account on the fixture email domain.
 */

/** The number as dialled internationally: digits only, without a leading 00. */
const digitsOf = (phone: string): string => phone.replace(/\D/g, '').replace(/^00/, '');

/**
 * The blocks the fixture seed (+254 711 000 xxx, +265 991 000 xxx) and the demo seed
 * (+254 712 345 6xx) number people from. The user stories create people inside them too, so a
 * message to anyone a test made is refused whatever path sends it and however new the record
 * is. A real person who owns one of these numbers gets no message from the platform; the
 * message is recorded as not sent.
 */
export const RESERVED_NUMBER_BLOCKS: readonly string[] = ['254711000', '265991000', '2547123456'];

const SEEDED_NUMBERS: ReadonlySet<string> = new Set(
  REAL_WORLD_REGIONS.flatMap(region => [region.manager.phone, region.officer.phone, ...region.farmers.map(f => f.phone)])
    .map(digitsOf)
);

/** Kenya and Malawi, the countries of the blocks: 12 digits internationally, 0 + 9 digits locally. */
const BLOCK_COUNTRY_CODES = ['254', '265'];

/** The number in international form, and, for a local 0… number, as it would be in each block's country. */
function internationalForms(digits: string): string[] {
  if (digits.length === 10 && digits.startsWith('0')) return BLOCK_COUNTRY_CODES.map(code => `${code}${digits.slice(1)}`);
  return [digits];
}

const inReservedBlock = (digits: string): boolean => internationalForms(digits).some(number =>
  SEEDED_NUMBERS.has(number) || (number.length === 12 && RESERVED_NUMBER_BLOCKS.some(block => number.startsWith(block))));

const RESERVED_NUMBERS_SQL = `
  WITH reserved_accounts AS (
    SELECT u.id, u.phone FROM users u
     WHERE COALESCE(u.is_demo, false) OR u.tenant_id = $1::uuid OR lower(u.email) LIKE $2
  )
  SELECT f.phone FROM farmers f
   WHERE f.phone IS NOT NULL
     AND (COALESCE(f.is_demo, false) OR f.tenant_id = $1::uuid
          OR f.user_id IN (SELECT id FROM reserved_accounts)
          OR f.assigned_officer_id IN (SELECT id FROM reserved_accounts))
  UNION
  SELECT phone FROM reserved_accounts WHERE phone IS NOT NULL`;

/** One farmer, by id: whether it is a test or demo farmer (a farmer registered a moment ago is not in the cached list yet). */
const RESERVED_FARMER_SQL = `
  SELECT (COALESCE(f.is_demo, false) OR f.tenant_id = $2::uuid OR EXISTS (
            SELECT 1 FROM users u
             WHERE u.id IN (f.user_id, f.assigned_officer_id)
               AND (COALESCE(u.is_demo, false) OR u.tenant_id = $2::uuid OR lower(u.email) LIKE $3)
         )) AS reserved
    FROM farmers f WHERE f.id = $1::uuid`;

const REFRESH_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cached: { numbers: ReadonlySet<string>; loadedAt: number } | null = null;
let loading: Promise<ReadonlySet<string>> | null = null;

async function loadReservedNumbers(): Promise<ReadonlySet<string>> {
  const { rows } = await query<{ phone: string }>(RESERVED_NUMBERS_SQL, [REAL_WORLD_TENANT_ID, `%${REAL_WORLD_EMAIL_DOMAIN}`]);
  return new Set(rows.map(row => digitsOf(row.phone)).filter(Boolean));
}

/** The reserved numbers, refreshed at most once a minute. Throws when they have never loaded. */
async function reservedNumbers(): Promise<ReadonlySet<string>> {
  if (cached && Date.now() - cached.loadedAt < REFRESH_MS) return cached.numbers;
  loading ??= loadReservedNumbers()
    .then(numbers => {
      cached = { numbers, loadedAt: Date.now() };
      return numbers;
    })
    .finally(() => { loading = null; });
  try {
    return await loading;
  } catch (error) {
    if (cached) {
      logger.warn('Reserved recipients: refresh failed, using the last list', error);
      return cached.numbers;
    }
    throw error;
  }
}

/**
 * Whether a message to this number (for this farmer, when known) must not be sent.
 * Fails closed: when the check itself cannot run, the answer is true.
 */
export async function isReservedRecipient(phone: string, farmerId?: string | null): Promise<boolean> {
  const digits = digitsOf(phone);
  if (inReservedBlock(digits)) return true;
  try {
    if ((await reservedNumbers()).has(digits)) return true;
    if (farmerId && UUID.test(farmerId)) {
      const { rows } = await query<{ reserved: boolean }>(RESERVED_FARMER_SQL, [farmerId, REAL_WORLD_TENANT_ID, `%${REAL_WORLD_EMAIL_DOMAIN}`]);
      if (rows[0]?.reserved === true) return true;
    }
    return false;
  } catch (error) {
    logger.error('Reserved recipients: check failed, not sending', error);
    return true;
  }
}

/** Test hook: forget the cached list. */
export function resetReservedRecipients(): void {
  cached = null;
  loading = null;
}
