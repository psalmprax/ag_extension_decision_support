import axios from 'axios';
import { AIHubMixAccountService, AIHubMixProvider } from '../services/aiProvider/providers/aihubmix';
import { aihubmixAccountTool } from '../tools/aihubmixTool';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('../utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('AIHubMix Integration (REST Account API, MCP Tool & Model Provider)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AIHUBMIX_ACCESS_KEY = 'test-access-key';
    process.env.AI_PRIMARY_MODEL = 'gemini-2.5-flash';
  });

  describe('AIHubMixAccountService', () => {
    it('fetches user profile and internal quota balance', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: 1,
            username: 'agri-officer',
            email: 'officer@agriextension.org',
            quota: 5000000,
            used_quota: 120000,
            group: 'vip',
          },
        },
      });

      const service = new AIHubMixAccountService();
      const profile = await service.getUserSelf();

      expect(profile.username).toBe('agri-officer');
      expect(profile.quota).toBe(5000000);
      expect(mockedAxios.get).toHaveBeenCalledWith(
        'https://aihubmix.com/api/user/self',
        expect.objectContaining({
          headers: { Authorization: 'Bearer test-access-key' },
        })
      );
    });

    it('fetches available models list', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: {
          success: true,
          data: ['google/gemini-2.0-flash-exp:free', 'openai/gpt-4o', 'anthropic/claude-3-5-sonnet'],
        },
      });

      const service = new AIHubMixAccountService();
      const models = await service.getAvailableModels();

      expect(models).toHaveLength(3);
      expect(models).toContain('google/gemini-2.0-flash-exp:free');
    });

    it('creates a new sk- API key with custom quota and model restrictions', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: 42,
            key: 'sk-aihubmix-test-token-12345',
            name: 'field-officer-key',
            remain_quota: 250000,
          },
        },
      });

      const service = new AIHubMixAccountService();
      const token = await service.createToken({
        name: 'field-officer-key',
        remain_quota: 250000,
        models: 'google/gemini-2.0-flash-exp:free',
      });

      expect(token.id).toBe(42);
      expect(token.key).toBe('sk-aihubmix-test-token-12345');
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://aihubmix.com/api/token/',
        {
          name: 'field-officer-key',
          remain_quota: 250000,
          unlimited_quota: false,
          expired_time: -1,
          models: 'google/gemini-2.0-flash-exp:free',
        },
        expect.any(Object)
      );
    });
  });

  describe('AIHubMix MCP Tool', () => {
    it('executes get_profile action successfully', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            username: 'officer-1',
            email: 'officer@example.com',
            quota: 100000,
            used_quota: 5000,
            group: 'standard',
          },
        },
      });

      const raw = await aihubmixAccountTool.execute({ action: 'get_profile' });
      const result = JSON.parse(raw);
      expect(result.success).toBe(true);
      expect(result.profile.username).toBe('officer-1');
    });

    it('executes list_keys action successfully', async () => {
      mockedAxios.get.mockResolvedValueOnce({
        data: {
          success: true,
          data: [
            { id: 1, name: 'primary-key', status: 1, remain_quota: 500000, unlimited_quota: false },
          ],
        },
      });

      const raw = await aihubmixAccountTool.execute({ action: 'list_keys' });
      const result = JSON.parse(raw);
      expect(result.success).toBe(true);
      expect(result.keys).toHaveLength(1);
      expect(result.keys[0].name).toBe('primary-key');
    });
  });

  describe('AIHubMixProvider (Chat Completions)', () => {
    it.each([429, 403])('signals quota exhaustion without retrying for HTTP %s', async status => {
      mockedAxios.post.mockRejectedValueOnce({ response: { status, data: { error: 'insufficient_user_quota' } } });
      const provider = new AIHubMixProvider('sk-test-key');

      await expect(provider.generateText('Soil moisture?')).rejects.toThrow('AIHUBMIX_QUOTA_EXCEEDED');
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    it('preserves the original error when a retry returns no choices', async () => {
      const original = { response: { status: 422, data: { error: 'unknown web_search parameter' } } };
      mockedAxios.post.mockRejectedValueOnce(original).mockResolvedValueOnce({ data: { choices: [] } });
      const provider = new AIHubMixProvider('sk-test-key');

      await expect(provider.generateText('Soil moisture?', { webSearch: true })).rejects.toBe(original);
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    });

    it('does not retry parameter failures when web search is disabled', async () => {
      const original = { response: { status: 400, data: { error: 'unknown parameter' } } };
      mockedAxios.post.mockRejectedValueOnce(original);
      const provider = new AIHubMixProvider('sk-test-key');

      await expect(provider.generateText('Soil moisture?', { webSearch: false })).rejects.toBe(original);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    });

    describe('image analysis model', () => {
      const savedProvider = process.env.AI_PRIMARY_PROVIDER;
      const savedVision = process.env.AI_VISION_MODEL;
      beforeEach(() => {
        process.env.AI_PRIMARY_PROVIDER = 'aihubmix';
        delete process.env.AI_VISION_MODEL;
      });
      afterAll(() => {
        if (savedProvider === undefined) delete process.env.AI_PRIMARY_PROVIDER;
        else process.env.AI_PRIMARY_PROVIDER = savedProvider;
        if (savedVision === undefined) delete process.env.AI_VISION_MODEL;
        else process.env.AI_VISION_MODEL = savedVision;
      });
      const postedModels = () => mockedAxios.post.mock.calls.map(call => (call[1] as { model: string }).model);

      it('uses the vision model, not the general chat model, for images', async () => {
        mockedAxios.post.mockResolvedValueOnce({ data: { model: 'gemini-3.5-flash', choices: [{ message: { content: 'Leaf rust' } }] } });
        const result = await new AIHubMixProvider('sk-test-key').analyzeImage('YWJj');
        expect(postedModels()).toEqual(['gemini-3.5-flash']);
        expect(result.model).toBe('gemini-3.5-flash');
      });

      it('honours AI_VISION_MODEL and an explicit per-call model', async () => {
        process.env.AI_VISION_MODEL = 'gemini-3.8-flash';
        mockedAxios.post.mockResolvedValue({ data: { choices: [{ message: { content: 'ok' } }] } });
        const provider = new AIHubMixProvider('sk-test-key');
        await provider.analyzeImage('YWJj');
        await provider.analyzeImage('YWJj', undefined, { model: 'custom-model' });
        expect(postedModels()).toEqual(['gemini-3.8-flash', 'custom-model']);
        mockedAxios.post.mockReset();
      });

      it('retries with the general model when AIHubMix rejects the vision model', async () => {
        mockedAxios.post
          .mockRejectedValueOnce({ response: { status: 400, data: { error: 'model not found' } } })
          .mockResolvedValueOnce({ data: { model: 'gemini-2.5-flash', choices: [{ message: { content: 'Leaf rust' } }] } });
        const result = await new AIHubMixProvider('sk-test-key').analyzeImage('YWJj');
        expect(postedModels()).toEqual(['gemini-3.5-flash', 'gemini-2.5-flash']);
        expect(result.model).toBe('gemini-2.5-flash');
      });

      it('keeps missing response identity unknown and uses a different reported model rather than the requested alias', async () => {
        mockedAxios.post.mockResolvedValueOnce({data:{choices:[{message:{content:'ok'}}]}})
          .mockResolvedValueOnce({data:{model:'actual-model-revision',choices:[{message:{content:'ok'}}]}});
        const provider=new AIHubMixProvider('sk-test-key');
        expect((await provider.analyzeImage('YWJj')).model).toBe('');
        expect((await provider.analyzeImage('YWJj')).model).toBe('actual-model-revision');
        expect(postedModels()).toEqual(['gemini-3.5-flash','gemini-3.5-flash']);
      });

      it('does not retry other failures such as an exhausted quota', async () => {
        mockedAxios.post.mockRejectedValueOnce({ response: { status: 402, data: { error: 'insufficient_user_quota' } } });
        await expect(new AIHubMixProvider('sk-test-key').analyzeImage('YWJj')).rejects.toBeDefined();
        expect(postedModels()).toEqual(['gemini-3.5-flash']);
      });
    });

    it.each(['YWJj', 'data:image/png;base64,YWJj', Buffer.from('abc')])('preserves image encoding for %s', async image => {
      mockedAxios.post.mockResolvedValueOnce({ data: { choices: [{ message: { content: 'Healthy leaf' } }] } });
      const provider = new AIHubMixProvider('sk-test-key');

      await provider.analyzeImage(image);
      expect(mockedAxios.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        messages: [{ role: 'user', content: [
          { type: 'text', text: 'Analyze this agricultural image.' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,YWJj' } },
        ] }],
      }), expect.any(Object));
    });

    it('forwards the requested embedding width so vectors fit the pgvector columns', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { data: [{ embedding: new Array(768).fill(0) }] } });
      const provider = new AIHubMixProvider('sk-test-key');

      const result = await provider.createEmbedding('maize rust', { model: 'text-embedding-3-large', dimensions: 768 });
      expect(result.embedding).toHaveLength(768);
      expect(mockedAxios.post).toHaveBeenCalledWith(
        expect.stringMatching(/\/embeddings$/),
        { model: 'text-embedding-3-large', input: 'maize rust', dimensions: 768 },
        expect.any(Object),
      );
    });

    it('omits dimensions when the caller does not ask for a width', async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: { data: [{ embedding: [0.1] }] } });
      const provider = new AIHubMixProvider('sk-test-key');

      await provider.createEmbedding('maize rust', { model: 'text-embedding-3-small' });
      expect(mockedAxios.post.mock.calls[0][1]).toEqual({ model: 'text-embedding-3-small', input: 'maize rust' });
    });

    it('sends chat completions request with bearer token', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          id: 'chat-1',
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Recommended fertilizer: NPK 17:17:17 at 50kg/acre.',
              },
            },
          ],
        },
      });

      const provider = new AIHubMixProvider('sk-test-key');
      const reply = await provider.chat({
        messages: [{ role: 'user', content: 'What fertilizer for maize?' }],
      });

      expect(reply).toBe('Recommended fertilizer: NPK 17:17:17 at 50kg/acre.');
    });

    it('defaults to the verified model when AI_PRIMARY_MODEL is unset', async () => {
      delete process.env.AI_PRIMARY_MODEL;
      mockedAxios.post.mockResolvedValueOnce({
        data: { choices: [{ message: { role: 'assistant', content: 'I can respond.' } }] },
      });

      const provider = new AIHubMixProvider('sk-test-key');
      const result = await provider.generateText('Reply briefly.', { webSearch: false });

      expect(result.model).toBe('gemini-3.1-flash-lite');
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://aihubmix.com/v1/chat/completions',
        expect.objectContaining({ model: 'gemini-3.1-flash-lite' }),
        expect.any(Object)
      );
    });

    it('honors AI_PRIMARY_MODEL with web_search and web_search_options', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          id: 'chat-2',
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Current rainfall anomalies from live search indicate adequate moisture.',
              },
            },
          ],
        },
      });

      const provider = new AIHubMixProvider('sk-test-key');
      const result = await provider.generateText('What is current rainfall anomaly in Eastern Kenya?', {
        webSearch: true,
      });

      expect(result.text).toBe('Current rainfall anomalies from live search indicate adequate moisture.');
      expect(result.model).toBe('gemini-2.5-flash');
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://aihubmix.com/v1/chat/completions',
        expect.objectContaining({
          model: 'gemini-2.5-flash',
          web_search: true,
          web_search_options: {},
        }),
        expect.any(Object)
      );
    });

    it('gracefully retries without web_search_options if model rejects the parameter', async () => {
      // First attempt fails with 400 unknown parameter
      mockedAxios.post.mockRejectedValueOnce({
        response: {
          status: 400,
          data: { error: 'unknown parameter: web_search_options' },
        },
        message: 'Request failed with status code 400',
      });

      // Second attempt succeeds without web_search_options
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          id: 'chat-3',
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Response generated without search parameter.',
              },
            },
          ],
        },
      });

      const provider = new AIHubMixProvider('sk-test-key');
      const result = await provider.generateText('Explain soil pH dynamics.', {
        webSearch: true,
      });

      expect(result.text).toBe('Response generated without search parameter.');
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(mockedAxios.post).toHaveBeenLastCalledWith(
        'https://aihubmix.com/v1/chat/completions',
        expect.not.objectContaining({
          web_search_options: expect.anything(),
        }),
        expect.any(Object)
      );
    });

    it('declares vision capability and executes analyzeImage with multimodal image_url payload', async () => {
      mockedAxios.post.mockResolvedValueOnce({
        data: {
          id: 'vision-1',
          model: 'gemini-3.5-flash',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '```json\n{"overallHealth":"diseased","diseases":[{"disease":"Late Blight","confidence":95}]}\n```',
              },
            },
          ],
          usage: {
            prompt_tokens: 150,
            completion_tokens: 45,
            total_tokens: 195,
          },
        },
      });

      const provider = new AIHubMixProvider('sk-test-key');
      expect(provider.capabilities).toContain('vision');

      const result = await provider.analyzeImage(
        Buffer.from('fake-image-bytes'),
        'Analyze this potato leaf for blight.',
        { temperature: 0.1 }
      );

      expect(result.analysis).toContain('Late Blight');
      // Images use the vision model (gemini-3.5-flash by default), not AI_PRIMARY_MODEL.
      expect(result.model).toBe('gemini-3.5-flash');
      expect(result.provider).toBe('AIMixHub');
      expect(result.usage?.totalTokens).toBe(195);
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://aihubmix.com/v1/chat/completions',
        expect.objectContaining({
          model: 'gemini-3.5-flash',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Analyze this potato leaf for blight.' },
                {
                  type: 'image_url',
                  image_url: {
                    url: expect.stringMatching(/^data:image\/jpeg;base64,/),
                  },
                },
              ],
            },
          ],
        }),
        expect.any(Object)
      );
    });
  });
});
