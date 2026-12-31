import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AIResultHeader } from '@/components/KnowledgeBase/AIResultHeader';

describe('knowledge result header', () => {
  it('describes retrieved sources without asserting claim verification and retains callbacks', () => {
    const onToggleSpeech = vi.fn(), onCopy = vi.fn(), onBookmark = vi.fn();
    const props = { isSpeaking: false, copied: false, savedBookmark: false, onToggleSpeech, onCopy, onBookmark };
    const { rerender } = render(<AIResultHeader {...props} result={{ query: 'Soil tests', cached: true, evidenceStatus: 'verified_sources' }} />);
    expect(screen.getByText('Sources retrieved')).toBeInTheDocument();
    expect(screen.getByText('Saved answer')).toBeInTheDocument();
    expect(screen.queryByText('With sources')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Voice Briefing'));
    fireEvent.click(screen.getByTitle('Copy Summary'));
    fireEvent.click(screen.getByTitle('Bookmark Advisory'));
    expect(onToggleSpeech).toHaveBeenCalledTimes(1);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onBookmark).toHaveBeenCalledTimes(1);
    rerender(<AIResultHeader {...props} result={{ evidenceStatus: 'context_only' }} />);
    expect(screen.queryByText('Sources retrieved')).not.toBeInTheDocument();
  });
});
