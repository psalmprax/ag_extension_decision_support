/**
 * A new call room: "tele-" and 32 random hex digits, so a link cannot be guessed from a time,
 * a phone number or a farmer's id. The prefix keeps the room on the server's in-memory path,
 * as before: the server only writes rooms whose id is a bare UUID to the database.
 */
export function newCallRoomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `tele-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** The link a farmer opens to join a call. */
export const callInviteLink = (roomId: string): string => `${window.location.origin}/tele-call/${roomId}`;
