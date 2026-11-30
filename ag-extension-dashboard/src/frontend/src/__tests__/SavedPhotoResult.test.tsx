import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SavedPhotoResult } from '../pages/diagnostics/SavedPhotoResult';
import type { ImageAnalysisData } from '../pages/diagnostics/PhotoResult';

vi.mock('@/components/canvas-ui/DiseaseSaliencyCanvas', () => ({
  DiseaseSaliencyCanvas: () => <div data-testid="saliency-canvas" />,
}));

const analysis: ImageAnalysisData = {
  overallHealth: 'stressed',
  diseases: [],
  recommendations: [],
  detectedCrop: 'cassava',
  confidence: 0.7,
  reviewStatus: 'needs_expert_review',
  provenance: {
    evidenceStatus: 'no_verified_source', source: 'AI vision analysis', sourceUrl: null, sourceTimestamp: null,
    provider: null, model: null, generatedAt: '2026-11-30T05:00:00.000Z',
  },
};

describe('a saved photo result opened from the history', () => {
  it('says when it was checked, shows the result without a photo, and closes', () => {
    const onClose = vi.fn();
    render(
      <SavedPhotoResult
        createdAt="2026-11-30T05:00:00.000Z"
        result={{ isLoading: false, isError: false, data: { id: 'd1', createdAt: '2026-11-30T05:00:00.000Z', cropType: 'cassava', analysis }, retry: vi.fn() }}
        onClose={onClose}
        getSeverityColor={() => ''}
      />
    );

    expect(screen.getByText(/^Saved result from /)).toBeInTheDocument();
    expect(screen.getByText('Crop in the photo: cassava')).toBeInTheDocument();
    // The photo itself is not kept, so there is no empty picture frame.
    expect(screen.queryByTestId('saliency-canvas')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close saved result' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('offers to try again when the saved result cannot be loaded', () => {
    const retry = vi.fn();
    render(
      <SavedPhotoResult
        createdAt="2026-11-30T05:00:00.000Z"
        result={{ isLoading: false, isError: true, data: undefined, retry }}
        onClose={vi.fn()}
        getSeverityColor={() => ''}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });
});
