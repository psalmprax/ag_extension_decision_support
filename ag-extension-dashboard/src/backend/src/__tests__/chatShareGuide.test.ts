jest.mock('../services/databaseService', () => ({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
}));

import { query } from '../services/databaseService';
import { parseShareRef, shareFallbackContent } from '../services/chat/sharedCards';
import { sharedGuide } from '../services/chat/sharedGuideCard';
import { sharedCardText } from '../services/chat/sharedCardText';

const mockQuery = query as jest.Mock;
const GUIDE_ID = '44444444-4444-4444-8444-444444444444';
const guide = (overrides: Record<string, unknown> = {}) => ({
  title: 'Managing fall armyworm in maize',
  summary: null,
  content: '## Scouting\nWalk the field in a **W** pattern twice a week and look for window-pane damage on young leaves.',
  content_type: 'markdown',
  category: 'Pest management',
  crops: ['maize'],
  regions: ['Kenya'],
  source: 'KALRO',
  source_url: 'https://www.kalro.org/fall-armyworm',
  ...overrides,
});

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('a shared Knowledge guide', () => {
  it('is read by its id, with its opening as plain text and its publisher', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [guide()] });
    expect(await sharedGuide(GUIDE_ID)).toEqual({
      kind: 'guide',
      title: 'Managing fall armyworm in maize',
      summary: 'Scouting Walk the field in a W pattern twice a week and look for window-pane damage on young leaves.',
      category: 'Pest management',
      crops: ['maize'],
      regions: ['Kenya'],
      source: 'KALRO',
      sourceUrl: 'https://www.kalro.org/fall-armyworm',
    });
    expect(mockQuery.mock.calls[0][1]).toEqual([GUIDE_ID]);
  });

  it('is found from a passage an answer cited, and keeps only a web address as its link', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [guide({ summary: 'Scout twice a week.', source_url: 'javascript:alert(1)' })] });
    const card = await sharedGuide('chunk-12:3');
    expect(mockQuery.mock.calls[0][0]).toContain('FROM knowledge_chunks c JOIN knowledge_articles a');
    expect(card).toMatchObject({ summary: 'Scout twice a week.', sourceUrl: null });
  });

  it('cuts a long opening at a word, and leaves out a summary the safety check flags', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [guide({ summary: 'word '.repeat(300) })] });
    const long = await sharedGuide(GUIDE_ID);
    expect(long.summary.length).toBeLessThanOrEqual(601);
    expect(long.summary.endsWith('word…')).toBe(true);
    mockQuery.mockResolvedValueOnce({ rows: [guide({ summary: 'Spray 5 L/ha of paraquat now.' })] });
    expect((await sharedGuide(GUIDE_ID)).summary).toBe('');
  });

  it('is refused when there is no such guide', async () => {
    await expect(sharedGuide(GUIDE_ID)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('takes guide ids and passage ids, nothing else', () => {
    expect(parseShareRef({ kind: 'guide', id: 'chunk-12:3', title: 'made up' })).toEqual({ kind: 'guide', id: 'chunk-12:3' });
    expect(parseShareRef({ kind: 'guide', id: "x' OR 1=1" })).toBe('invalid');
    expect(parseShareRef({ kind: 'guide' })).toBe('invalid');
  });

  it('goes to an SMS farmer as its title, summary, publisher and link', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [guide({ summary: 'Scout twice a week.' })] });
    const card = await sharedGuide(GUIDE_ID);
    expect(shareFallbackContent(card)).toBe('Shared a guide');
    expect(sharedCardText(card, { language: 'sw', country: 'Kenya' })).toBe(
      'Mwongozo: Managing fall armyworm in maize\nScout twice a week.\nKutoka KALRO\nhttps://www.kalro.org/fall-armyworm',
    );
  });
});
