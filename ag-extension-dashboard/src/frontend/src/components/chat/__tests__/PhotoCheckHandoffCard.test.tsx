import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { usePhotoCheckHandoff } from '@/store/photoCheckHandoff';
import { uploadFile } from '@/api/uploadService';
import { sendThreadMessage } from '@/api/chatbotService';
import { PhotoCheckHandoffCard } from '../PhotoCheckHandoffCard';

vi.mock('@/api/uploadService', () => ({ uploadFile: vi.fn().mockResolvedValue({ id: 'up-1' }) }));
vi.mock('@/api/chatbotService', () => ({ sendThreadMessage: vi.fn().mockResolvedValue({}) }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

function Harness({ onSent }: { onSent: (id: string) => void }) {
  const [caption, setCaption] = useState('');
  return (
    <>
      <PhotoCheckHandoffCard
        resolveTarget={async () => ({ conversationId: 'conv-1', farmerId: 'farmer-1' })}
        caption={caption}
        setCaption={setCaption}
        language="en"
        onSent={onSent}
      />
      <input aria-label="Message" value={caption} onChange={e => setCaption(e.target.value)} />
    </>
  );
}

afterEach(() => {
  usePhotoCheckHandoff.setState({ handoff: null });
  vi.clearAllMocks();
});

describe('a photo check carried to My officer', () => {
  it('puts the summary in the message to change, and sends it with the photo only when the farmer presses Send', async () => {
    usePhotoCheckHandoff.setState({ handoff: { text: 'I checked a photo of my cassava.', photo: new File(['x'], 'photo-check.jpg', { type: 'image/jpeg' }) } });
    const onSent = vi.fn();
    render(<Harness onSent={onSent} />);
    const message = screen.getByLabelText('Message');
    expect(message).toHaveValue('I checked a photo of my cassava.');
    expect(uploadFile).not.toHaveBeenCalled();
    fireEvent.change(message, { target: { value: 'I checked a photo of my cassava. Leaves are yellow.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to my officer' }));
    await waitFor(() => expect(sendThreadMessage).toHaveBeenCalledWith('conv-1', 'I checked a photo of my cassava. Leaves are yellow.', 'en', ['up-1']));
    expect(uploadFile).toHaveBeenCalledWith(expect.any(File), 'farmer-1');
    expect(onSent).toHaveBeenCalledWith('conv-1');
    expect(usePhotoCheckHandoff.getState().handoff).toBeNull();
  });

  it('can be dropped without sending anything', () => {
    usePhotoCheckHandoff.setState({ handoff: { text: 'Summary', photo: new File(['x'], 'p.jpg', { type: 'image/jpeg' }) } });
    render(<Harness onSent={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Do not send this check' }));
    expect(usePhotoCheckHandoff.getState().handoff).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveValue('');
    expect(sendThreadMessage).not.toHaveBeenCalled();
  });
});
