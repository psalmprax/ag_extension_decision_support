import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useAppStore } from '@/store/useAppStore';
import { AnalysisResultsHUD, type ImageAnalysisData } from '../pages/diagnostics/PhotoResult';
import type { DiseaseDiagnosis } from '../api/diseaseService';

vi.mock('@/components/canvas-ui/DiseaseSaliencyCanvas', () => ({ DiseaseSaliencyCanvas: () => <div data-testid="saliency-canvas" /> }));

const provenance = {
  evidenceStatus: 'no_verified_source' as const, source: 'AI vision analysis via AIMixHub', sourceUrl: null, sourceTimestamp: null,
  provider: 'AIMixHub', model: 'vision', generatedAt: '2026-11-28T12:00:00Z',
};
const cause = (disease: string, confidence: number): DiseaseDiagnosis => ({
  disease, confidence, reviewStatus: 'needs_expert_review', provenance, safetyNotice: 'Old per-cause notice', severity: 'mild',
  description: 'A virus spread by whiteflies.', symptoms: ['Yellow and green patterns'], treatment: [], prevention: [],
});
const analysis: ImageAnalysisData = {
  overallHealth: 'stressed',
  detectedCrop: 'cassava',
  diseases: [cause('Cassava mosaic disease', 0.3), cause('Cassava brown streak disease', 0.2)],
  nutrientDeficiencies: ['Nitrogen deficiency'],
  recommendations: ['server text'],
  stepKeys: ['monitor', 'do_not_move', 'record', 'no_product_from_photo', 'check_moisture', 'test_before_fertiliser'],
  confidence: 0.45, reviewStatus: 'needs_expert_review', provenance,
  validation: { status: 'not_tested', samples: 0, accuracy: null },
};
const asRole = (role: string) => useAppStore.setState({ user: { id: 'u1', email: 'u@example.org', role, firstName: 'Test' } as never });
const show = (cropType = 'cassava') => render(
  <AnalysisResultsHUD imageAnalysis={analysis} imagePreview="data:image/png;base64,AA" offlineQueued={false} getSeverityColor={() => ''} cropType={cropType} />,
);

afterEach(() => useAppStore.setState({ user: null }));

describe('a photo result, for the person reading it', () => {
  it('gives a farmer the likeliest cause, what to do today and a way to ask their officer', () => {
    asRole('farmer');
    show();
    expect(screen.getByRole('heading', { name: 'Most likely' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Possible cassava mosaic disease' })).toBeInTheDocument();
    expect(screen.getByText('Other possibilities (2)')).toBeInTheDocument();
    expect(screen.getByText('Crop in the photo: cassava')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What to do today' })).toBeInTheDocument();
    expect(screen.queryByText(/Record the crop, growth stage/)).not.toBeInTheDocument();
    expect(screen.queryByText(/AIMixHub/)).not.toBeInTheDocument();
    expect(screen.queryByText('Old per-cause notice')).not.toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(screen.getByRole('note')).toHaveTextContent('Not yet tested on labelled photos of this crop and problem. This is what the photo suggests, not a confirmed diagnosis. Ask your extension officer to confirm it');
    fireEvent.click(screen.getByRole('button', { name: 'Ask my officer about this' }));
    expect(useAppStore.getState().activeTab).toBe('officerchat');
  });

  it('gives an officer every possibility, the signs, the source and all the steps', () => {
    asRole('extension_officer');
    show();
    expect(screen.getByRole('heading', { name: 'Possible cassava mosaic disease' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Possible cassava brown streak disease' })).toBeInTheDocument();
    expect(screen.getAllByText('Signs: Yellow and green patterns')).toHaveLength(2);
    expect(screen.getByText(/AIMixHub/)).toBeInTheDocument();
    expect(screen.getByText(/Record the crop, growth stage/)).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Confirm it on the farm before advising treatment');
    expect(screen.queryByRole('button', { name: 'Ask my officer about this' })).not.toBeInTheDocument();
  });

  it('says so when the photo does not look like the crop that was typed', () => {
    asRole('extension_officer');
    show('maize');
    expect(screen.getByText('You entered maize. Check the crop before you rely on this result.')).toBeInTheDocument();
  });
});
