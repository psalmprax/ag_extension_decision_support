import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare } from '@/store/chatShare';
import { CitationList } from '../CitationList';
import { isShareableGuideId } from '../guideIds';

vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const citations = [
  { sourceId: '44444444-4444-4444-8444-444444444444', title: 'Managing fall armyworm in maize', category: 'Pest management', excerpt: 'Walk the field twice a week.', score: 0.82 },
  { sourceId: 'src-2', title: 'Agro Knowledge', category: 'Knowledge Base', excerpt: 'Context without a guide.', score: 0.4 },
];

afterEach(() => {
  useAppStore.setState({ user: null, pendingSMS: null });
  useChatShare.setState({ pending: null });
});

describe('the guides an answer used', () => {
  it('lets staff share a guide into a chat or by SMS, but not a passage with no guide behind it', async () => {
    useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role: 'extension_officer', firstName: 'Test' } as never });
    render(<CitationList citations={citations} />);
    expect(screen.getByText('Guides this answer used (2)')).toBeInTheDocument();
    const guideCard = screen.getByText('Managing fall armyworm in maize').closest('div.p-4') as HTMLElement;
    const contextCard = screen.getByText('Agro Knowledge').closest('div.p-4') as HTMLElement;
    expect(within(contextCard).queryByRole('button', { name: 'Share to chat' })).not.toBeInTheDocument();

    fireEvent.click(within(guideCard).getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().pendingSMS?.message).toBe('Managing fall armyworm in maize: Walk the field twice a week.');
    fireEvent.click(within(guideCard).getByRole('button', { name: 'Share to chat' }));
    await waitFor(() => expect(useChatShare.getState().pending).toEqual({
      ref: { kind: 'guide', id: '44444444-4444-4444-8444-444444444444' },
      title: 'Managing fall armyworm in maize',
      text: 'Here is a guide that may help: Managing fall armyworm in maize',
      photo: null,
    }));
  });

  it('knows which ids name a guide', () => {
    expect(isShareableGuideId('chunk-12:3')).toBe(true);
    expect(isShareableGuideId('src-1')).toBe(false);
    expect(isShareableGuideId("x' OR 1=1")).toBe(false);
  });
});
