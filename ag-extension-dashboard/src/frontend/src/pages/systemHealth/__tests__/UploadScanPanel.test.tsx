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
    show({ scannerConfigured: true, awaitingScan: 12, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0 });
    expect(await tile('Waiting for a scan')).toHaveTextContent('12');
    expect(await tile('Found infected')).toHaveTextContent('0');
    expect(screen.getByText(/Oldest waiting since/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says plainly when nothing waits', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0 });
    expect(await screen.findByText('No upload is waiting for a scan.')).toBeInTheDocument();
  });

  it('warns about uploads found infected after they were accepted', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 2, scanFailed: 0 });
    expect(await screen.findByRole('alert')).toHaveTextContent('2 uploads were found infected after they were accepted. They were removed and are no longer shown or served.');
  });

  it('says when no scanner is set up at all', async () => {
    show({ scannerConfigured: false, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0 });
    expect(await screen.findByText('No virus scanner is set up, so uploads are stored without a scan.')).toBeInTheDocument();
  });

  it('notes uploads the scanner could not check', async () => {
    show({ scannerConfigured: true, awaitingScan: 0, oldestAwaitingAt: null, quarantined: 0, scanFailed: 3 });
    expect(await screen.findByText(/3 uploads could not be scanned after several attempts/)).toBeInTheDocument();
  });

  it('scans the waiting uploads when asked, and says how many', async () => {
    vi.mocked(rescanWaitingUploads).mockResolvedValue({ scanned: 4, infected: 0, failed: 0, scannerUnavailable: false });
    show({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Scan waiting uploads now' }));
    expect(await screen.findByText('Scanned 4 uploads.')).toBeInTheDocument();
    expect(rescanWaitingUploads).toHaveBeenCalledTimes(1);
  });

  it('says so when the scanner did not answer', async () => {
    vi.mocked(rescanWaitingUploads).mockResolvedValue({ scanned: 0, infected: 0, failed: 0, scannerUnavailable: true });
    show({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Scan waiting uploads now' }));
    expect(await screen.findByText(/The scanner did not answer, so nothing was scanned/)).toBeInTheDocument();
  });

  it('offers no scan when nothing waits or no scanner is set up', async () => {
    show({ scannerConfigured: false, awaitingScan: 7, oldestAwaitingAt: '2026-12-01T08:00:00Z', quarantined: 0, scanFailed: 0 });
    await tile('Waiting for a scan');
    expect(screen.queryByRole('button', { name: 'Scan waiting uploads now' })).not.toBeInTheDocument();
  });
});
