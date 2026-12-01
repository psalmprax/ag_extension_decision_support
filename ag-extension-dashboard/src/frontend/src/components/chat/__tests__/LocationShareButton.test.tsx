import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import toast from 'react-hot-toast';
import { useChatShare } from '@/store/chatShare';
import { LocationShareButton } from '../LocationShareButton';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

type Success = (position: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;
type Failure = (error: { message: string }) => void;

function phoneLocation(answer: (ok: Success, fail: Failure) => void) {
  const getCurrentPosition = vi.fn(answer);
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  return getCurrentPosition;
}

afterEach(() => {
  useChatShare.setState({ pending: null });
  vi.mocked(toast.error).mockClear();
});

describe('sharing where the farmer is', () => {
  it('puts the place above the message box, and sends nothing yet', () => {
    const ask = phoneLocation(ok => ok({ coords: { latitude: -0.303123, longitude: 36.080987, accuracy: 8.6 } }));
    render(<LocationShareButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Share my location' }));
    expect(ask).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), expect.objectContaining({ enableHighAccuracy: true }));
    expect(useChatShare.getState().pending).toEqual({
      ref: { kind: 'location', lat: -0.303123, lng: 36.080987, accuracy: 9 },
      title: 'My location',
      text: 'Here is where I am now.',
      photo: null,
    });
  });

  it('says how to fix it when the place cannot be read', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    phoneLocation((_ok, fail) => fail({ message: 'User denied Geolocation' }));
    render(<LocationShareButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Share my location' }));
    expect(useChatShare.getState().pending).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Your location could not be read. Turn on location and try again.');
  });
});
