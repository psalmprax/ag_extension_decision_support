import { query } from '@/services/databaseService';
import { phoneVariants } from '@/services/country/phone';

/**
 * The recipients (as given) whose farmer sent STOP. A broadcast is a notice, and STOP ends
 * notices; the confirmation tells the farmer their officer can still answer their messages, so
 * one-to-one texts are not affected.
 *
 * Numbers match on digits, as the other farmer-by-phone lookups do (checkMessageAccess): a
 * stored "+254 711 000 101" or "0711-000-101" is the same number, and a recipient listed twice in
 * two spellings is left out both times.
 */
export async function optedOutRecipients(recipients: readonly string[]): Promise<Set<string>> {
    const recipientsByDigits = new Map<string, Set<string>>();
    for (const to of recipients) {
        for (const variant of phoneVariants(to)) {
            const digits = variant.replace(/\D/g, '');
            if (!digits) continue;
            const spellings = recipientsByDigits.get(digits) ?? new Set<string>();
            spellings.add(to);
            recipientsByDigits.set(digits, spellings);
        }
    }
    if (recipientsByDigits.size === 0) return new Set();
    const { rows } = await query<{ digits: string }>(
        `SELECT regexp_replace(phone, '\\D', '', 'g') AS digits
           FROM farmers
          WHERE sms_opt_out = true
            AND phone IS NOT NULL
            AND regexp_replace(phone, '\\D', '', 'g') = ANY($1)`,
        [[...recipientsByDigits.keys()]],
    );
    const optedOut = new Set<string>();
    for (const row of rows) {
        for (const to of recipientsByDigits.get(row.digits) ?? []) optedOut.add(to);
    }
    return optedOut;
}
