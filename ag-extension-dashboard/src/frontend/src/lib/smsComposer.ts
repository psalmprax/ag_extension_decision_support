import { useAppStore } from '@/store/useAppStore';

/** About two SMS segments: longer drafts are shortened, and the person can edit before sending. */
export const SMS_DRAFT_MAX = 300;

/** Plain text for an SMS: no markdown emphasis or headings, one line, at most SMS_DRAFT_MAX. */
export function smsDraft(text: string): { body: string; shortened: boolean } {
  const plain = text.replace(/\*\*|__|^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= SMS_DRAFT_MAX) return { body: plain, shortened: false };
  return { body: `${plain.slice(0, SMS_DRAFT_MAX - 1).trimEnd()}…`, shortened: true };
}

/**
 * Opens the SMS page with this text in its message box. Nothing is sent: the person picks
 * who gets it and presses Send there. Returns whether the text was shortened.
 */
export function openSmsComposer(text: string): boolean {
  const { body, shortened } = smsDraft(text);
  const store = useAppStore.getState();
  store.setPendingSMS({ phone: '', message: body });
  store.setActiveTab('sms');
  return shortened;
}
