import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UploadScanPanel } from '../UploadScanPanel';
import { fetchUploadScanSummary, rescanWaitingUploads, type UploadScanSummary } from '@/api/systemHealthService';

vi.mock('@/api/systemHealthService', () => ({ fetchUploadScanSummary: vi.fn(), rescanWaitingUploads: vi.fn() }));

function show(summary: UploadScanSummary) {
  vi.mocked(fetchUploadScanSummary).mockResolvedValue(summary);
  render(<QueryClientProvider client={new QueryClient()}><UploadScanPanel /></QueryClientProvider>);
}

const tile = (label: string) => screen.findByRole('group', { name: label });

describe('UploadScanPanel', () => {
  it('shows how many uploads wait for a scan, and since when', async () => {
    show({ scannerConfigured: true, awaitingScan: 12, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0, attention: [] });
    expect(await tile('Waiting for a scan')).toHaveTextContent('12');
    expect(await tile('Found infected')).toHaveTextContent('0');
    expect(screen.getByText(/Oldest waiting since/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says plainly when nothing waits', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0, attention: [] });
    expect(await screen.findByText('No upload is waiting for a scan.')).toBeInTheDocument();
  });

  it('warns about uploads found infected after they were accepted', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 2, scanFailed: 0, attention: [] });
    expect(await screen.findByRole('alert')).toHaveTextContent('2 uploads were found infected after they were accepted. They were removed and are no longer shown or served.');
  });

  it('says when no scanner is set up at all', async () => {
    show({ scannerConfigured: false, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0, attention: [] });
    expect(await screen.findByText('No virus scanner is set up, so uploads are stored without a scan.')).toBeInTheDocument();
  });

  it('notes uploads the scanner could not check', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 3, attention: [] });
    expect(await screen.findByText(/3 uploads could not be scanned after several attempts.*They are listed below/)).toBeInTheDocument();
  });

  it('scans the waiting uploads when asked, and says how many', async () => {
    vi.mocked(rescanWaitingUploads).mockResolvedValue({ scanned: 3, infected: 1, failed: 1, scannerUnavailable: false });
    show({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0, attention: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Scan waiting uploads now' }));
    expect(await screen.findByText('Scanned: 3. Found infected: 1. Could not scan: 1.')).toBeInTheDocument();
    expect(rescanWaitingUploads).toHaveBeenCalledTimes(1);
  });

  it('says so when the scanner did not answer', async () => {
    vi.mocked(rescanWaitingUploads).mockResolvedValue({ scanned: 0, infected: 0, failed: 0, scannerUnavailable: true });
    show({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0, attention: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Scan waiting uploads now' }));
    expect(await screen.findByText(/The scanner did not answer, so nothing was scanned/)).toBeInTheDocument();
  });

  it('offers no scan when nothing waits or no scanner is set up', async () => {
    show({ scannerConfigured: false, awaitingScan: 7, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0, attention: [] });
    await tile('Waiting for a scan');
    expect(screen.queryByRole('button', { name: 'Scan waiting uploads now' })).not.toBeInTheDocument();
  });

  it('lists the uploads to look at, who sent them and why', async () => {
    show({
      scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 1, scanFailed: 1,
      attention: [
        { id: 'u1', name: 'notes.txt', owner: 'Peter Otieno', uploadedAt: '2026-12-02T09:00:00Z', scanStatus: 'infected', detail: 'Eicar-Test-Signature' },
        { id: 'u2', name: 'field.mp4', owner: 'Mary Njeri', uploadedAt: '2026-12-03T09:00:00Z', scanStatus: 'scan_failed', detail: 'size limit exceeded' },
        { id: 'u3', name: 'report.pdf', owner: 'Peter Otieno', uploadedAt: '2026-12-04T09:00:00Z', scanStatus: 'infected_unremoved', detail: 'Eicar-Test-Signature' },
      ],
    });
    const list = (await screen.findByRole('heading', { name: 'Uploads to look at' })).parentElement!;
    expect(list).toHaveTextContent('notes.txt');
    expect(list).toHaveTextContent(/Uploaded by Peter Otieno on .*Found infected \(Eicar-Test-Signature\) and removed\./);
    expect(list).toHaveTextContent(/Uploaded by Mary Njeri on .*The scanner could not check it \(size limit exceeded\)\./);
    expect(list).toHaveTextContent(/report\.pdf.*its file could not be removed from storage\. Remove it by hand\./);
  });
});
