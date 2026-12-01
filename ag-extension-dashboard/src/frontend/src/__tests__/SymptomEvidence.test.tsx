import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SymptomDiagnosisTab } from '../pages/diagnostics/SymptomDiagnosisTab';
import { diagnoseFromSymptoms } from '../api/diseaseService';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare } from '@/store/chatShare';

vi.mock('../api/diseaseService', () => ({ diagnoseFromSymptoms: vi.fn() }));

describe('symptom evidence labeling', () => {
  it('does not call an unverified heuristic result verified even when reviewStatus is ready', async () => {
    vi.mocked(diagnoseFromSymptoms).mockResolvedValue({
      success: true,
      data: [{
        disease: 'Rust', confidence: 0.9, reviewStatus: 'ready',
        provenance: { evidenceStatus: 'no_verified_source', source: 'heuristic', sourceUrl: null,
          sourceTimestamp: null, provider: null, model: null, generatedAt: '2026-01-01' },
        safetyNotice: 'Consult an expert', severity: 'severe', description: 'Spots',
        symptoms: ['spots'], treatment: [], prevention: [],
      }],
    });
    render(<SymptomDiagnosisTab cropType="maize" setCropType={vi.fn()} radiusClass="" btnClass=""
      t={key => key} addNotification={vi.fn()} onViewDiseaseInfo={vi.fn()} getSeverityColor={() => ''} />);
    fireEvent.click(screen.getByRole('button', { name: /Dark dead spots/ }));
    fireEvent.click(screen.getByRole('button', { name: /Check symptoms/i }));
    expect(await screen.findByText('From this check')).toBeInTheDocument();
    expect(screen.getByText('Possible rust')).toBeInTheDocument();
    // A symptom check's "severity" is how well the signs matched, not how serious the disease is.
    expect(screen.queryByText(/How serious/)).not.toBeInTheDocument();
    expect(screen.queryByText('From a checked source')).not.toBeInTheDocument();
  });

  it('uses the crop from the successful check after the editable crop changes', async () => {
    useAppStore.setState({ user: { id: 'farmer-1', email: 'farmer@example.org', role: 'farmer' } as never });
    vi.mocked(diagnoseFromSymptoms).mockResolvedValue({
      success: true,
      reportId: '11111111-1111-4111-8111-111111111111',
      data: [{
        disease: 'Rust', confidence: 0.9, reviewStatus: 'ready',
        provenance: { evidenceStatus: 'verified_source', source: 'guide', sourceUrl: null,
          sourceTimestamp: null, provider: null, model: null, generatedAt: '2026-01-01' },
        safetyNotice: 'Consult an expert', severity: 'severe', description: 'Spots',
        symptoms: ['spots'], treatment: [], prevention: [],
      }],
    });
    const props = {
      setCropType: vi.fn(), radiusClass: '', btnClass: '', t: (key: string) => key,
      addNotification: vi.fn(), onViewDiseaseInfo: vi.fn(), getSeverityColor: () => '',
    };
    const view = render(<SymptomDiagnosisTab {...props} cropType="maize" />);
    fireEvent.click(screen.getByRole('button', { name: /Dark dead spots/ }));
    fireEvent.click(screen.getByRole('button', { name: /Check symptoms/i }));
    await screen.findByText('From a checked source');
    view.rerender(<SymptomDiagnosisTab {...props} cropType="tomato" />);

    fireEvent.click(screen.getByRole('button', { name: 'Ask my officer about this' }));

    await waitFor(() => expect(useChatShare.getState().pending?.title).toBe('Symptom check: rust'));
    expect(useChatShare.getState().pending?.text).toContain('on my maize');
    expect(useChatShare.getState().pending?.text).not.toContain('on my tomato');
    expect(diagnoseFromSymptoms).toHaveBeenCalledWith(['Dark dead spots'], 'maize');
    useAppStore.setState({ user: null });
    useChatShare.setState({ pending: null });
  });
});
