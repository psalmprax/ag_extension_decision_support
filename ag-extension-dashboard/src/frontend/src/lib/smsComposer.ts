import { useAppStore } from '@/store/useAppStore';

/** About two SMS segments: longer drafts are shortened, and the person can edit before sending. */
export const SMS_DRAFT_MAX = 300;

/** Plain text for an SMS: no markdown emphasis or headings, one line, at most SMS_DRAFT_MAX. */
export function smsDraft(text: string): { body: string; shortened: boolean } {
  const plain = text.replace(/\*\*|__|^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= SMS_DRAFT_MAX) return { body: plain, shortened: false };
  return { body: `${plain.slice(0, SMS_DRAFT_MAX - 1).trimEnd()}…`, shortened: true };
}

/** Who an SMS is for, when the item is about one farmer. */
export interface SmsRecipient {
  phone?: string | null;
  name?: string;
}

/**
 * Opens the SMS page with this text in its message box (and the farmer's number, when the item
 * is about one farmer). Nothing is sent: the person checks it and presses Send there. Returns
 * whether the text was shortened.
 */
export function openSmsComposer(text: string, recipient?: SmsRecipient): boolean {
  const { body, shortened } = smsDraft(text);
  const store = useAppStore.getState();
  store.setPendingSMS({ phone: recipient?.phone ?? '', ...(recipient?.name ? { name: recipient.name } : {}), message: body });
  store.setActiveTab('sms');
  return shortened;
}
