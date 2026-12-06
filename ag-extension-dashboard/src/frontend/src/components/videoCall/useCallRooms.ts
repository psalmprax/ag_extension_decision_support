import { useCallback, useState } from 'react';
import { useAppStore } from '@/store/useAppStore';
import { useCallRoomStore } from './callRoomStore';

/**
 * Which call window is open, and one room per farmer that lasts until the call is ended for
 * everyone. The rooms are shared by every place a call starts and outlive this screen (see
 * callRoomStore), so a link already sent to the farmer keeps working; ending the call retires
 * it, so the next call gets a new link. Keys are per officer, so another account signing in on
 * the same tab never reuses them.
 */
export function useCallRooms() {
  const userId = useAppStore(s => s.user?.id) ?? 'signed-out';
  const [openKey, setOpenKey] = useState<string | null>(null);
  const roomKey = useCallback((key: string) => `${userId}:${key}`, [userId]);
  const roomId = useCallRoomStore(s => (openKey ? s.rooms[roomKey(openKey)] ?? null : null));

  const open = useCallback((key: string) => {
    useCallRoomStore.getState().ensure(roomKey(key));
    setOpenKey(key);
  }, [roomKey]);

  const close = useCallback(() => setOpenKey(null), []);

  const end = useCallback((key: string) => {
    useCallRoomStore.getState().retire(roomKey(key));
    setOpenKey(null);
  }, [roomKey]);

  /**
   * A new call with a new link, even when an earlier one under this key was never ended (a reload,
   * a closed tab): for a key that is not one farmer, so a link sent to one farmer never opens
   * another's call.
   */
  const openNew = useCallback((key: string) => {
    useCallRoomStore.getState().retire(roomKey(key));
    open(key);
  }, [open, roomKey]);

  return { openKey, roomId, open, openNew, close, end };
}
