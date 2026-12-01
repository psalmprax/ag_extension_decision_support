import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { SharedAnswerCard, SharedDiagnosisCard } from '@ag-extension/shared/api';
import { SharedCard } from '../SharedCard';
import { FarmerChatMessage } from '../FarmerChatMessage';

const diagnosis: SharedDiagnosisCard = {
  kind: 'diagnosis', crop: 'tomato', cause: 'Late blight', confidence: 0.6, health: 'diseased',
  stepKeys: ['remove_infected', 'do_not_move', 'record', 'no_product_from_photo'], checkedAt: '2026-12-01T10:00:00Z',
};
const answer: SharedAnswerCard = {
  kind: 'answer', from: 'knowledge', question: 'How do I stop late blight spreading?', answer: 'Remove infected leaves [1].',
  sources: [{ n: 1, title: 'Late blight guide', url: 'https://example.org/blight' }], basis: 'sources', language: 'en', answeredAt: '2026-12-01T10:00:00Z',
};
const steps = () => within(screen.getByRole('list')).getAllByRole('listitem').map(item => item.textContent);

describe('a shared card in the chat', () => {
  it('gives a farmer the farmer steps: hygiene first, the officer\'s steps left out, one line about products', () => {
    render(<SharedCard card={diagnosis} viewer="farmer" />);
    expect(screen.getByText(/^Photo check of tomato/)).toBeInTheDocument();
    expect(screen.getByText('Possibly late blight')).toBeInTheDocument();
    expect(screen.getByText('How sure: somewhat sure (60%)')).toBeInTheDocument();
    expect(steps()).toEqual([
      expect.stringMatching(/^Pick off the worst-affected leaves/),
      expect.stringMatching(/^Do not move plants/),
      'Ask your extension officer before you buy or use any spray or fertilizer.',
    ]);
    expect(screen.getByText('From a photo only, not confirmed by an expert.')).toBeInTheDocument();
  });

  it('gives an officer every step', () => {
    render(<SharedCard card={diagnosis} viewer="officer" />);
    expect(steps()).toHaveLength(4);
    expect(screen.getByText(/^Record the crop, growth stage/)).toBeInTheDocument();
  });

  it('shows an answer with its sources, or a warning when it rests on none', () => {
    const { unmount } = render(<SharedCard card={answer} viewer="farmer" />);
    expect(screen.getByText('From the Knowledge base')).toBeInTheDocument();
    expect(screen.getByText('How do I stop late blight spreading?')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Late blight guide' })).toHaveAttribute('href', 'https://example.org/blight');
    unmount();
    render(<SharedCard card={{ ...answer, from: 'ai_agronomist', basis: 'general', sources: [] }} viewer="farmer" />);
    expect(screen.getByText('From the AI agronomist')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Not from a verified source. Check with your officer before you act on it.');
  });

  it('appears in the message it was shared with', () => {
    render(<FarmerChatMessage viewer="farmer" message={{ id: 'm1', role: 'officer', content: 'Here is what the check found.', metadata: { share: diagnosis } }} />);
    expect(screen.getByText('Here is what the check found.')).toBeInTheDocument();
    expect(screen.getByText('Possibly late blight')).toBeInTheDocument();
  });
});
