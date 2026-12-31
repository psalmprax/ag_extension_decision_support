import { createHash } from 'node:crypto';
import { AIRouter } from '@/services/aiProvider/aiProvider';
import { config } from '@/config';
import { getRequestContext } from '@/services/requestContext';

/**
 * Single source of truth for embedding generation.
 *
 * - Honors AI_EMBEDDINGS_PROVIDER / AI_EMBEDDINGS_MODEL instead of whatever
 *   provider happens to be first in the generic cascade.
 * - Pins the vector length to EMBEDDING_DIMENSIONS (the pgvector column width in
 *   knowledge_articles / knowledge_chunks / search_cache). OpenAI text-embedding-3
 *   models accept a `dimensions` parameter; nomic-embed-text is natively 768.
 * - Rejects vectors of the wrong length with an actionable error instead of
 *   letting Postgres fail every upsert with "expected N dimensions".
 *
 * In-memory LRU cache (TTL 10 min, 1000 entries) prevents the same query text
 * from being embedded 3x per askQuestion() call.
 */

import { EMBEDDING_DIMENSIONS } from '@/services/embeddingDimensions';
export { EMBEDDING_DIMENSIONS };

interface CacheEntry {
    embedding: number[];
    timestamp: number;
}

// Map preserves insertion order — oldest entries are first
const cache = new Map<string, CacheEntry>();
const MAX_ENTRIES = 1000;
const MAX_IN_FLIGHT = 128;
const DEADLINE_MS = 3500;
const inFlight = new Map<string, Promise<number[]>>();
const counters = { requests: 0, hits: 0, coalesced: 0, successfulCoalesced: 0, providerStarts: 0, failures: 0, capacityRejected: 0 };
const TTL_MS = 10 * 60 * 1000; // 10 minutes
const EVICT_COUNT = Math.floor(MAX_ENTRIES * 0.2); // Remove 20% on eviction

function pruneExpired(): void {
    const now = Date.now();
    for (const [key, value] of cache) if (now - value.timestamp >= TTL_MS) cache.delete(key);
}
const expiryTimer = setInterval(pruneExpired, 60_000);
expiryTimer.unref();

function evict(): void {
    if (cache.size <= MAX_ENTRIES) return;
    const keys = cache.keys();
    for (let i = 0; i < EVICT_COUNT; i++) {
        const next = keys.next();
        if (next.done) break;
        cache.delete(next.value);
    }
}

export class EmbeddingDimensionError extends Error {
    constructor(actual: number) {
        super(
            `Embedding provider "${config.ai.embeddings.provider}" / model "${config.ai.embeddings.model}" returned ${actual} dimensions ` +
            `but the vector columns are ${EMBEDDING_DIMENSIONS}-wide. Set AI_EMBEDDINGS_MODEL to a model that supports ` +
            `${EMBEDDING_DIMENSIONS} dims (e.g. text-embedding-3-small/large with dimensions, or nomic-embed-text) ` +
            `or set EMBEDDING_DIMENSIONS and re-run the vector migration.`
        );
        this.name = 'EmbeddingDimensionError';
    }
}

export function assertEmbeddingDimensions(embedding: number[]): void {
    if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIMENSIONS) {
        throw new EmbeddingDimensionError(Array.isArray(embedding) ? embedding.length : 0);
    }
    // for...of also visits holes in sparse arrays; Array.every would skip them.
    for (const value of embedding) {
        if (!Number.isFinite(value)) throw new Error('Embedding contains a non-finite numeric component');
    }
}

/**
 * Get embedding for text, using cache if available.
 */
export async function getEmbedding(text: string): Promise<number[]> {
    // Do not equate distinct strings: case and whitespace can affect embeddings.
    const context = getRequestContext();
    const scope = context?.userId ? ['actor', context.userId]
        : context ? ['anonymous', context.correlationId] : ['background'];
    const key = createHash('sha256').update(JSON.stringify([
        scope, config.ai.embeddings.provider, config.ai.embeddings.model, EMBEDDING_DIMENSIONS, text,
    ])).digest('hex');
    counters.requests++;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.timestamp < TTL_MS) {
        counters.hits++;
        cache.delete(key);
        cache.set(key, cached);
        return cached.embedding.slice();
    }
    cache.delete(key);

    let operation = inFlight.get(key);
    const coalesced = operation !== undefined;
    if (operation) {
        counters.coalesced++;
    } else {
        if (inFlight.size >= MAX_IN_FLIGHT) {
            counters.capacityRejected++;
            throw new Error('Embedding generation capacity exhausted');
        }
        counters.providerStarts++;
        operation = startProviderCall(key, text);
    }

    // Each caller waits DEADLINE_MS from its own call. Timing out does not cancel the
    // provider call: a retry joins it rather than failing at once, and its result is cached.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Embedding generation timed out after 3500ms')), DEADLINE_MS);
    });
    try {
        const embedding = await Promise.race([operation, deadline]);
        if (coalesced) counters.successfulCoalesced++;
        return embedding.slice();
    } catch (error) {
        counters.failures++;
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * One provider call for `key`, checked and cached when it answers. It holds an in-flight
 * slot until it settles, whether or not anyone is still waiting for it.
 */
function startProviderCall(key: string, text: string): Promise<number[]> {
    const operation = Promise.resolve().then(() => AIRouter.routeRequest('embed', {
        text,
        options: {
            preferredProvider: config.ai.embeddings.provider,
            model: config.ai.embeddings.model,
            dimensions: EMBEDDING_DIMENSIONS,
        },
    })).then(result => {
        const embedding: number[] = result?.embedding ?? [];
        assertEmbeddingDimensions(embedding);
        const snapshot = embedding.slice();
        cache.set(key, { embedding: snapshot, timestamp: Date.now() });
        evict();
        return snapshot;
    });
    inFlight.set(key, operation);
    // Free the slot however the call ends; this also consumes a rejection nobody waits for.
    const release = () => { if (inFlight.get(key) === operation) inFlight.delete(key); };
    void operation.then(release, release);
    return operation;
}

/**
 * Process-local counters; providerStarts counts router invocations, not billed attempts.
 * Other counts are per call to getEmbedding: failures are calls that timed out or got an error
 * or an invalid vector (capacityRejected counts the calls refused for want of a slot).
 */
export function getEmbeddingCacheStats() {
    return {
        size: cache.size, maxSize: MAX_ENTRIES,
        inFlight: inFlight.size, maxInFlight: MAX_IN_FLIGHT,
        ...counters,
        hitRate: counters.requests ? counters.hits / counters.requests : 0,
        avoidedRouterCalls: counters.hits + counters.successfulCoalesced,
    };
}
