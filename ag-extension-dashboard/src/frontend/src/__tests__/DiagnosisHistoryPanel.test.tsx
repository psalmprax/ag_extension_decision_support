import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { DiagnosisHistoryPanel } from '../pages/diagnostics/DiagnosisHistoryPanel';
import { getDiagnosisHistory } from '../api/diseaseService';

vi.mock('../api/diseaseService', () => ({ getDiagnosisHistory: vi.fn() }));

const renderPanel = (props: Parameters<typeof DiagnosisHistoryPanel>[0] = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DiagnosisHistoryPanel {...props} />
    </QueryClientProvider>
  );
};

const entry = (id: string, diseaseLabel: string, hasResult: boolean) => ({
  id, farmerId: null, district: 'Kabale', crop: 'cassava', diseaseLabel, confidence: 0.6,
  source: 'ai_vision', createdAt: '2026-11-30T05:00:00.000Z', hasResult,
});
const page = (items: ReturnType<typeof entry>[], offset = 0) => ({ success: true, data: { items, limit: 20, offset } });

describe('diagnosis history panel', () => {
  it('lists the caller diagnoses with match strength, crop, district and source', async () => {
    vi.mocked(getDiagnosisHistory).mockResolvedValue({
      success: true,
      data: {
        items: [{
          id: 'd1',
          farmerId: null,
          district: 'Nakuru',
          crop: 'maize',
          diseaseLabel: 'Fall armyworm',
          confidence: 0.92,
          source: 'extension_tool',
          createdAt: '2026-11-18T09:30:00.000Z',
          hasResult: false,
        }],
        limit: 20,
        offset: 0,
      },
    });

    renderPanel();

    expect(await screen.findByText('Possible fall armyworm')).toBeInTheDocument();
    // Said in words, as on the result screen, not as a precise-looking 92.0%.
    expect(screen.getByText(/How sure: .* \(92%\)/)).toBeInTheDocument();
    expect(screen.getByText(/maize · Nakuru/)).toBeInTheDocument();
    expect(screen.getByText(/extension tool/)).toBeInTheDocument();
  });

  it('states that nothing is recorded yet when the history is empty', async () => {
    vi.mocked(getDiagnosisHistory).mockResolvedValue({
      success: true,
      data: { items: [], limit: 20, offset: 0 },
    });

    renderPanel();

    expect(await screen.findByText(/No diagnoses recorded yet/)).toBeInTheDocument();
  });

  it('opens a saved result when an entry is picked, and says when only the summary was kept', async () => {
    vi.mocked(getDiagnosisHistory).mockResolvedValue(page([entry('d1', 'Cassava leaf spot', true), entry('d2', 'Cassava mosaic disease', false)]));
    const onOpen = vi.fn();

    renderPanel({ onOpen, openedId: null });

    fireEvent.click(await screen.findByRole('button', { name: /Possible cassava leaf spot/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }));
    // Checks from before full results were kept list the summary only, and cannot be opened.
    expect(screen.queryByRole('button', { name: /Possible cassava mosaic disease/ })).not.toBeInTheDocument();
    expect(screen.getByText('Summary only')).toBeInTheDocument();
  });

  it('marks the entry whose result is open', async () => {
    vi.mocked(getDiagnosisHistory).mockResolvedValue(page([entry('d1', 'Cassava leaf spot', true)]));

    renderPanel({ onOpen: vi.fn(), openedId: 'd1' });

    expect(await screen.findByRole('button', { name: /Possible cassava leaf spot/ })).toHaveAttribute('aria-current', 'true');
  });

  it('searches the history by problem, crop or district', async () => {
    vi.mocked(getDiagnosisHistory).mockResolvedValue(page([entry('d1', 'Cassava leaf spot', true)]));

    renderPanel({ onOpen: vi.fn() });
    await screen.findByText('Possible cassava leaf spot');

    vi.mocked(getDiagnosisHistory).mockResolvedValue(page([]));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search your diagnoses' }), { target: { value: 'maize' } });

    await waitFor(() => expect(getDiagnosisHistory).toHaveBeenLastCalledWith(20, undefined, 'maize', 0));
    expect(await screen.findByText('No diagnoses match “maize”.')).toBeInTheDocument();
  });

  it('shows older checks a page at a time, after the ones already listed', async () => {
    const first = Array.from({ length: 20 }, (_, i) => entry(`a${i}`, `Problem ${i}`, true));
    vi.mocked(getDiagnosisHistory)
      .mockResolvedValueOnce(page(first))
      .mockResolvedValueOnce(page([entry('b0', 'Older problem', true)], 20));

    renderPanel({ onOpen: vi.fn() });
    await screen.findByText('Possible problem 19');

    fireEvent.click(screen.getByRole('button', { name: 'Show older checks' }));

    expect(await screen.findByText('Possible older problem')).toBeInTheDocument();
    expect(getDiagnosisHistory).toHaveBeenLastCalledWith(20, undefined, undefined, 20);
    expect(screen.getByText('Possible problem 0')).toBeInTheDocument();
    // A short page is the last one.
    expect(screen.queryByRole('button', { name: 'Show older checks' })).not.toBeInTheDocument();
  });
});
