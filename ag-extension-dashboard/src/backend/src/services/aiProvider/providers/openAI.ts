/* eslint-disable @typescript-eslint/no-explicit-any */
import {
    BaseAIProvider,
    AIProviderType,
    TextGenerationOptions,
    TextGenerationResult,
    EmbeddingOptions,
    EmbeddingResult,
    SpeechToTextOptions,
    SpeechToTextResult,
    TextToSpeechOptions,
    TextToSpeechResult,
    ClassificationOptions,
    ClassificationResult,
    ReasoningOptions,
    ReasoningResult,
    ImageAnalysisOptions,
    ImageAnalysisResult,
} from '../types';
import { config } from '@/config';
import { logger } from '@/utils/logger';
import { selectedModelFor, visionModelFor } from '../selectedModel';

import { REASONING_SYSTEM_PROMPT, extractVisuals, buildGroundedReasoningPrompt } from '../assetLibrary';
import { normalizeToolDefinitions, normalizeMessages, normalizeToolCalls } from '../toolCalling';
import { AI_PROVIDER_TIMEOUT_MS, AI_PROVIDER_MAX_RETRIES } from '@/utils/outboundTimeout';

export class OpenAIProvider extends BaseAIProvider {
    readonly provider: AIProviderType = 'openai';
    readonly capabilities = [
        'text-generation',
        'embeddings',
        'classification',
        'reasoning',
        'vision',
    ];

    private client: any = null;

    isConfigured(): boolean {
        return !!config.openAI.apiKey && config.openAI.apiKey !== 'sk-...';
    }

    private async getClient(): Promise<any> {
        if (this.client) return this.client;

        try {
            const OpenAI = await import('openai');
            this.client = new OpenAI.default({ apiKey: config.openAI.apiKey, timeout: AI_PROVIDER_TIMEOUT_MS, maxRetries: AI_PROVIDER_MAX_RETRIES });
            return this.client;
        } catch (error) {
            logger.error('Failed to initialize OpenAI client:', error);
            throw new Error('OpenAI client initialization failed — API key not configured', { cause: error });
        }
    }

    async generateText(prompt: string | any[], options?: TextGenerationOptions): Promise<TextGenerationResult> {
        const client = await this.getClient();
        const model = options?.model || selectedModelFor('openai') || 'gpt-4';

        const messages = normalizeMessages(prompt) as any[];
        const tools = normalizeToolDefinitions(options?.tools);

        try {
            const response = await client.chat.completions.create({
                model,
                messages,
                temperature: options?.temperature ?? 0.7,
                max_tokens: options?.maxTokens ?? 1000,
                ...(tools ? { tools, tool_choice: 'auto' } : {}),
            });

            const choice = response.choices[0];
            return {
                text: choice.message.content,
                toolCalls: normalizeToolCalls(choice.message.tool_calls as any[]),
                model,
                usage: response.usage ? {
                    promptTokens: response.usage.prompt_tokens ?? 0,
                    completionTokens: response.usage.completion_tokens ?? 0,
                    totalTokens: response.usage.total_tokens ?? 0,
                } : undefined,
                finishReason: choice.finish_reason,
            };
        } catch (error) {
            logger.error('OpenAI generateText error:', error);
            throw new Error(`OpenAI text generation failed: ${(error as Error).message}`, { cause: error });
        }
    }

    async *streamText(prompt: string, options?: TextGenerationOptions): AsyncGenerator<string> {
        const client = await this.getClient();
        const model = options?.model || selectedModelFor('openai') || 'gpt-4';

        try {
            const stream = await client.chat.completions.create({
                model,
                messages: [{ role: 'user', content: prompt }],
                temperature: options?.temperature ?? 0.7,
                max_tokens: options?.maxTokens ?? 1000,
                stream: true,
            });

            for await (const chunk of stream) {
                const content = chunk.choices[0]?.delta?.content;
                if (content) yield content;
            }
        } catch (error) {
            logger.error('OpenAI streamText error:', error);
            throw new Error(`OpenAI streaming failed: ${(error as Error).message}`, { cause: error });
        }
    }

    async createEmbedding(text: string, options?: EmbeddingOptions): Promise<EmbeddingResult> {
        const client = await this.getClient();
        const model = options?.model || 'text-embedding-3-large';

        try {
            const response = await client.embeddings.create({
                model,
                input: text,
                dimensions: options?.dimensions,
            });

            return {
                embedding: response.data[0].embedding,
                model,
                usage: { tokens: response.usage.tokens },
            };
        } catch (error) {
            logger.error('OpenAI createEmbedding error:', error);
            throw new Error(`OpenAI embedding creation failed: ${(error as Error).message}`, { cause: error });
        }
    }

    async createBatchEmbeddings(texts: string[], options?: EmbeddingOptions): Promise<EmbeddingResult[]> {
        const client = await this.getClient();
        const model = options?.model || 'text-embedding-3-large';

        try {
            const response = await client.embeddings.create({
                model,
                input: texts,
                dimensions: options?.dimensions,
            });

            return response.data.map((item: any) => ({
                embedding: item.embedding,
                model,
                usage: { tokens: Math.ceil(response.usage.tokens / texts.length) },
            }));
        } catch (error) {
            logger.error('OpenAI createBatchEmbeddings error:', error);
            throw new Error(`OpenAI batch embedding creation failed: ${(error as Error).message}`, { cause: error });
        }
    }

    private buildUserContent(context: string, query: string, attachments?: ReasoningOptions['attachments']): any[] {
        const groundedPrompt = buildGroundedReasoningPrompt(context, query);
        const userContent: any[] = [{ type: 'text', text: groundedPrompt }];

        if (attachments && attachments.length > 0) {
            for (const attachment of attachments) {
                if (attachment.type === 'image') {
                    userContent.push({
                        type: 'image_url',
                        image_url: { url: attachment.data }
                    });
                }
            }
        }

        return userContent;
    }

    async analyzeWithReasoning(context: string, query: string, options?: ReasoningOptions): Promise<ReasoningResult> {
        const systemPrompt = REASONING_SYSTEM_PROMPT;

        const userContent = this.buildUserContent(context, query, options?.attachments);

        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent }
        ];

        const result = await this.generateText(messages as any, {
            temperature: options?.temperature ?? 0.2,
            maxTokens: options?.maxTokens ?? 2000,
        });

        const text = result.text ?? '';
        
        let visuals = extractVisuals(text);

        if (!visuals || (!visuals.kpis && !visuals.charts)) {
            visuals = this.extractVisualsHeuristically(text);
        }

        let cleanAnswer = text
            .replace(/<visuals>[\s\S]*?<\/visuals>/gi, '')
            .replace(/```json[\s\S]*?```/gi, '')
            .replace(/#{1,6}\s*(Visual Data|Visual Insights|Charts|Expert Data|Insight Analysis)[^\n]*/gi, '')
            .replace(/^(#{1,6}\s+)\d+\.\s+/gm, '$1') // Strip numeric prefixes from markdown headers (e.g. ### 1. Title -> ### Title)
            .replace(/^\d+\.\s+(?=[A-Z])/gm, '') // Strip numeric list prefixes that look like section titles
            .trim();

        cleanAnswer = cleanAnswer.replace(/\n\s*\n\s*\n/g, '\n\n'); 

        // Link Validation: Sanitize any malformed URLs or common placeholder error patterns
        if (visuals && visuals.images) {
            visuals.images = visuals.images.filter((img: any) => 
                img.url && img.url.startsWith('http') && !img.url.includes('example.com')
            );
        }

        return {
            reasoning: 'Detailed Intelligence Analysis completed.',
            answer: cleanAnswer,
            visuals
        };
    }

    private extractVisualsHeuristically(text: string): any {
        const kpis: any[] = [];
        const phMatch = text.match(/pH\s*[:\s]?\s*(\d+\.?\d*)/i);
        if (phMatch) kpis.push({ label: 'Soil pH', value: phMatch[1], status: 'good' });

        const tempMatch = text.match(/(\d+\.?\d*)\s*(?:°C|°F|degrees)/i);
        if (tempMatch) kpis.push({ label: 'Temperature', value: tempMatch[0], status: 'warning' });

        if (kpis.length === 0) {
            // No specific data found, return empty set to stay strictly data-driven
        }

        return { kpis, charts: [], images: [], videos: [] };
    }

    async speechToText(audio: Buffer, options?: SpeechToTextOptions): Promise<SpeechToTextResult> {
        const client = await this.getClient();
        try {
            const { toFile } = await import('openai');
            const file = await toFile(audio, 'audio.wav', { type: 'audio/wav' });
            const transcription = await client.audio.transcriptions.create({
                file,
                model: options?.model || 'whisper-1',
                language: options?.language,
            });

            return {
                text: transcription.text,
                language: options?.language,
            };
        } catch (error) {
            logger.error('OpenAI speechToText error:', error);
            throw new Error(`OpenAI speech-to-text failed: ${error instanceof Error ? error.message : "Unknown error"}`, { cause: error });
        }
    }

    async textToSpeech(text: string, options?: TextToSpeechOptions): Promise<TextToSpeechResult> {
        const client = await this.getClient();
        try {
            const mp3 = await client.audio.speech.create({
                model: 'tts-1',
                voice: (options?.voice as any) || 'alloy',
                input: text,
            });

            const buffer = Buffer.from(await mp3.arrayBuffer());
            return {
                audio: buffer,
                format: 'mp3',
            };
        } catch (error) {
            logger.error('OpenAI textToSpeech error:', error);
            throw new Error(`OpenAI text-to-speech failed: ${error instanceof Error ? error.message : "Unknown error"}`, { cause: error });
        }
    }

    async classify(input: string, options: ClassificationOptions): Promise<ClassificationResult> {
        const prompt = `Classify: "${input}"\n\nTaxonomy: ${options.taxonomy}\n\nRespond with JSON array of labels and scores.`;
        const result = await this.generateText(prompt, { temperature: 0.3, maxTokens: 500 });

        try {
            return { labels: JSON.parse(result.text ?? '[]') };
        } catch {
            throw new Error('Failed to parse OpenAI classification response');
        }
    }

    async analyzeImage(imageData: string | Buffer, prompt?: string, options?: ImageAnalysisOptions): Promise<ImageAnalysisResult> {
        const client = await this.getClient();
        const model = options?.model || visionModelFor('openai') || 'gpt-4o';

        try {
            let base64Image: string;
            if (Buffer.isBuffer(imageData)) {
                base64Image = imageData.toString('base64');
            } else if (typeof imageData === 'string' && imageData.startsWith('data:image/')) {
                base64Image = imageData.split(',')[1];
            } else {
                base64Image = imageData as string;
            }

            const messages = [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: prompt || 'Analyze this agricultural image.' },
                        {
                            type: 'image_url',
                            image_url: {
                                url: `data:image/jpeg;base64,${base64Image}`,
                            },
                        },
                    ],
                },
            ];

            const response = await client.chat.completions.create({
                model,
                messages,
                temperature: options?.temperature ?? 0.3,
                max_tokens: options?.maxTokens ?? 1000,
            });

            return {
                analysis: response.choices[0].message.content || 'Unable to analyze image',
                model: response.model?.trim() || '',
                provider: 'OpenAI',
                usage: response.usage,
            };
        } catch (error) {
            logger.error('OpenAI analyzeImage error:', error);
            return {
                analysis: `Error: ${error instanceof Error ? error.message : "Unknown error"}`,
                model: '',
                provider: 'OpenAI',
                usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            };
        }
    }

    async healthCheck(): Promise<boolean> {
        if (!this.isConfigured()) return false;
        try {
            const client = await this.getClient();
            
            // Probe with the model OpenAI is configured to use, when it is a GPT model.
            const selected = selectedModelFor('openai');
            const testModel = selected?.startsWith('gpt') ? selected : 'gpt-4o-mini';

            await client.chat.completions.create({
                model: testModel,
                messages: [{ role: 'user', content: 'test' }],
                max_tokens: 1,
            });
            this.recordHealthError();
            return true;
        } catch (error) {
            logger.warn('OpenAI healthCheck failed:', error instanceof Error ? error.message : String(error));
            this.recordHealthError(error instanceof Error ? error.message : String(error));
            return false;
        }
    }
}
