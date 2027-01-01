import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { useChatShare } from '@/store/chatShare';
import { uploadFile } from '@/api/uploadService';
import { sendThreadMessage } from '@/api/chatbotService';
import { PendingShareCard } from '../PendingShareCard';

vi.mock('@/api/uploadService', () => ({ uploadFile: vi.fn().mockResolvedValue({ id: 'up-1' }) }));
vi.mock('@/api/chatbotService', () => ({ sendThreadMessage: vi.fn().mockResolvedValue({}) }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

function Harness({ onSent }: { onSent: (id: string) => void }) {
  const [caption, setCaption] = useState('');
  return (
    <>
      <PendingShareCard
        resolveTarget={async () => ({ conversationId: 'conv-1', farmerId: 'farmer-1' })}
        caption={caption}
        setCaption={setCaption}
        language="en"
        onSent={onSent}
        sendLabel="Send to my officer"
      />
      <input aria-label="Message" value={caption} onChange={e => setCaption(e.target.value)} />
    </>
  );
}

// The preview boundary is browser-owned. Vitest's JSDOM adapter currently reads
// the removed private Blob._buffer implementation, so stub only object URL
// registration here, not File, its bytes, or the upload/share behavior.
const photo = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'photo-check.jpg', { type: 'image/jpeg' });
const previewUrl = 'blob:pending-share-photo';

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(previewUrl);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

afterEach(() => {
  useChatShare.setState({ pending: null });
  vi.clearAllMocks();
});

describe('something shared, waiting above the message box', () => {
  it('puts the summary in the message to change, and sends it with the photo and its card only on Send', async () => {
    const file = photo();
    useChatShare.setState({ pending: { ref: { kind: 'diagnosis', id: 'report-1' }, title: 'Photo check: cassava mosaic', text: 'I checked a photo of my cassava.', photo: file } });
    const onSent = vi.fn();
    render(<Harness onSent={onSent} />);
    expect(screen.getByText('Photo check: cassava mosaic')).toBeInTheDocument();
    const message = screen.getByLabelText('Message');
    expect(message).toHaveValue('I checked a photo of my cassava.');
    expect(uploadFile).not.toHaveBeenCalled();
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).toHaveBeenCalledWith(file);
    expect(screen.getByRole('img', { name: 'The photo you checked' })).toHaveAttribute('src', previewUrl);
    fireEvent.change(message, { target: { value: 'I checked a photo of my cassava. Leaves are yellow.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to my officer' }));
    await waitFor(() => expect(sendThreadMessage).toHaveBeenCalledWith(
      'conv-1', 'I checked a photo of my cassava. Leaves are yellow.', 'en', ['up-1'], undefined, undefined, { kind: 'diagnosis', id: 'report-1' },
    ));
    expect(uploadFile).toHaveBeenCalledExactlyOnceWith(file, 'farmer-1');
    const uploaded = vi.mocked(uploadFile).mock.calls[0][0];
    expect(uploaded).toBe(file);
    expect(uploaded.name).toBe('photo-check.jpg');
    expect(uploaded.type).toBe('image/jpeg');
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    expect(onSent).toHaveBeenCalledWith('conv-1');
    expect(useChatShare.getState().pending).toBeNull();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(previewUrl));
  });

  it('sends an answer, which has no photo, as a message with its card', async () => {
    useChatShare.setState({ pending: { ref: { kind: 'answer', token: 'signed' }, title: 'Knowledge answer', text: 'Here is some advice.', photo: null } });
    render(<Harness onSent={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send to my officer' }));
    await waitFor(() => expect(sendThreadMessage).toHaveBeenCalledWith(
      'conv-1', 'Here is some advice.', 'en', undefined, undefined, undefined, { kind: 'answer', token: 'signed' },
    ));
    expect(uploadFile).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    await waitFor(() => expect(useChatShare.getState().pending).toBeNull());
  });

  it('does not clear a newer share or its caption when an older send completes', async () => {
    let finishSend!: () => void;
    vi.mocked(sendThreadMessage).mockImplementationOnce(() => new Promise<void>(resolve => { finishSend = resolve; }));
    const first = { ref: { kind: 'answer' as const, token: 'first' }, title: 'First answer', text: 'First caption', photo: null };
    const second = { ref: { kind: 'conditions' as const }, title: 'Field conditions', text: 'Second caption', photo: null };
    useChatShare.setState({ pending: first });
    render(<Harness onSent={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send to my officer' }));
    await waitFor(() => expect(sendThreadMessage).toHaveBeenCalled());

    useChatShare.getState().setPending(second);
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Second caption'));
    finishSend();

    await waitFor(() => expect(useChatShare.getState().pending).toBe(second));
    expect(screen.getByLabelText('Message')).toHaveValue('Second caption');
  });

  it('can be dropped without sending anything', () => {
    useChatShare.setState({ pending: { ref: null, title: 'Photo check', text: 'Summary', photo: photo() } });
    render(<Harness onSent={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do not send this' }));
    expect(useChatShare.getState().pending).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveValue('');
    expect(sendThreadMessage).not.toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(previewUrl);
  });
});
