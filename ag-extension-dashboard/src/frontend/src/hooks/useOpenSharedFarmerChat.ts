import { useEffect, useRef } from 'react';
import type { Farmer } from '@/types/dashboard';
import { useChatShare, type PendingShare } from '@/store/chatShare';

/** Opens or starts a farmer's chat. */
export type StartFarmerChat = (farmer: Farmer) => Promise<boolean>;

/**
 * Staff sharing something about one farmer (a visit): that farmer's chat opens, or starts,
 * once per share, so the item waits above the right message box.
 */
export function useOpenSharedFarmerChat(openFarmerId: string | undefined, startChat: StartFarmerChat | undefined): void {
  const pending = useChatShare(s => s.pending);
  const opened = useRef<PendingShare | null>(null);
  useEffect(() => {
    const farmer = pending?.farmer;
    if (!pending || !farmer || !startChat || opened.current === pending) return;
    opened.current = pending;
    if (openFarmerId === farmer.id) return;
    const [firstName = '', ...rest] = farmer.name.trim().split(/\s+/);
    void startChat({ id: farmer.id, firstName, lastName: rest.join(' ') });
  }, [pending, openFarmerId, startChat]);
}
