import { create } from 'zustand';

/** A photo check a farmer wants their officer to see: the photo and a short summary to send with it. */
export interface PhotoCheckHandoff {
  text: string;
  photo: File | null;
}

/**
 * Carries a check from Disease diagnosis to My officer. Kept in memory only (a photo is not
 * stored in the browser), and nothing is sent until the farmer presses Send there.
 */
export const usePhotoCheckHandoff = create<{
  handoff: PhotoCheckHandoff | null;
  setHandoff: (handoff: PhotoCheckHandoff | null) => void;
}>(set => ({
  handoff: null,
  setHandoff: handoff => set({ handoff }),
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
