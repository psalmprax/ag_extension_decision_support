import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DataSources from '../../DataSources';
import { fetchDataSources, recordRights, revokeRights, type DataSource } from '../dataSourcesApi';

vi.mock('../dataSourcesApi', async importOriginal => ({
  ...(await importOriginal<typeof import('../dataSourcesApi')>()),
  fetchDataSources: vi.fn(),
  recordRights: vi.fn(),
  revokeRights: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const denied = (reason: string) => ['commercial_service', 'advisory_context', 'local_farm_decision', 'model_training', 'persistent_storage', 'redistribution']
  .map(use => ({ use, allowed: false, reason })) as DataSource['uses'];

const FAOSTAT: DataSource = {
  id: 'faostat', name: 'FAO corporate statistical databases / FAOSTAT', licence: 'CC BY-NC-SA 3.0 IGO',
  licenceUrl: 'https://www.fao.org/contact-us/terms/db-terms-of-use/en/', sourceUrl: 'https://www.fao.org/faostat/en/',
  attribution: 'FAO. FAOSTAT.', maximumDecisionScale: 'national',
  uses: denied('Commercial use is not verified.'), latest: null, versions: 0,
};

function show(sources: DataSource[]) {
  vi.mocked(fetchDataSources).mockResolvedValue(sources);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DataSources /></QueryClientProvider>);
}

const card = async (name: string) => screen.findByRole('region', { name });

describe('Data sources', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows what each source may be used for now, in words, and that no rights are recorded yet', async () => {
    show([{ ...FAOSTAT, uses: [{ use: 'advisory_context', allowed: true, reason: 'Permitted.' }, ...denied('No.').slice(0, 1)] }]);
    const faostat = await card(FAOSTAT.name);
    expect(within(faostat).getByText(/Use in advisory answers/)).toHaveTextContent('Use in advisory answers: allowed');
    expect(within(faostat).getByText(/Show in the paid service/)).toHaveTextContent('Show in the paid service: not allowed');
    expect(within(faostat).getByText('No rights recorded here yet: the built-in terms apply.')).toBeInTheDocument();
    expect(within(faostat).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('records the publisher’s permission for one exact product, with only the uses the terms allow', async () => {
    show([FAOSTAT]);
    vi.mocked(recordRights).mockResolvedValue();
    const faostat = await card(FAOSTAT.name);
    fireEvent.click(within(faostat).getByRole('button', { name: 'Record rights' }));
    const form = within(faostat).getByRole('form', { name: `Record rights for ${FAOSTAT.name}` });
    const submit = within(form).getByRole('button', { name: 'Record rights' });
    expect(submit).toBeDisabled();

    fireEvent.change(within(form).getByLabelText('Product and version'), { target: { value: 'Producer prices (PP), 2026 release' } });
    fireEvent.change(within(form).getByLabelText("The publisher's permission (link)"), { target: { value: 'https://example.org/fao-permission' } });
    // Uses can only be ticked once the terms are said to be checked.
    expect(within(form).getByRole('checkbox', { name: 'Show in the paid service' })).toBeDisabled();
    fireEvent.click(within(form).getByRole('checkbox', { name: "I have checked the publisher's terms for this exact product" }));
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Show in the paid service' }));
    fireEvent.change(within(form).getByLabelText('Conditions, one per line (optional)'), { target: { value: 'Credit FAO\n\n  No resale  ' } });
    fireEvent.change(within(form).getByLabelText('What you checked'), { target: { value: 'Too short' } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('What you checked'), { target: { value: 'Written permission from FAO for producer prices in the paid service.' } });
    fireEvent.click(submit);

    await waitFor(() => expect(recordRights).toHaveBeenCalledTimes(1));
    expect(vi.mocked(recordRights).mock.calls[0][0]).toEqual({
      sourceId: 'faostat', sourceName: FAOSTAT.name, productVersion: 'Producer prices (PP), 2026 release',
      licence: FAOSTAT.licence, licenceUrl: FAOSTAT.licenceUrl, sourceUrl: FAOSTAT.sourceUrl,
      publisherPermissionReference: 'https://example.org/fao-permission', rightsVerified: true,
      permittedUses: ['commercial_service'], attribution: FAOSTAT.attribution, restrictions: ['Credit FAO', 'No resale'],
      maximumDecisionScale: 'national', reviewNotes: 'Written permission from FAO for producer prices in the paid service.', expiresAt: null,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(`Rights recorded for ${FAOSTAT.name}.`);
    await waitFor(() => expect(within(faostat).queryByRole('form')).not.toBeInTheDocument());
    expect(fetchDataSources).toHaveBeenCalledTimes(2);
  });

  it('keeps the form and what was typed when recording fails', async () => {
    show([FAOSTAT]);
    vi.mocked(recordRights).mockRejectedValue(new Error('That exact source/product version is already recorded'));
    const faostat = await card(FAOSTAT.name);
    fireEvent.click(within(faostat).getByRole('button', { name: 'Record rights' }));
    const form = within(faostat).getByRole('form');
    fireEvent.change(within(form).getByLabelText('Product and version'), { target: { value: 'PP 2026' } });
    fireEvent.change(within(form).getByLabelText("The publisher's permission (link)"), { target: { value: 'https://example.org/p' } });
    fireEvent.change(within(form).getByLabelText('What you checked'), { target: { value: 'Checked the published terms in full.' } });
    const verified = within(form).getByRole('checkbox', { name: "I have checked the publisher's terms for this exact product" });
    fireEvent.click(verified);
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Train models' }));
    fireEvent.click(verified);
    fireEvent.click(within(form).getByRole('button', { name: 'Record rights' }));
    await waitFor(() => expect(recordRights).toHaveBeenCalled());
    expect(within(faostat).getByRole('form')).toBeInTheDocument();
    expect(within(faostat).getByLabelText('Product and version')).toHaveValue('PP 2026');
    // Not ticked: nothing is permitted, whatever was ticked before.
    expect(vi.mocked(recordRights).mock.calls[0][0]).toMatchObject({ rightsVerified: false, permittedUses: [] });
  });

  it('revokes rights in force only after a second, explicit click', async () => {
    show([{ ...FAOSTAT, latest: {
      productVersion: 'PP 2026', status: 'active', reviewedAt: '2026-12-01T10:00:00Z', expiresAt: null,
      publisherPermissionReference: 'https://example.org/p', rightsVerified: true, permittedUses: ['commercial_service'],
    }, versions: 1 }]);
    vi.mocked(revokeRights).mockResolvedValue();
    const faostat = await card(FAOSTAT.name);
    expect(within(faostat).getByText(/Recorded rights: PP 2026, reviewed/)).toHaveTextContent('In force.');
    fireEvent.click(within(faostat).getByRole('button', { name: 'Revoke' }));
    expect(revokeRights).not.toHaveBeenCalled();
    fireEvent.click(within(faostat).getByRole('button', { name: 'Revoke rights' }));
    await waitFor(() => expect(revokeRights).toHaveBeenCalledWith('faostat'));
    expect(await screen.findByRole('status')).toHaveTextContent('Rights revoked. Uses that relied on them have stopped.');
  });

  it('does not call a version that permits nothing in force, and warns before one replaces a permission', async () => {
    const active = {
      productVersion: 'PP 2026', status: 'active' as const, reviewedAt: '2026-12-01T10:00:00Z', expiresAt: null,
      publisherPermissionReference: 'https://example.org/p', rightsVerified: true, permittedUses: ['commercial_service'],
    };
    show([{ ...FAOSTAT, latest: { ...active, rightsVerified: false, permittedUses: [] }, versions: 2 },
      { ...FAOSTAT, id: 'chirps3', name: 'CHIRPS', latest: active, versions: 1 }]);
    const unverified = await card(FAOSTAT.name);
    expect(within(unverified).getByText(/Recorded rights: PP 2026/)).toHaveTextContent('Recorded, but permits no use.');
    const chirps = await card('CHIRPS');
    fireEvent.click(within(chirps).getByRole('button', { name: 'Record rights' }));
    const form = within(chirps).getByRole('form');
    expect(within(form).getByRole('note')).toHaveTextContent('Saving without this ticked replaces the permission in force, and every use of this source stops.');
    fireEvent.click(within(form).getByRole('checkbox', { name: "I have checked the publisher's terms for this exact product" }));
    expect(within(form).queryByRole('note')).not.toBeInTheDocument();
  });

  it('says plainly that revoking stops every use of the source', async () => {
    show([{ ...FAOSTAT, latest: {
      productVersion: 'PP 2026', status: 'active', reviewedAt: '2026-12-01T10:00:00Z', expiresAt: null,
      publisherPermissionReference: 'https://example.org/p', rightsVerified: true, permittedUses: ['commercial_service'],
    }, versions: 1 }]);
    const faostat = await card(FAOSTAT.name);
    fireEvent.click(within(faostat).getByRole('button', { name: 'Revoke' }));
    expect(within(faostat).getByText(/This stops every use of this source, including those its built-in terms allowed/)).toBeInTheDocument();
  });

  it('calls rights past their end date expired, and offers no revoke', async () => {
    show([{ ...FAOSTAT, latest: {
      productVersion: 'PP 2025', status: 'active', reviewedAt: '2025-01-01T10:00:00Z', expiresAt: '2025-12-31T23:59:59Z',
      publisherPermissionReference: 'https://example.org/p', rightsVerified: true, permittedUses: [],
    }, versions: 1 }]);
    const faostat = await card(FAOSTAT.name);
    expect(within(faostat).getByText(/Recorded rights: PP 2025/)).toHaveTextContent('Expired.');
    expect(within(faostat).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('says when the sources could not be loaded', async () => {
    vi.mocked(fetchDataSources).mockRejectedValue(new Error('Network down'));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DataSources /></QueryClientProvider>);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
