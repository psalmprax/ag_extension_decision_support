jest.mock('@/services/databaseService', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));
jest.mock('@/services/knowledge/userContext', () => ({ resolveUserContext: jest.fn().mockResolvedValue({ country: 'Kenya' }) }));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn().mockResolvedValue(null) }));
jest.mock('@/services/knowledge/advisoryRetrieval', () => ({
    retrieveAdvisoryEvidence: jest.fn().mockResolvedValue({ context: '', citations: [] }),
}));
jest.mock('@/services/aiProvider/aiProvider', () => ({ AIRouter: { routeRequest: jest.fn() } }));
jest.mock('@/services/content/contentGaps', () => ({ recordContentGap: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/knowledge/reviewQueue', () => ({
    ...jest.requireActual('@/services/knowledge/reviewQueue'),
    enqueueAdvisoryReview: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { generateAdvisoryAnswer } from '@/services/chat/advisoryAnswer';
import { AIRouter } from '@/services/aiProvider/aiProvider';

const PRICE = 'Fertiliser prices rose this month; a 50 kg bag of DAP costs about 3,500 shillings in Nakuru.';
const ask = (language?: string) => generateAdvisoryAnswer({
    message: 'What does fertiliser cost in Nakuru?', language, requester: { userId: 'user-1', role: 'farmer', isDemo: true },
});

describe('a chat answer is judged in the language it is written in', () => {
    beforeEach(() => jest.mocked(AIRouter.routeRequest).mockResolvedValue({ text: PRICE } as never));

    it('an English answer that only mentions fertiliser prices reaches the farmer', async () => {
        const answer = await ask('en');
        expect(answer.deliveryDecision.status).toBe('general_guidance');
        expect(answer.text).toContain('3,500 shillings');
    });

    it('with no language, "fertiliser" may be the French verb, so the answer is held', async () => {
        expect((await ask()).deliveryDecision.status).toBe('withhold_prescription');
    });
});

describe('the organisation a chat answer is grounded for', () => {
    beforeEach(() => jest.mocked(AIRouter.routeRequest).mockResolvedValue({ text: 'Scout the field first.' } as never));

    it('is the one the caller names, so retrieval checks partner grants for it', async () => {
        const { retrieveAdvisoryEvidence } = jest.requireMock('@/services/knowledge/advisoryRetrieval') as { retrieveAdvisoryEvidence: jest.Mock };
        await generateAdvisoryAnswer({
            message: 'My maize leaves are yellow.', language: 'en', tenantId: 'tenant-of-farmer',
            requester: { userId: 'officer-1', role: 'farmer', isDemo: true },
        });
        expect(retrieveAdvisoryEvidence).toHaveBeenLastCalledWith('My maize leaves are yellow.', expect.objectContaining({ tenantId: 'tenant-of-farmer' }));
    });
});
