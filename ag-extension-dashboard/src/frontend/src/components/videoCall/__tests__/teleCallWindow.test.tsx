import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { TeleCallWindow } from '../TeleCallWindow';

interface CapturedProps {
  farmerId?: string;
  endOnUnmount?: boolean;
  onEnd?: () => void;
  onInCallChange?: (inCall: boolean) => void;
}

// The window's own behaviour is under test here; the call inside it is a stand-in that records
// what the window hands it.
const captured = vi.hoisted(() => ({ props: {} as CapturedProps }));
vi.mock('../../VideoCall', () => ({
  VideoCall: (props: CapturedProps) => {
    captured.props = props;
    return <p>The call</p>;
  },
}));

function openWindow() {
  const onClose = vi.fn();
  const onEnded = vi.fn();
  render(
    <TeleCallWindow roomId="tele-abc" farmerId="farmer-9" withName="Alinafe Kachale (+265 991 234 567)" onClose={onClose} onEnded={onEnded} />,
  );
  return { onClose, onEnded };
}

const pressEscape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

describe('the video call window', () => {
  it('is a labelled dialog that says who the call is with, and hands the call the farmer', async () => {
    openWindow();
    await screen.findByText('The call');
    expect(screen.getByRole('dialog', { name: 'Video call' })).toBeInTheDocument();
    expect(screen.getByText('With Alinafe Kachale (+265 991 234 567)')).toBeInTheDocument();
    // Frame checks during the call are recorded against this farmer.
    expect(captured.props.farmerId).toBe('farmer-9');
    // A farmer's call survives the window closing, so the link they were sent keeps working.
    expect(captured.props.endOnUnmount).toBe(false);
  });

  it('closes with Escape before the call, but never hangs up a live call that way', async () => {
    const { onClose } = openWindow();
    await screen.findByText('The call');

    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => captured.props.onInCallChange?.(true));
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close video call' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ends a call not tied to a farmer when it closes, and says so on the button once the call is live', async () => {
    render(<TeleCallWindow roomId="tele-abc" onClose={vi.fn()} onEnded={vi.fn()} endsOnClose />);
    await screen.findByText('The call');
    expect(captured.props.endOnUnmount).toBe(true);
    expect(screen.getByRole('button', { name: 'Close video call' })).toBeInTheDocument();

    act(() => captured.props.onInCallChange?.(true));
    expect(screen.getByRole('button', { name: 'End call for everyone' })).toBeInTheDocument();
  });

  it('only leaves a farmer’s live call from the close button, and says that', async () => {
    openWindow();
    await screen.findByText('The call');
    act(() => captured.props.onInCallChange?.(true));
    expect(screen.getByRole('button', { name: 'Close video call' })).toBeInTheDocument();
  });

  it('retires the room when the call is ended for everyone', async () => {
    const { onClose, onEnded } = openWindow();
    await screen.findByText('The call');
    act(() => captured.props.onEnd?.());
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});
