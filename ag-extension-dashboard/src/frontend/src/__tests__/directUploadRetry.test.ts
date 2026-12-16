import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '@/api/client';
import { uploadLargeMediaDirect } from '@/api/uploadService';

vi.mock('@/api/client', () => ({ default: { post: vi.fn() } }));
const post = vi.mocked(apiClient.post);
const reservation = { data: { data: { uploadUrl: 'https://private-storage.example/put', storageKey: 'direct-staging-1.png' } } };
const media = { data: { data: { id: 'media-1', filename: 'final.png', url: '/api/v1/upload/file/final.png' } } };
const file = new File(['image'], 'field.png', { type: 'image/png' });
const rejected = (status: number, error: string) => ({ isAxiosError: true, response: { status, data: { error } } });
class FakeXHR {
    status = 200;
    timeout = 0;
    upload = {};
    onload?: () => void;
    onerror?: () => void;
    open = vi.fn();
    setRequestHeader = vi.fn();
    send() { this.onload?.(); }
}
beforeEach(() => {
    post.mockReset();
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
});
afterEach(() => vi.unstubAllGlobals());

describe('direct media retry boundaries', () => {
    it('falls back only on an explicit unavailable presign', async () => {
        post.mockRejectedValueOnce(rejected(400, 'Direct uploads are temporarily unavailable in production; use the standard upload endpoint.')).mockResolvedValueOnce(media);
        await expect(uploadLargeMediaDirect(file)).resolves.toEqual(media.data.data);
        expect(post.mock.calls.map(call => call[0])).toEqual(['/upload/presign', '/upload/upload']);
    });
    it.each([rejected(403, 'Access denied'), rejected(400, 'Storage quota exceeded'), { isAxiosError: true }])('does not fall back on denied or ambiguous reservation: %j', async error => {
        post.mockRejectedValueOnce(error);
        await expect(uploadLargeMediaDirect(file)).rejects.toBe(error);
        expect(post).toHaveBeenCalledTimes(1);
    });
    it('retries confirmation with the original staging identity after a lost response', async () => {
        post.mockResolvedValueOnce(reservation).mockRejectedValueOnce({ isAxiosError: true }).mockResolvedValueOnce(media);
        await expect(uploadLargeMediaDirect(file)).resolves.toEqual(media.data.data);
        expect(post.mock.calls.map(call => call[0])).toEqual(['/upload/presign', '/upload/confirm', '/upload/confirm']);
        expect(post.mock.calls[1][1]).toEqual({ storageKey: 'direct-staging-1.png' });
        expect(post.mock.calls[2][1]).toEqual(post.mock.calls[1][1]);
    });
    it('does not advise confirmation after storage rejects a PUT', async () => {
        vi.stubGlobal('XMLHttpRequest', class extends FakeXHR { status = 403; });
        post.mockResolvedValueOnce(reservation);
        await expect(uploadLargeMediaDirect(file)).rejects.toMatchObject({ failureKind: 'storage_put_failed' });
        expect(post.mock.calls.map(call => call[0])).toEqual(['/upload/presign']);
    });
    it('preserves same-key recovery after two ambiguous confirmation failures', async () => {
        post.mockResolvedValueOnce(reservation).mockRejectedValueOnce({ isAxiosError: true }).mockRejectedValueOnce({ isAxiosError: true });
        await expect(uploadLargeMediaDirect(file)).rejects.toMatchObject({
            failureKind: 'confirmation_uncertain', stagingKey: 'direct-staging-1.png',
        });
        expect(post.mock.calls.map(call => call[0])).toEqual(['/upload/presign', '/upload/confirm', '/upload/confirm']);
    });
    it('preserves staging identity and does not expose raw transport errors or fall back after unsuccessful confirmation', async () => {
        const transportError = { ...rejected(400, 'scan refused'), config: { url: 'https://private-storage.example/signed-request' } };
        post.mockResolvedValueOnce(reservation).mockRejectedValueOnce(transportError);
        const recoveryError = await uploadLargeMediaDirect(file).catch((error: unknown) => error);
        expect(recoveryError).toMatchObject({ stagingKey: 'direct-staging-1.png', failureKind: 'confirmation_refused' });
        expect(recoveryError).not.toMatchObject({ message: expect.stringContaining('retry confirmation') });
        expect(recoveryError).toBeInstanceOf(Error);
        expect(recoveryError).not.toHaveProperty('cause');
        expect(recoveryError).not.toHaveProperty('config');
        expect(JSON.stringify(recoveryError)).not.toContain('signed-request');
        expect(post.mock.calls.map(call => call[0])).toEqual(['/upload/presign', '/upload/confirm']);
    });
});
