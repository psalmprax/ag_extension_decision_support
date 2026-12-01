import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useChatShare } from '@/store/chatShare';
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

afterEach(() => {
  useAppStore.setState({ user: null, pendingSMS: null });
  useChatShare.setState({ pending: null });
});

describe('a photo result, for the person reading it', () => {
  it('gives a farmer the likeliest cause, what to do today and a way to ask their officer', async () => {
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
    // A next step, not a warning: no "not tested" or "not a confirmed diagnosis" labels.
    expect(screen.getByRole('note')).toHaveTextContent('Next step: show this to your extension officer before you treat, and use only products approved in your country, as the label says.');
    expect(screen.getByRole('note')).not.toHaveTextContent(/not yet tested|not a confirmed/i);
    fireEvent.click(screen.getByRole('button', { name: 'Ask my officer about this' }));
    await waitFor(() => expect(useAppStore.getState().activeTab).toBe('officerchat'));
    // The farmer sends it from My officer, with the photo; nothing has been sent yet.
    const pending = useChatShare.getState().pending;
    expect(pending?.text).toBe('I checked a photo of my cassava. The check says it may be cassava mosaic disease (30% sure). Can you confirm what it is?');
    expect(pending?.photo).toBeInstanceOf(File);
    // Not saved (no report id): the photo and message still go, without a card.
    expect(pending?.ref).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send as SMS' })).not.toBeInTheDocument();
  });

  it('lets an officer share a saved check to a farmer\'s chat, or start an SMS from it', async () => {
    asRole('extension_officer');
    render(
      <AnalysisResultsHUD imageAnalysis={{ ...analysis, reportId: 'report-1' }} imagePreview="data:image/png;base64,AA" offlineQueued={false} getSeverityColor={() => ''} cropType="cassava" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send as SMS' }));
    expect(useAppStore.getState().activeTab).toBe('sms');
    expect(useAppStore.getState().pendingSMS?.message).toBe(
      'Photo check on your cassava: it may be cassava mosaic disease (30% sure), not confirmed yet. Please do not buy or use any spray or fertilizer until we have talked.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Share to chat' }));
    await waitFor(() => expect(useAppStore.getState().activeTab).toBe('farmerchat'));
    expect(useChatShare.getState().pending).toMatchObject({
      ref: { kind: 'diagnosis', id: 'report-1' },
      title: 'Photo check: cassava mosaic disease',
      text: expect.stringMatching(/^Here is what the photo check found on your cassava: it may be cassava mosaic disease \(30% sure\)/),
    });
  });

  it('gives an officer every possibility, the signs, the source and all the steps', () => {
    asRole('extension_officer');
    show();
    expect(screen.getByRole('heading', { name: 'Possible cassava mosaic disease' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Possible cassava brown streak disease' })).toBeInTheDocument();
    expect(screen.getAllByText('Signs: Yellow and green patterns')).toHaveLength(2);
    expect(screen.getByText(/AIMixHub/)).toBeInTheDocument();
    expect(screen.getByText(/Record the crop, growth stage/)).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Next step: check the plant on the farm before advising treatment');
    expect(screen.queryByRole('button', { name: 'Ask my officer about this' })).not.toBeInTheDocument();
  });

  it('leads a farmer with steps that stop a disease spreading, and one line about products', () => {
    asRole('farmer');
    render(
      <AnalysisResultsHUD
        imageAnalysis={{ ...analysis, stepKeys: ['remove_infected', 'clean_tools', 'do_not_move', 'check_moisture', 'monitor', 'record', 'test_before_fertiliser', 'no_product_from_photo'] }}
        imagePreview={null} offlineQueued={false} getSeverityColor={() => ''}
      />,
    );
    const stepList = screen.getByRole('heading', { name: 'What to do today' }).nextElementSibling as HTMLElement;
    const steps = within(stepList).getAllByRole('listitem').map(item => item.textContent);
    expect(steps[0]).toMatch(/^Pick off the worst-affected leaves/);
    expect(steps[1]).toMatch(/^Clean your tools, hands and boots/);
    expect(steps.at(-1)).toBe('Ask your extension officer before you buy or use any spray or fertilizer.');
    expect(screen.queryByText(/Do not choose a pesticide/)).not.toBeInTheDocument();
    expect(screen.queryByText(/leaf-tissue test/)).not.toBeInTheDocument();
    expect(screen.queryByText('Look for these in the field')).not.toBeInTheDocument();
  });

  it('gives an officer the signs to look for and the steps without products, for a cause in the disease list', () => {
    asRole('extension_officer');
    const [mosaic, streak] = analysis.diseases;
    render(
      <AnalysisResultsHUD
        imageAnalysis={{
          ...analysis,
          diseases: [{ ...mosaic, reference: { name: 'Mosaic virus', signs: ['Mottled yellow-green pattern on leaves'], nonChemicalSteps: ['Remove and destroy infected plants'] } }, streak],
        }}
        imagePreview={null} offlineQueued={false} getSeverityColor={() => ''}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Look for these in the field' })).toBeInTheDocument();
    expect(screen.getByText('Seen in the photo')).toBeInTheDocument();
    expect(screen.getByText('Known signs of mosaic virus')).toBeInTheDocument();
    expect(screen.getByText('Mottled yellow-green pattern on leaves')).toBeInTheDocument();
    expect(screen.getByText('Steps without products for mosaic virus')).toBeInTheDocument();
    expect(screen.getByText('Remove and destroy infected plants')).toBeInTheDocument();
    expect(screen.getByText('General practice: check it fits this area and crop before you advise it.')).toBeInTheDocument();
    // The seen signs move into the field check; the cause without an entry keeps its own line.
    expect(screen.getAllByText('Signs: Yellow and green patterns')).toHaveLength(1);
    expect(screen.getByText(/Do not choose a pesticide/)).toBeInTheDocument();
  });

  it('shows how often the check was right on labelled photos, once it passed that test, instead of the model’s guess', () => {
    asRole('extension_officer');
    render(
      <AnalysisResultsHUD
        imageAnalysis={{ ...analysis, validation: { status: 'tested', samples: 40, accuracy: 0.91 } }}
        imagePreview={null} offlineQueued={false} getSeverityColor={() => ''}
      />,
    );
    expect(screen.getByText('Right 91% of the time on 40 labelled photos of this crop')).toBeInTheDocument();
    expect(screen.getByText('How sure: unlikely (20%)')).toBeInTheDocument();
  });

  it('says so when the photo does not look like the crop that was typed', () => {
    asRole('extension_officer');
    show('maize');
    expect(screen.getByText('You entered maize. Check the crop before you rely on this result.')).toBeInTheDocument();
  });
});
