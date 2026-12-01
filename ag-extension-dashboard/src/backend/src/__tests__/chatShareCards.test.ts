jest.mock('../services/databaseService', () => ({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
}));

import { query } from '../services/databaseService';
import { readSharedAnswer, signAnswerForSharing, type AnswerToSign } from '../services/chat/shareToken';
import { buildSharedCard, diagnosisCard, parseShareRef, ShareError } from '../services/chat/sharedCards';

const mockQuery = query as jest.Mock;
const OFFICER = { userId: 'officer-1', role: 'extension_officer' } as Parameters<typeof buildSharedCard>[0];
const REPORT_ID = '11111111-1111-4111-8111-111111111111';
const FARMER = 'farmer-1';

const answer = (overrides: Partial<AnswerToSign> = {}): AnswerToSign => ({
  from: 'knowledge',
  question: 'How do I stop late blight spreading?',
  answer: 'Remove infected leaves and keep the canopy dry [1].',
  sources: [{ title: 'Late blight guide', url: 'https://example.org/blight' }],
  basis: 'sources',
  ...overrides,
});

describe('answers signed for sharing', () => {
  it('reads back for the person it was given to, and for no one else', () => {
    const token = signAnswerForSharing('officer-1', answer());
    expect(readSharedAnswer(token, 'officer-1')).toMatchObject({
      kind: 'answer', from: 'knowledge', basis: 'sources', language: 'en',
      sources: [{ n: 1, title: 'Late blight guide', url: 'https://example.org/blight' }],
    });
    expect(readSharedAnswer(token, 'officer-2')).toBeNull();
  });

  it('refuses an altered, expired or malformed token', () => {
    const token = signAnswerForSharing('officer-1', answer());
    const [body, signature] = token.split('.');
    const altered = Buffer.from(Buffer.from(body, 'base64url').toString().replace('Remove', 'Spray')).toString('base64url');
    expect(readSharedAnswer(`${altered}.${signature}`, 'officer-1')).toBeNull();
    expect(readSharedAnswer(token, 'officer-1', new Date(Date.now() + 8 * 24 * 60 * 60 * 1000))).toBeNull();
    for (const bad of ['', 'abc', `${token}.more`, 42, null, 'x'.repeat(20_000)]) {
      expect(readSharedAnswer(bad, 'officer-1')).toBeNull();
    }
  });

  it('keeps only web links, a few sources, and a bounded answer', () => {
    const card = readSharedAnswer(signAnswerForSharing('officer-1', answer({
      answer: 'a'.repeat(5000),
      sources: [
        { title: 'Guide', url: 'javascript:alert(1)' },
        ...Array.from({ length: 9 }, (_, i) => ({ title: `Source ${i}`, url: 'https://example.org' })),
        { title: '  ' },
      ],
    })), 'officer-1');
    expect(card?.answer).toHaveLength(2000);
    expect(card?.sources).toHaveLength(6);
    expect(card?.sources[0]).toEqual({ n: 1, title: 'Guide', url: null });
  });

  it('records the language the answer was written in, and English for anything that is not a language code', () => {
    expect(readSharedAnswer(signAnswerForSharing('officer-1', answer({ language: 'sw' })), 'officer-1')?.language).toBe('sw');
    expect(readSharedAnswer(signAnswerForSharing('officer-1', answer({ language: '<script>' })), 'officer-1')?.language).toBe('en');
  });
});

describe('what a share may name', () => {
  it('takes a saved photo check by id or an answer by token, and refuses anything else', () => {
    expect(parseShareRef(undefined)).toBeNull();
    expect(parseShareRef({ kind: 'diagnosis', id: REPORT_ID })).toEqual({ kind: 'diagnosis', id: REPORT_ID });
    expect(parseShareRef({ kind: 'answer', token: 'abc.def' })).toEqual({ kind: 'answer', token: 'abc.def' });
    expect(parseShareRef({ kind: 'diagnosis', id: "1' OR 1=1" })).toBe('invalid');
    expect(parseShareRef({ kind: 'meeting', id: REPORT_ID })).toBe('invalid');
    expect(parseShareRef('diagnosis')).toBe('invalid');
  });

  it('takes alerts and visits by id, field conditions by kind alone, and a place by checked coordinates', () => {
    expect(parseShareRef({ kind: 'alert', id: REPORT_ID })).toEqual({ kind: 'alert', id: REPORT_ID });
    expect(parseShareRef({ kind: 'visit', id: 'nope' })).toBe('invalid');
    expect(parseShareRef({ kind: 'conditions', farmerId: 'someone-else' })).toEqual({ kind: 'conditions' });
    expect(parseShareRef({ kind: 'location', lat: -0.3, lng: 36.07, accuracy: 12 })).toEqual({ kind: 'location', lat: -0.3, lng: 36.07, accuracy: 12 });
    expect(parseShareRef({ kind: 'location', lat: 91, lng: 36 })).toBe('invalid');
    expect(parseShareRef({ kind: 'location', lat: '1', lng: 36 })).toBe('invalid');
    expect(parseShareRef({ kind: 'location', lat: 1, lng: 36, accuracy: -5 })).toBe('invalid');
  });
});

describe('the card for a saved photo check', () => {
  it('shows the likeliest cause, the steps by key, and the crop the person typed', () => {
    const card = diagnosisCard({
      overallHealth: 'diseased',
      detectedCrop: 'tomato',
      stepKeys: ['remove_infected', 'not_a_step', 'no_product_from_photo'],
      diseases: [{ disease: 'Early Blight', confidence: 20 }, { disease: 'Late Blight', confidence: 60 }],
      metadata: { cropType: 'Roma tomato' },
    }, '2026-12-01T10:00:00Z');
    expect(card).toEqual({
      kind: 'diagnosis', source: 'photo', crop: 'Roma tomato', cause: 'Late blight', confidence: 0.6, health: 'diseased',
      stepKeys: ['remove_infected', 'no_product_from_photo'], checkedAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('reads older checks, and leaves out anything the safety check flags', () => {
    const card = diagnosisCard({
      overallHealth: 'odd', diseases: [{ disease: 'Apply 2 kg/ha of urea fertilizer', confidence: 0.9 }],
    }, '2026-11-01T10:00:00Z');
    expect(card).toMatchObject({ cause: null, crop: null, health: 'unknown', stepKeys: ['monitor', 'do_not_move', 'record', 'no_product_from_photo'] });
  });
});

describe('building a shared card', () => {
  beforeEach(() => mockQuery.mockReset());

  it("shares the sender's own photo check, found by its report or its history entry", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ generated_by: 'officer-1', created_at: '2026-12-01T10:00:00Z', content: JSON.stringify({ overallHealth: 'healthy', diseases: [], stepKeys: ['keep_checking'] }) }] });
    await expect(buildSharedCard(OFFICER, { kind: 'diagnosis', id: REPORT_ID }, FARMER)).resolves.toMatchObject({ kind: 'diagnosis', stepKeys: ['keep_checking'] });
    expect(mockQuery.mock.calls[0][0]).toMatch(/r\.id = \$1 OR e\.id = \$1/);
  });

  it("treats someone else's photo check as not found", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ generated_by: 'officer-2', created_at: '2026-12-01T10:00:00Z', content: '{}' }] });
    await expect(buildSharedCard(OFFICER, { kind: 'diagnosis', id: REPORT_ID }, FARMER)).rejects.toMatchObject({ statusCode: 404 });
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(buildSharedCard(OFFICER, { kind: 'diagnosis', id: REPORT_ID }, FARMER)).rejects.toBeInstanceOf(ShareError);
  });

  it('shares a signed answer, but not one the safety check flags', async () => {
    const card = await buildSharedCard(OFFICER, { kind: 'answer', token: signAnswerForSharing('officer-1', answer()) }, FARMER);
    expect(card).toMatchObject({ kind: 'answer', question: 'How do I stop late blight spreading?' });
    await expect(buildSharedCard(OFFICER, {
      kind: 'answer', token: signAnswerForSharing('officer-1', answer({ answer: 'Apply 2 kg/ha of urea fertilizer.' })),
    }, FARMER)).rejects.toMatchObject({ statusCode: 422 });
    await expect(buildSharedCard(OFFICER, { kind: 'answer', token: signAnswerForSharing('officer-2', answer()) }, FARMER))
      .rejects.toMatchObject({ statusCode: 404 });
  });
});
