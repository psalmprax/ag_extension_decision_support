import { create } from 'zustand';
import type { ShareRef } from '@ag-extension/shared/api';

/**
 * Something waiting above a chat's message box: a photo check, or a Knowledge or AI agronomist
 * answer. Kept in memory only (a photo is not stored in the browser), and nothing is sent until
 * the person presses Send there.
 */
export interface PendingShare {
  /** The saved item the server builds the card from; null for a photo check that was not saved. */
  ref: ShareRef | null;
  /** What it is, already in the reader's language ("Photo check: late blight"). */
  title: string;
  /** Put in the message box once, for the sender to read and change. */
  text: string;
  photo: File | null;
  /** Staff sharing something about one farmer: their chat opens (or starts) by itself. */
  farmer?: { id: string; name: string };
}

export const useChatShare = create<{
  pending: PendingShare | null;
  setPending: (pending: PendingShare | null) => void;
  clearPending: (expected: PendingShare) => void;
}>(set => ({
  pending: null,
  setPending: pending => set({ pending }),
  clearPending: expected => set(state => state.pending === expected ? { pending: null } : {}),
}));

/** The photo a check was run on (a base64 data URL), as a file the chat can upload. */
export async function photoFile(dataUrl: string | null): Promise<File | null> {
  const match = dataUrl ? /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(dataUrl) : null;
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const type = match[1].toLowerCase();
    const extension = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
    return new File([bytes], `photo-check.${extension}`, { type });
  } catch (error) {
    console.warn('The checked photo could not be prepared for the chat:', error);
    return null;
  }
}
