/* eslint-disable @typescript-eslint/no-explicit-any */
import { config } from '@/config';
import { logger } from '@/utils/logger';
import { agentTelemetry } from '@/services/agentTelemetry';
import { getRequestContext } from '@/services/requestContext';
import { buildGroundedReasoningPrompt, extractVisuals } from './assetLibrary';

// Re-export types from the isolated types module (no circular deps)
export type {
    AIProviderType,
    AICapability,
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
    VideoAnalysisOptions,
    VideoAnalysisResult,
} from './types';

export { BaseAIProvider } from './types';

import type { AIProviderType, AICapability } from './types';

/** Every AI provider failed or none is configured: callers answer 503 "not available right now". */
export class AIUnavailableError extends Error {
    constructor(cause: string) {
        super(`All AI providers failed — ${cause}`);
        this.name = 'AIUnavailableError';
    }
}

// Factory for creating AI providers
/**
 * A text or reasoning result with nothing in it: no text and no tool calls. Other results
 * (embeddings, speech, classifications) have neither field and are never "empty" here.
 */
export function isEmptyAnswer(result: unknown): boolean {
    if (!result || typeof result !== 'object') return false;
    const value = result as { text?: unknown; answer?: unknown; toolCalls?: unknown };
    const hasToolCalls = Array.isArray(value.toolCalls) && value.toolCalls.length > 0;
    if (Object.prototype.hasOwnProperty.call(value, 'text') && value.text === null) return !hasToolCalls;
    if (typeof value.text === 'string') return !hasToolCalls && value.text.trim() === '';
    if (typeof value.answer === 'string') return !hasToolCalls && value.answer.trim() === '';
    return false;
}

/** Name the provider that answered, unless the result already says. */
function tagProvider(result: unknown, providerType: AIProviderType): void {
    if (!result || typeof result !== 'object') return;
    const tagged = result as { provider?: string };
    if (!tagged.provider) tagged.provider = providerType === 'aihubmix' ? 'AIMixHub' : providerType;
}

/** A provider's error body as text, for matching; empty when it cannot be serialised. */
function responseText(data: unknown): string {
    try {
        return JSON.stringify(data ?? '').slice(0, 500);
    } catch {
        return '';
    }
}

const OUT_OF_SERVICE_COOLDOWN_MS = 15 * 60_000;
const RATE_LIMIT_COOLDOWN_MS = 2 * 60_000;
const DEFAULT_COOLDOWN_MS = 45_000;

/**
 * How long one kind of request skips a provider after it failed. An account out of credit or
 * quota, or a rejected key, fails the same way minutes later, and trying it first would add a
 * failed round trip to every request; a rate limit clears within minutes; anything else may be
 * a passing fault.
 */
export function failureCooldownMs(error: unknown): number {
    const err = error as { message?: string; status?: number; response?: { status?: number; data?: unknown } };
    const status = err?.response?.status ?? err?.status;
    const text = `${err?.message ?? ''} ${responseText(err?.response?.data)}`;
    if (status === 402 || status === 401 || /QUOTA_EXCEEDED|insufficient|balance|quota limit|out of credit|recharge/i.test(text)) {
        return OUT_OF_SERVICE_COOLDOWN_MS;
    }
    if (status === 429 || /\b429\b|rate limit/i.test(text)) return RATE_LIMIT_COOLDOWN_MS;
    return DEFAULT_COOLDOWN_MS;
}

/** What the OmniRoute free-model fallback returns when every provider failed. */
export interface OmniRouteFallbackResult {
    text: string;
    providerUsed: string;
    modelUsed: string;
    isFreeModel: true;
}

function isOmniRouteFallback(result: unknown): result is OmniRouteFallbackResult {
    const r = result as Partial<OmniRouteFallbackResult> | null | undefined;
    return Boolean(r?.providerUsed) && r?.text !== undefined;
}

/** Token usage, when an operation's result reports it (text generation does). */
function reportedTokens(result: unknown): number | undefined {
    const usage = (result as { usage?: { totalTokens?: unknown } } | null | undefined)?.usage;
    return typeof usage?.totalTokens === 'number' ? usage.totalTokens : undefined;
}

export class AIProviderFactory {
    private static providers: Map<AIProviderType, AICapability> = new Map();
    private static primaryProvider: AIProviderType;
    private static fallbackProvider: AIProviderType;

    static initialize(): void {
        this.primaryProvider = config.ai.primary.provider as AIProviderType;
        this.fallbackProvider = config.ai.fallback.provider as AIProviderType;
        logger.info(`AI Provider Factory initialized with primary: ${this.primaryProvider}, fallback: ${this.fallbackProvider}`);
    }

    static async getProvider(providerType?: AIProviderType): Promise<AICapability> {
        const type = providerType || this.primaryProvider;

        if (this.providers.has(type)) {
            return this.providers.get(type)!;
        }

        const provider = await this.createProvider(type);
        this.providers.set(type, provider);
        return provider;
    }

    static async getPrimaryProvider(): Promise<AICapability> {
        return this.getProvider(this.primaryProvider);
    }

    static async getFallbackProvider(): Promise<AICapability> {
        return this.getProvider(this.fallbackProvider);
    }

    private static healthCache: Map<AIProviderType, { isHealthy: boolean; expiresAt: number }> = new Map();
    /**
     * Recent operation failures, per provider and kind of model (chat,
     * embeddings, speech). A retired chat model must not take the same
     * provider's embeddings out of rotation, and the reverse.
     */
    private static operationFailures: Map<string, number> = new Map();

    static async getWithFallback<T>(
        operation: (provider: AICapability) => Promise<T>,
        preferredProvider?: AIProviderType,
        telemetryContext?: { correlationId?: string; userId?: string; operation?: string; promptText?: string; failureScope?: string },
        requiredCapability?: string
    ): Promise<T | OmniRouteFallbackResult> {
        const allProviders = await this.buildProviderChain(preferredProvider);
        let lastError: Error | null = null;
        const context = { ...this.resolveAttemptContext(telemetryContext), failureScope: telemetryContext?.failureScope || 'any' };

        for (const [attempt, providerType] of allProviders.entries()) {
            const outcome = await this.tryProviderOperation(providerType, attempt, operation, context, requiredCapability);
            if (outcome.success) {
                return outcome.result;
            }
            if (outcome.error) {
                lastError = outcome.error;
            }
        }

        const omniResult = await this.tryOmniRouteFallback(telemetryContext?.promptText);
        if (omniResult && !isEmptyAnswer(omniResult)) {
            return omniResult;
        }

        logger.error('All AI providers failed (including OmniRoute free tier)');
        throw new AIUnavailableError(lastError?.message || 'no provider is configured or healthy');
    }

    private static async buildProviderChain(preferredProvider?: AIProviderType): Promise<AIProviderType[]> {
        let allProviders: AIProviderType[] = Array.from(new Set([
            this.primaryProvider,
            this.fallbackProvider,
            'aihubmix',
            'groq',
            'nvidia',
            'openrouter',
            'huggingface',
            'ollama',
            'openai',
            'anthropic',
            'freebuff',
        ])).filter((p): p is AIProviderType => Boolean(p));

        if (preferredProvider) {
            allProviders = Array.from(new Set([preferredProvider, ...allProviders])).filter((p): p is AIProviderType => Boolean(p));
        }

        const prioritizedProviders = await this.prioritizeConfiguredProviders(allProviders);
        if (preferredProvider && prioritizedProviders.includes(preferredProvider)) {
            return [preferredProvider, ...prioritizedProviders.filter(provider => provider !== preferredProvider)];
        }
        return prioritizedProviders;
    }

    private static async tryProviderOperation<T>(
        providerType: AIProviderType,
        attempt: number,
        operation: (provider: AICapability) => Promise<T>,
        context: { correlationId?: string; userId?: string; operation: string; failureScope: string },
        requiredCapability?: string
    ): Promise<{ success: true; result: T } | { success: false; error: Error | null }> {
        const startedAt = Date.now();
        const failureKey = `${providerType}:${context.failureScope}`;
        try {
            const provider = await this.getProvider(providerType);

            if (requiredCapability && !provider.capabilities.includes(requiredCapability)) {
                logger.debug(`AI provider ${providerType} does not support ${requiredCapability}; skipping...`);
                return { success: false, error: null };
            }

            if (!provider.isConfigured()) {
                logger.debug(`AI provider ${providerType} not configured, skipping...`);
                return { success: false, error: null };
            }

            const failedUntil = this.operationFailures.get(failureKey);
            // For most providers the health probe is a chat request, so it says nothing about the
            // embeddings model. A slow probe used up an embedding's 3.5 s budget and then took
            // embeddings out for 45 s; embeddings go by their own failures instead.
            const isHealthy = (failedUntil === undefined || Date.now() >= failedUntil) &&
                (context.failureScope === 'embeddings' || await this.checkProviderHealth(providerType, provider));
            if (!isHealthy) {
                await this.recordProviderAttempt(providerType, attempt, startedAt, context, 'error', 'provider_unhealthy');
                logger.warn(`AI provider ${providerType} unhealthy, trying next...`);
                return { success: false, error: null };
            }

            logger.info(`Using AI provider: ${providerType}`);
            const result = await operation(provider);
            // An empty answer is a failure, not a reply: the next provider gets the question
            // rather than the farmer getting a blank message. An empty transcript is a real
            // result (a silent voice note), so speech is left alone.
            if (context.failureScope !== 'speech' && isEmptyAnswer(result)) throw new Error('empty reply');
            // A success saves chat the probe (a rerank right after an embedding has 4 s), but an
            // embedding, which skips the probe, does not overturn a chat probe that just failed.
            const health = this.healthCache.get(providerType);
            const probeJustFailed = health !== undefined && !health.isHealthy && Date.now() < health.expiresAt;
            if (context.failureScope !== 'embeddings' || !probeJustFailed) {
                this.healthCache.set(providerType, { isHealthy: true, expiresAt: Date.now() + 120_000 });
            }
            this.operationFailures.delete(failureKey);
            await this.recordProviderAttempt(providerType, attempt, startedAt, context, 'success', undefined, result);
            tagProvider(result, providerType);
            return { success: true, result };
        } catch (error) {
            const cooldown = failureCooldownMs(error);
            this.operationFailures.set(failureKey, Date.now() + cooldown);
            if (cooldown >= OUT_OF_SERVICE_COOLDOWN_MS) {
                logger.warn(`AI provider ${providerType} is out of credit, out of quota or rejecting its key; ${context.failureScope} requests skip it for ${cooldown / 60_000} minutes.`);
            }
            const err = error instanceof Error ? error : new Error(String(error));
            await this.recordProviderAttempt(providerType, attempt, startedAt, context, 'error', err.message);
            logger.warn(`AI provider ${providerType} failed:`, error);
            return { success: false, error: err };
        }
    }

    private static async tryOmniRouteFallback(promptText?: string): Promise<OmniRouteFallbackResult | null> {
        if (!promptText) return null;
        try {
            const { OmniRouteService } = await import('@/services/omniRouteService');
            const fallback = await OmniRouteService.executeWithFailover([
                { role: 'user', content: promptText }
            ]);
            logger.info(
                `OmniRoute free-model fallback succeeded: ${fallback.providerUsed}/${fallback.modelUsed}`
            );
            return { text: fallback.text, providerUsed: fallback.providerUsed, modelUsed: fallback.modelUsed, isFreeModel: true };
        } catch (omniError) {
            logger.warn('OmniRoute free-model fallback also failed:', omniError);
            return null;
        }
    }

    private static resolveAttemptContext(telemetryContext?: { correlationId?: string; userId?: string; operation?: string }) {
        const requestContext = getRequestContext();
        return {
            correlationId: telemetryContext?.correlationId || requestContext?.correlationId,
            userId: telemetryContext?.userId || requestContext?.userId,
            operation: telemetryContext?.operation || 'ai_provider_request',
        };
    }

    private static async prioritizeConfiguredProviders(allProviders: AIProviderType[]): Promise<AIProviderType[]> {
        // Prioritize configured providers before unconfigured ones so requests are serviced promptly
        const configuredProviders: AIProviderType[] = [];
        const unconfiguredProviders: AIProviderType[] = [];
        for (const pType of allProviders) {
            try {
                const p = await this.getProvider(pType);
                if (p.isConfigured()) {
                    configuredProviders.push(pType);
                } else {
                    unconfiguredProviders.push(pType);
                }
            } catch {
                unconfiguredProviders.push(pType);
            }
        }
        return [...configuredProviders, ...unconfiguredProviders];

    }

    private static async checkProviderHealth(providerType: AIProviderType, provider: AICapability): Promise<boolean> {
        const now = Date.now();
        const cachedHealth = this.healthCache.get(providerType);
        let isHealthy: boolean;

        if (cachedHealth && now < cachedHealth.expiresAt) {
            isHealthy = cachedHealth.isHealthy;
        } else {
            try {
                isHealthy = await Promise.race([
                    provider.healthCheck(),
                    new Promise<boolean>((_, rej) =>
                        setTimeout(() => rej(new Error('health check timeout')), 4000)
                    ),
                ]);
            } catch {
                isHealthy = false;
            }
            this.healthCache.set(providerType, {
                isHealthy,
                expiresAt: now + (isHealthy ? 120_000 : 45_000),
            });
        }
        return isHealthy;
    }

    private static async recordProviderAttempt(
        provider: AIProviderType,
        attempt: number,
        startedAt: number,
        context: { correlationId?: string; userId?: string; operation: string },
        status: 'success' | 'error',
        error?: string,
        result?: unknown
    ): Promise<void> {
        try {
            await agentTelemetry.record({
                eventType: status === 'success' ? 'agent_request' : 'error',
                agentId: provider,
                userId: context.userId,
                durationMs: Date.now() - startedAt,
                tokensUsed: reportedTokens(result),
                // No per-token pricing tables exist in this codebase, so no honest cost
                // can be computed here — the field is omitted (persisted as NULL) rather
                // than recorded as a fake 0.
                status,
                correlationId: context.correlationId,
                metadata: {
                    operation: context.operation,
                    provider,
                    attempt: attempt + 1,
                    fallbackUsed: attempt > 0,
                    ...(error ? { error } : {}),
                },
            });
        } catch (telemetryError) {
            logger.warn('Failed to record AI provider telemetry:', telemetryError);
        }
    }

    private static async createProvider(type: AIProviderType): Promise<AICapability> {
        switch (type) {
            case 'aihubmix': {
                const { AIHubMixProvider } = await import('./providers/aihubmix');
                return new AIHubMixProvider();
            }
            case 'openrouter': {
                const { OpenRouterProvider } = await import('./providers/openRouter');
                return new OpenRouterProvider();
            }
            case 'azure_openai': {
                const { AzureOpenAIProvider } = await import('./providers/azureOpenAI');
                return new AzureOpenAIProvider();
            }
            case 'google_vertex': {
                const { GoogleVertexProvider } = await import('./providers/googleVertex');
                return new GoogleVertexProvider();
            }
            case 'openai': {
                const { OpenAIProvider } = await import('./providers/openAI');
                return new OpenAIProvider();
            }
            case 'anthropic': {
                const { AnthropicProvider } = await import('./providers/anthropic');
                return new AnthropicProvider();
            }
            case 'groq': {
                const { GroqProvider } = await import('./providers/groq');
                return new GroqProvider();
            }
            case 'freebuff': {
                const { FreebuffProvider } = await import('./providers/freebuff');
                return new FreebuffProvider();
            }
            case 'ollama': {
                const { OllamaProvider } = await import('./providers/ollama');
                return new OllamaProvider();
            }
            case 'nvidia': {
                const { NVIDIAProvider } = await import('./providers/nvidia');
                return new NVIDIAProvider();
            }
            case 'huggingface': {
                const { HuggingFaceProvider } = await import('./providers/huggingface');
                return new HuggingFaceProvider();
            }
            default:
                throw new Error(`Unknown AI provider type: ${type}`);
        }
    }
}

// Router for intelligent request routing
export class AIRouter {
    private static providerWeights: Map<AIProviderType, number> = new Map();

    static setProviderWeight(provider: AIProviderType, weight: number): void {
        this.providerWeights.set(provider, weight);
    }

    private static getFallbackPrompt(requestType: string, params: { prompt?: string; context?: string; query?: string }) {
        if (requestType === 'generate') return params.prompt;
        if (requestType === 'reason') return buildGroundedReasoningPrompt(params.context || '', params.query || '');
        return undefined;
    }

    static async routeRequest(
        requestType: 'generate' | 'embed' | 'speech' | 'classify' | 'reason' | 'weather' | 'disease_alerts' | 'vision' | 'video',
        params: any
    ): Promise<any> {
        const result = await AIProviderFactory.getWithFallback(async (provider) => {
            switch (requestType) {
                case 'generate':
                    return provider.generateText(params.prompt, params.options);
                case 'embed':
                    return await provider.createEmbedding(params.text, params.options);
                case 'speech':
                    if (params.text) {
                        return provider.textToSpeech(params.text, params.options);
                    }
                    return provider.speechToText(params.audio, params.options);
                case 'classify':
                    return provider.classify(params.input, params.options);
                case 'reason':
                    return provider.analyzeWithReasoning(params.context, params.query, params.options);
                case 'weather': {
                    const { WeatherService } = await import('@/services/weatherService');
                    return WeatherService.getByLocation(params.location);
                }
                case 'disease_alerts': {
                    const { FAOService } = await import('@/services/faoService');
                    return FAOService.getDiseaseAlerts(params.region, params.crop);
                }
                case 'vision':
                    return provider.analyzeImage(params.imageData, params.prompt, params.options);
                case 'video':
                    return provider.analyzeVideo(params.videoData, params.prompt, params.options);
                default:
                    throw new Error(`Unknown request type: ${requestType}`);
            }
        }, params.options?.preferredProvider, {
            promptText: this.getFallbackPrompt(requestType, params),
            failureScope: requestType === 'embed' ? 'embeddings' : requestType === 'speech' ? 'speech' : 'chat',
        }, requestType === 'vision' || requestType === 'video' ? 'vision' : undefined);

        // Normalize OmniRoute free-model fallback result into the standard shape callers expect.
        if (isOmniRouteFallback(result)) {
            if (requestType === 'reason') {
                const text = result.text ?? '';
                const visuals = extractVisuals(text);
                const cleanAnswer = text
                    .replace(/<visuals>[\s\S]*?<\/visuals>/gi, '')
                    .replace(/```json[\s\S]*?```/gi, '')
                    .trim();
                return {
                    reasoning: `Synthesized via live AI reasoning (${result.providerUsed}/${result.modelUsed}).`,
                    answer: cleanAnswer,
                    visuals: visuals || { kpis: [], charts: [], images: [], videos: [] },
                    providerUsed: result.providerUsed,
                    modelUsed: result.modelUsed,
                    isFreeModel: result.isFreeModel,
                };
            }
            return { text: result.text, providerUsed: result.providerUsed, modelUsed: result.modelUsed, isFreeModel: result.isFreeModel };
        }
        return result;
    }
}
