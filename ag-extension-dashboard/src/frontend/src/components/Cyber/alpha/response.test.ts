import { afterEach, describe, expect, it, vi } from 'vitest';
import apiClient from '@/api/client';
import { requestAdvisoryMessage } from './response';

vi.mock('@/api/client', () => ({ default: { post: vi.fn() } }));

afterEach(() => vi.clearAllMocks());

describe('AlphaAI advisory requests', () => {
  it('sends the selected language so the signed answer language matches its content', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { data: { messages: [{ role: 'user' }, { role: 'assistant', content: 'Jibu kwa Kiswahili.' }] } },
    } as never);

    await requestAdvisoryMessage('Nisaidie na mahindi', 'sw');

    expect(apiClient.post).toHaveBeenCalledWith('/chatbot/completions', {
      message: 'Nisaidie na mahindi', language: 'sw',
    });
  });
});
