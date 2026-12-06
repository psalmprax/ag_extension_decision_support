import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { newCallRoomId } from './callLinks';

interface CallRoomState {
  /** Room per call key: the officer's id with the farmer's (or the AI panel's) key. */
  rooms: Record<string, string>;
  /** The key's room, made the first time it is needed. */
  ensure: (key: string) => void;
  /** The call was ended for everyone: its link is finished. */
  retire: (key: string) => void;
}

/**
 * Call rooms live outside any one screen, so a link sent to a farmer keeps working when the
 * officer closes the call window, closes the farmer's panel, opens the farmer from somewhere
 * else, or reloads the page. They are kept for the browser tab, not for good.
 */
export const useCallRoomStore = create<CallRoomState>()(
  persist(
    set => ({
      rooms: {},
      ensure: key => set(state => (state.rooms[key] ? state : { rooms: { ...state.rooms, [key]: newCallRoomId() } })),
      retire: key => set(state => {
        const rooms = { ...state.rooms };
        delete rooms[key];
        return { rooms };
      }),
    }),
    { name: 'ag-call-rooms', storage: createJSONStorage(() => sessionStorage), partialize: state => ({ rooms: state.rooms }) },
  ),
);
