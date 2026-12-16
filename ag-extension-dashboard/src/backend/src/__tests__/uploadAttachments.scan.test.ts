import { query } from '@/services/databaseService';
import { assertAttachableImages, listAttachments } from '@/services/uploadAttachments';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));

describe('production attachment scan gating', () => {
    const previous = process.env.NODE_ENV;
    beforeEach(() => { process.env.NODE_ENV = 'production'; jest.clearAllMocks(); });
    afterEach(() => {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
    });
    it('requires clean scan status before linking an attachment', async () => {
        jest.mocked(query).mockResolvedValueOnce({ rows: [], rowCount: 0 });
        await expect(assertAttachableImages(['image-1'], 'user-1', 'farmer-1')).rejects.toThrow('Photos must be images');
        expect(jest.mocked(query).mock.calls[0][0]).toContain("AND scan_status = 'clean'");
    });
    it('filters attachment listings to clean files', async () => {
        jest.mocked(query).mockResolvedValueOnce({ rows: [], rowCount: 0 });
        await expect(listAttachments('chat', ['message-1'])).resolves.toEqual(new Map());
        expect(jest.mocked(query).mock.calls[0][0]).toContain("AND u.scan_status = 'clean'");
    });
});
