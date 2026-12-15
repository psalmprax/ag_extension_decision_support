import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdvisoryStudioPage as Page } from '../pages/AdvisoryStudioPage';
const auth = vi.hoisted(() => ({ actorId: undefined as string | undefined, role: undefined as string | undefined, tenantId: undefined as string | null | undefined }));
vi.mock('@/store/useAppStore', () => ({
  useAppStore: (selector: (state: { user: { id: string; role?: string; tenantId?: string | null } | null }) => unknown) =>
    selector({ user: auth.actorId ? { id: auth.actorId, role: auth.role, tenantId: auth.tenantId } : null }),
}));

/** The page with a fresh query cache (it lists saved protocols). */
function AdvisoryStudioPage() {
  const client = React.useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  return (
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
}
import apiClient from '@/api/client';

vi.mock('@/api/client', () => ({
  default: {
    post: vi.fn(),
    put: vi.fn(),
    get: vi.fn(),
  },
}));

const mockedPost = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const mockedPut = apiClient.put as unknown as ReturnType<typeof vi.fn>;

describe('AdvisoryStudioPage Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.actorId = undefined; auth.role = undefined; auth.tenantId = undefined;
    sessionStorage.clear();
    (apiClient.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { success: true, data: [] } });
    mockedPost.mockResolvedValue({
      data: {
        success: true,
        data: { id: 'wf-test-123', version: 1 },
      },
    });
    mockedPut.mockResolvedValue({
      data: {
        success: true,
        data: { id: 'wf-test-123', version: 2 },
      },
    });
  });

  it('renders initial default maize workflow template and steps', () => {
    render(<AdvisoryStudioPage />);

    expect(screen.getByDisplayValue('Maize and fall armyworm protocol')).toBeInTheDocument();
    expect(screen.getByText('4 steps')).toBeInTheDocument();
    expect(screen.getByText('Crop & phenology phase')).toBeInTheDocument();
    expect(screen.getByText('Fall armyworm severity assessment')).toBeInTheDocument();
    expect(screen.getByText('Mobile PWA preview')).toBeInTheDocument();
  });

  it('switches template when selector changes', () => {
    render(<AdvisoryStudioPage />);

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: 'soil_lime' } });

    expect(screen.getByDisplayValue('Acidic soil remediation & lime advisory')).toBeInTheDocument();
    expect(screen.getByText('Soil pH Sensor Input')).toBeInTheDocument();
    expect(screen.getByText('3 steps')).toBeInTheDocument();
  });

  it('allows adding a new step block from the palette', () => {
    render(<AdvisoryStudioPage />);

    const initialStepCount = screen.getByText('4 steps');
    expect(initialStepCount).toBeInTheDocument();

    const addSoilBlockBtn = screen.getByText('Soil Chemistry & pH');
    fireEvent.click(addSoilBlockBtn);

    expect(screen.getByText('5 steps')).toBeInTheDocument();
  });

  it('allows moving and deleting steps', () => {
    render(<AdvisoryStudioPage />);

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete step' });
    expect(deleteButtons.length).toBe(4);

    fireEvent.click(deleteButtons[0]!);
    expect(screen.getByText('3 steps')).toBeInTheDocument();
  });

  it('handles editing and saving step conditions', () => {
    render(<AdvisoryStudioPage />);

    const editConditionButtons = screen.getAllByText('Edit');
    expect(editConditionButtons.length).toBeGreaterThan(0);

    fireEvent.click(editConditionButtons[0]!);
    const input = screen.getByPlaceholderText("e.g. Crop == 'Maize' or pH < 5.5");
    fireEvent.change(input, { target: { value: 'Severity > 40%' } });

    const saveBtn = screen.getByText('Save');
    fireEvent.click(saveBtn);

    expect(screen.getByText('Severity > 40%')).toBeInTheDocument();
  });

  it('saves draft workflow via API', async () => {
    render(<AdvisoryStudioPage />);

    const saveDraftBtn = screen.getByText('Save draft');
    fireEvent.click(saveDraftBtn);

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/workflows',
        expect.objectContaining({
          title: 'Maize and fall armyworm protocol',
          status: 'draft',
        })
      );
    });

    expect(
      await screen.findByText(/Draft saved/i)
    ).toBeInTheDocument();
  });

  it('publishes workflow to field officers', async () => {
    render(<AdvisoryStudioPage />);

    mockedPost.mockResolvedValueOnce({ data: { success: true, data: { id: 'wf-test-123', version: 1 } } })
      .mockResolvedValueOnce({ data: { success: true, data: { id: 'wf-test-123', version: 2, status: 'published' } } });
    const publishBtn = screen.getByText('Publish');
    fireEvent.click(publishBtn);

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/workflows',
        expect.any(Object)
      );
      expect(mockedPost).toHaveBeenCalledWith(
        '/workflows/wf-test-123/publish',
        expect.objectContaining({ title: 'Maize and fall armyworm protocol', stepsJson: expect.any(Array), expectedVersion: 1 })
      );
    });
  });

  it('publishes the current edits of an existing saved draft', async () => {
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    fireEvent.change(screen.getByRole('textbox', { name: 'Protocol name' }), { target: { value: 'Edited field protocol' } });
    fireEvent.click(screen.getByText('Clear canvas'));
    mockedPost.mockResolvedValueOnce({ data: { success: true, data: { id: 'wf-test-123', version: 2, status: 'published' } } });
    fireEvent.click(screen.getByText('Publish'));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenLastCalledWith('/workflows/wf-test-123/publish',
        expect.objectContaining({ title: 'Edited field protocol', stepsJson: [], expectedVersion: 1 }));
    });
    expect(await screen.findByText('Published.')).toBeInTheDocument();
  });

  it('does not report publication when creation returns no workflow identity', async () => {
    mockedPost.mockResolvedValueOnce({ data: { success: true, data: {} } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Publish'));
    expect(await screen.findByText(/could not be published/i)).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Published.')).not.toBeInTheDocument();
  });

  it('does not report publication when the acknowledgement is incomplete', async () => {
    mockedPost.mockResolvedValueOnce({ data: { success: true, data: { id: 'wf-test-123', version: 1 } } })
      .mockResolvedValueOnce({ data: { success: true, data: { id: 'wf-test-123', version: 2 } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Publish'));
    expect(await screen.findByText(/could not be published/i)).toBeInTheDocument();
    expect(screen.queryByText('Published.')).not.toBeInTheDocument();
  });

  it('sends the last confirmed draft revision and rejects an invalid save receipt', async () => {
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    mockedPut.mockResolvedValueOnce({ data: { success: true, data: { id: 'different-workflow', version: 2 } } });
    fireEvent.click(screen.getByText('Save draft'));
    expect(await screen.findByText(/could not be saved/i)).toBeInTheDocument();
    expect(mockedPut).toHaveBeenCalledWith('/workflows/wf-test-123',
      expect.objectContaining({ expectedVersion: 1 }));
    expect(screen.queryByText(/Draft saved/i)).not.toBeInTheDocument();
  });

  it('reuses the create key after an uncertain response and freezes different edits', async () => {
    mockedPost.mockRejectedValueOnce(new Error('network interrupted'));
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const first = mockedPost.mock.calls[0]?.[1];
    expect(first.requestKey).toEqual(expect.any(String));
    expect(screen.getByRole('textbox', { name: 'Protocol name' })).toBeDisabled();
    expect(screen.getByText('Publish').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    expect(mockedPost.mock.calls[1]?.[1]).toEqual(first);
    expect(screen.getByRole('textbox', { name: 'Protocol name' })).not.toBeDisabled();
  });

  it('retries only publication after an acknowledged create and uncertain publish', async () => {
    mockedPost.mockResolvedValueOnce({ data: { data: { id: 'wf-test-123', version: 1 } } })
      .mockRejectedValueOnce(new Error('publication response lost'))
      .mockResolvedValueOnce({ data: { data: { id: 'wf-test-123', version: 2, status: 'published' } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Publish'));
    await screen.findByText(/could not be published/i);
    const firstPublish = mockedPost.mock.calls[1];
    expect(firstPublish?.[1].requestKey).not.toBe(mockedPost.mock.calls[0]?.[1].requestKey);
    fireEvent.click(screen.getByText('Publish'));
    await screen.findByText('Published.');
    expect(mockedPost.mock.calls[2]).toEqual(firstPublish);
    expect(mockedPost).toHaveBeenCalledTimes(3);
  });

  it('cannot abandon a request identity while its retry is in flight', async () => {
    mockedPost.mockRejectedValueOnce(new Error('initial acknowledgement lost'));
    let rejectRetry!: (reason: Error) => void;
    mockedPost.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectRetry = reject;
    }));
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const original = mockedPost.mock.calls[0];
    fireEvent.click(screen.getByText('Save draft'));
    expect(screen.queryByRole('button', { name: 'Review saved protocols' })).not.toBeInTheDocument();
    rejectRetry(new Error('retry acknowledgement lost'));
    await screen.findByText(/could not be saved/i);
    expect(screen.getByRole('button', { name: 'Review saved protocols' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    expect(mockedPost.mock.calls).toHaveLength(3);
    expect(mockedPost.mock.calls[1]).toEqual(original);
    expect(mockedPost.mock.calls[2]).toEqual(original);
  });

  it('blocks new writes on a conflict until the user reviews saved protocols', async () => {
    mockedPost.mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({ data: { data: { resolution: 'settled' } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    expect(screen.getByText('Publish').closest('button')).toBeDisabled();
  });

  it('requires a current server revision before leaving conflict recovery', async () => {
    const listed = { id: 'wf-test-123', title: 'Cached protocol', description: '', category: 'general',
      status: 'draft', version: 1, stepsJson: [], updatedAt: '2026-01-01' };
    const current = { ...listed, title: 'Current protocol', version: 3 };
    const get = vi.mocked(apiClient.get);
    get.mockImplementation(async url => ({ data: { data: url === '/workflows' ? [listed] : current } }));
    mockedPost.mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({ data: { data: { resolution: 'settled' } } });
    render(<AdvisoryStudioPage />);
    await screen.findByText('Cached protocol');
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    fireEvent.click(screen.getByText('Cached protocol'));
    await screen.findByDisplayValue('Current protocol');
    expect(get).toHaveBeenCalledWith('/workflows/wf-test-123');
    expect(screen.getByText('Save draft').closest('button')).not.toBeDisabled();
    mockedPut.mockResolvedValueOnce({ data: { data: { id: listed.id, version: 4 } } });
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    expect(mockedPut).toHaveBeenCalledWith('/workflows/wf-test-123', expect.objectContaining({ expectedVersion: 3 }));
  });

  it('stays locked when conflict recovery cannot verify the selected revision', async () => {
    const listed = { id: 'wf-test-123', title: 'Cached protocol', description: '', category: 'general',
      status: 'draft', version: 2, stepsJson: [], updatedAt: '2026-01-01' };
    vi.mocked(apiClient.get).mockImplementation(async url => {
      if (url === '/workflows') return { data: { data: [listed] } };
      return { data: { data: { ...listed, version: 1 } } };
    });
    mockedPost.mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({ data: { data: { resolution: 'settled' } } });
    render(<AdvisoryStudioPage />);
    await screen.findByText('Cached protocol');
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    fireEvent.click(screen.getByText('Cached protocol'));
    await screen.findByText('Saved protocols could not be loaded.');
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    expect(screen.getByText('Publish').closest('button')).toBeDisabled();
    expect(screen.getByDisplayValue('Maize and fall armyworm protocol')).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledTimes(2);
  });

  it('does not unlock an ambiguous mutation when server settlement fails', async () => {
    auth.actorId = 'actor-one';
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'))
      .mockRejectedValueOnce(new Error('settlement unavailable'))
      .mockResolvedValueOnce({ data: { data: { resolution: 'settled' } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const key = mockedPost.mock.calls[0]?.[1].requestKey;
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText('Saved protocols could not be loaded.');
    expect(screen.queryByText(/Select a saved protocol/i)).not.toBeInTheDocument();
    expect(screen.getByText('Publish').closest('button')).toBeDisabled();
    expect(JSON.parse(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')!).requestKey).toBe(key);
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    expect(mockedPost.mock.calls[2]?.[1]).toEqual({ requestKey: key, settle: true });
  });

  it('allows an explicit fresh canvas after terminal settlement with no saved protocols', async () => {
    auth.actorId = 'actor-one';
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'))
      .mockResolvedValueOnce({ data: { data: { resolution: 'settled' } } })
      .mockResolvedValueOnce({ data: { data: { id: 'fresh-protocol', version: 1 } } });
    render(<AdvisoryStudioPage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Protocol name' }), { target: { value: 'Unconfirmed edit' } });
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const key = mockedPost.mock.calls[0]?.[1].requestKey;
    expect(screen.queryByText('Discard current edits and start a new protocol')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Discard current edits and start a new protocol'));
    await screen.findByDisplayValue('Maize and fall armyworm protocol');
    expect(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')).toBeNull();
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    expect(mockedPost.mock.calls[2]?.[0]).toBe('/workflows');
    expect(mockedPost.mock.calls[2]?.[1].requestKey).not.toBe(key);
  });

  it('recovers a committed request by receipt without sending a second mutation', async () => {
    const saved = { id: 'wf-test-123', title: 'Recovered protocol', description: '', category: 'general',
      status: 'draft', version: 1, stepsJson: [], updatedAt: '2026-01-01' };
    vi.mocked(apiClient.get).mockImplementation(async url => ({ data: { data: url === '/workflows' ? [saved] : saved } }));
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'))
      .mockResolvedValueOnce({ data: { data: { id: saved.id, version: 1, status: 'draft' } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const original = mockedPost.mock.calls[0]?.[1];
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByDisplayValue('Recovered protocol');
    expect(mockedPost).toHaveBeenLastCalledWith('/workflows/write-receipt', { requestKey: original.requestKey, settle: true });
    expect(mockedPost).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Save draft').closest('button')).not.toBeDisabled();
  });

  it('keeps recovery locked if a committed receipt no longer matches the current workflow', async () => {
    const saved = { id: 'wf-test-123', title: 'Changed protocol', description: '', category: 'general',
      status: 'draft', version: 2, stepsJson: [], updatedAt: '2026-01-01' };
    vi.mocked(apiClient.get).mockImplementation(async url => ({ data: { data: url === '/workflows' ? [saved] : saved } }));
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'))
      .mockResolvedValueOnce({ data: { data: { id: saved.id, version: 1, status: 'draft' } } });
    render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByText(/Select a saved protocol/i);
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    expect(screen.getByDisplayValue('Maize and fall armyworm protocol')).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledTimes(2);
  });

  it('restores an opaque pending key after remount and never repeats the create', async () => {
    auth.actorId = 'actor-one';
    const saved = { id: 'wf-test-123', title: 'Recovered protocol', description: '', category: 'general',
      status: 'draft', version: 1, stepsJson: [], updatedAt: '2026-01-01' };
    vi.mocked(apiClient.get).mockImplementation(async url => ({ data: { data: url === '/workflows' ? [saved] : saved } }));
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'));
    const first = render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    const originalKey = mockedPost.mock.calls[0]?.[1].requestKey;
    expect(JSON.parse(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')!)).toEqual({ action: 'save', requestKey: originalKey });
    first.unmount();
    mockedPost.mockResolvedValueOnce({ data: { data: { id: saved.id, version: 1, status: 'draft' } } });
    render(<AdvisoryStudioPage />);
    expect(screen.getByText('Save draft').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByDisplayValue('Recovered protocol');
    expect(mockedPost).toHaveBeenLastCalledWith('/workflows/write-receipt', { requestKey: originalKey, settle: true },
      { headers: { 'X-Workflow-Actor': 'actor-one' } });
    expect(mockedPost).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')).toBeNull();
  });

  it('does not restore another account’s pending key or editor contents', async () => {
    auth.actorId = 'actor-one';
    mockedPost.mockRejectedValueOnce(new Error('acknowledgement lost'));
    const view = render(<AdvisoryStudioPage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Protocol name' }), { target: { value: 'Private edit' } });
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/could not be saved/i);
    auth.actorId = 'actor-two';
    view.rerender(<AdvisoryStudioPage />);
    expect(screen.getByDisplayValue('Maize and fall armyworm protocol')).toBeInTheDocument();
    expect(screen.queryByText('Review saved protocols')).not.toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')).not.toBeNull();
  });

  it('retains the publication receipt through remount after a successful create and lost publish response', async () => {
    auth.actorId = 'actor-one';
    mockedPost.mockResolvedValueOnce({ data: { data: { id: 'wf-test-123', version: 1 } } })
      .mockRejectedValueOnce(new Error('publish acknowledgement lost'));
    const first = render(<AdvisoryStudioPage />);
    fireEvent.click(screen.getByText('Publish'));
    await screen.findByText(/could not be published/i);
    const createKey = mockedPost.mock.calls[0]?.[1].requestKey;
    const publishKey = mockedPost.mock.calls[1]?.[1].requestKey;
    expect(createKey).not.toBe(publishKey);
    expect(JSON.parse(sessionStorage.getItem('ag-workflow-recovery-v1:actor-one')!)).toEqual({ action: 'publish', requestKey: publishKey });
    first.unmount();
    const saved = { id: 'wf-test-123', title: 'Recovered publication', description: '', category: 'general',
      status: 'published', version: 2, stepsJson: [], updatedAt: '2026-01-01' };
    vi.mocked(apiClient.get).mockImplementation(async url => ({ data: { data: url === '/workflows' ? [saved] : saved } }));
    mockedPost.mockResolvedValueOnce({ data: { data: { id: saved.id, version: 2, status: 'published' } } });
    render(<AdvisoryStudioPage />);
    expect(screen.getByText('Publish').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Review saved protocols'));
    await screen.findByDisplayValue('Recovered publication');
    expect(mockedPost).toHaveBeenLastCalledWith('/workflows/write-receipt', { requestKey: publishKey, settle: true },
      { headers: { 'X-Workflow-Actor': 'actor-one' } });
    expect(mockedPost).toHaveBeenCalledTimes(3);
  });

  it('resets the canvas and binds subsequent workflow requests after a same-account tenant change', async () => {
    auth.actorId = 'actor-one'; auth.role = 'extension_officer'; auth.tenantId = 'tenant-one';
    const view = render(<AdvisoryStudioPage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Protocol name' }), { target: { value: 'Previous tenant edit' } });
    auth.tenantId = 'tenant-two';
    view.rerender(<AdvisoryStudioPage />);
    expect(screen.getByDisplayValue('Maize and fall armyworm protocol')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText(/Draft saved/i);
    expect(mockedPost).toHaveBeenLastCalledWith('/workflows', expect.objectContaining({ requestKey: expect.any(String) }),
      { headers: { 'X-Workflow-Actor': 'actor-one', 'X-Workflow-Role': 'extension_officer', 'X-Workflow-Tenant': 'tenant-two' } });
  });

  it('allows clearing canvas steps', () => {
    render(<AdvisoryStudioPage />);

    const clearBtn = screen.getByText('Clear canvas');
    fireEvent.click(clearBtn);

    expect(screen.getByText('0 steps')).toBeInTheDocument();
  });
});
