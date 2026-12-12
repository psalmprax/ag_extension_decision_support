import { query } from '@/services/databaseService';
import { phoneVariants } from '@/services/country/phone';

/**
 * The recipients (as given) whose farmer sent STOP. A broadcast is a notice, and STOP ends
 * notices; the confirmation tells the farmer their officer can still answer their messages, so
 * one-to-one texts are not affected.
 */
export async function optedOutRecipients(recipients: readonly string[]): Promise<Set<string>> {
    const original = new Map<string, string>();
    for (const to of recipients) {
        for (const variant of phoneVariants(to)) original.set(variant, to);
    }
    if (original.size === 0) return new Set();
    const { rows } = await query<{ phone: string }>(
        'SELECT phone FROM farmers WHERE sms_opt_out = true AND phone = ANY($1::text[])',
        [[...original.keys()]],
    );
    return new Set(rows.map(row => original.get(row.phone)).filter((to): to is string => to !== undefined));
}
