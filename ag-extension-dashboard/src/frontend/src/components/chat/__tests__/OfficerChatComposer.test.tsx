import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { OfficerChatComposer } from '../OfficerChatComposer';
import { useChatShare } from '@/store/chatShare';
import type { PhotoTarget } from '../ChatPhotoButton';

vi.mock('../ChatPhotoButton', () => ({ ChatPhotoButton: () => null }));
vi.mock('@/hooks/useThemeClasses', () => ({ useThemeClasses: () => ({ btnClass: '' }) }));
vi.mock('@/lib/LanguageContext', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string, options?: string | ({ defaultValue?: string } & Record<string, unknown>)) => {
      const text = typeof options === 'string' ? options : options?.defaultValue ?? key;
      return typeof options === 'object' ? text.replace(/\{(\w+)\}/g, (_m, name) => String(options[name])) : text;
    },
  }),
}));

/** The message box with "Scout twenty plants" typed; `submitted` receives how it was asked to be sent. */
function renderComposer(submitted = vi.fn(), photoTarget: PhotoTarget | null = null) {
  render(
    <OfficerChatComposer
      value="Scout twenty plants"
      onType={vi.fn()}
      clear={vi.fn()}
      onSubmit={(e, options) => {
        e.preventDefault();
        submitted(options);
      }}
      voiceOpen={false}
      toggleVoice={vi.fn()}
      photoTarget={photoTarget}
      onPhotoSent={vi.fn()}
    />
  );
  return submitted;
}

describe('the officer message box', () => {
  it('sends a plain text reply unless the officer asks for a voice message', () => {
    const submitted = renderComposer();

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(submitted).toHaveBeenLastCalledWith({ speak: false });

    fireEvent.click(screen.getByRole('button', { name: 'Also send as a voice message (WhatsApp)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(submitted).toHaveBeenLastCalledWith({ speak: true });
    expect(screen.getByRole('button', { name: 'Your reply is also sent as a voice message on WhatsApp' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('prevents plain composer submission while a share is pending', () => {
    useChatShare.setState({ pending: { ref: { kind: 'conditions' }, title: 'Field conditions', text: 'Conditions', photo: null } });
    const submitted = renderComposer();
    const form = screen.getByRole('textbox').closest('form')!;

    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.submit(form);

    expect(submitted).not.toHaveBeenCalled();
    useChatShare.setState({ pending: null });
  });

  it('keeps the message box as the only thing named after it', () => {
    renderComposer();
    expect(screen.getByRole('button', { name: 'Speak instead of typing' }).getAttribute('title')).toBe('Speak instead of typing: Message to the farmer');
    expect(screen.getAllByLabelText('Message to the farmer')).toEqual([screen.getByRole('textbox')]);
  });

  it("offers the farmer's field conditions only in a farmer's chat", () => {
    renderComposer();
    expect(screen.queryByRole('button', { name: 'Share field conditions' })).not.toBeInTheDocument();
  });

  it('puts the field conditions above the message box, to send with the reply', () => {
    renderComposer(vi.fn(), { conversationId: 'c1', farmerId: 'f1' });
    fireEvent.click(screen.getByRole('button', { name: 'Share field conditions' }));
    expect(useChatShare.getState().pending).toEqual({
      ref: { kind: 'conditions' }, title: 'Field conditions', text: 'Here are the conditions on your farm now.', photo: null,
    });
    useChatShare.setState({ pending: null });
  });

  it("lets the officer share where they are, but only once a farmer's chat is open", () => {
    renderComposer();
    expect(screen.getByRole('button', { name: 'Share my location' })).toBeDisabled();
    cleanup();
    renderComposer(vi.fn(), { conversationId: 'c1', farmerId: 'f1' });
    expect(screen.getByRole('button', { name: 'Share my location' })).toBeEnabled();
  });
});
