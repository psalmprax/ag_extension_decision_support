import { describe, it, expect } from 'vitest';
import { leavesForLogin } from '@/api/client';

describe('where a lost session sends the page', () => {
  it('sends a signed-in screen to sign in', () => {
    expect(leavesForLogin('/dashboard')).toBe(true);
    expect(leavesForLogin('/my-officer')).toBe(true);
  });

  it('leaves public pages where they are', () => {
    expect(leavesForLogin('/')).toBe(false);
    expect(leavesForLogin('/login')).toBe(false);
  });

  it('leaves a video-call link to send the farmer to sign in itself and bring them back to the call', () => {
    // Reloaded to /login, the way back was lost and the farmer landed on their dashboard.
    expect(leavesForLogin('/tele-call/tele-89eee549d34d00af1e932d0b4cef8869')).toBe(false);
  });
});
