import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { logger } from '@/utils/logger';
import { reserveHttpReplay, completeHttpReplay, renewHttpReplay, resetHttpReplayForTests } from '@/services/httpReplayStore';

interface CachedResponse {
  statusCode: number;
  body: unknown;
  cachedAt: number;
  requestHash: string;
}

// Redis atomically reserves or replays requests. Production does not fall back
// to process-local state, which cannot coordinate replicas.
// Keys are scoped to the caller (user id, or client IP for anonymous requests) +
// method + path so a key can never replay another principal's response.
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const INFLIGHT_TTL_MS = 60 * 1000;
const MAX_HEARTBEAT_MS = 30 * 60 * 1000;

// Keep supported long-running handlers reserved. A disconnect alone does not
// prove that the mutation stopped. Bound the timer even for a broken handler.
const activeHeartbeats = new Set<() => void>();
function startReplayHeartbeat(inflightKey: string, owner: string): () => void {
  const started = Date.now();
  let renewing = false;
  const stop = (): void => {
    clearInterval(timer);
    activeHeartbeats.delete(stop);
  };
  const timer = setInterval(() => {
    if (Date.now() - started >= MAX_HEARTBEAT_MS) { stop(); return; }
    if (renewing) return;
    renewing = true;
    void renewHttpReplay(inflightKey, owner, INFLIGHT_TTL_MS)
      .then(renewed => {
        if (!renewed) {
          stop();
          logger.warn('Idempotency lease ownership lost during request');
        }
      })
      .catch(error => logger.error('Idempotency lease renewal failed:', error))
      .finally(() => { renewing = false; });
  }, INFLIGHT_TTL_MS / 3);
  timer.unref();
  activeHeartbeats.add(stop);
  return stop;
}

// Canonicalize JSON objects without changing the order of array elements.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key: string, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return item;
  });
}

function scopedKey(req: Request, rawKey: string): string {
  const principal = req.user?.userId ? `u:${req.user.userId}` : `ip:${req.ip || 'unknown'}`;
  const material = `${principal}|${req.method}|${req.baseUrl || ''}${req.path}|${rawKey}`;
  return crypto.createHash('sha256').update(material).digest('hex');
}

function replayCachedResponse(res: Response, value: string, requestHash: string): void {
    let cached: CachedResponse;
    try {
      cached = JSON.parse(value) as CachedResponse;
      if (!cached || !Number.isInteger(cached.statusCode) || cached.statusCode < 200 || cached.statusCode >= 300) throw new Error('Invalid replay record');
    } catch {
      res.status(409).json({ success: false, errorCode: 'IDEMPOTENCY_REPLAY_UNCERTAIN', error: 'Stored replay record cannot be verified' });
      return;
    }
    if (cached.requestHash !== requestHash) {
      res.status(409).json({ success: false, errorCode: 'IDEMPOTENCY_KEY_REUSED', error: 'Idempotency key is bound to another request or an older replay record' });
      return;
    }
    logger.info('Idempotency hit: Replaying cached response');
    res.setHeader('X-Cache-Lookup', 'HIT-IDEMPOTENT');
    res.status(cached.statusCode).json(cached.body);
    return;
}

/**
 * Idempotency Middleware for High-Reliability Mobile Submissions
 * Prevents double-creation of visits, charges, or SMS alerts during spotty 2G mobile retransmissions.
 */
export async function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  // Only apply to state-mutating requests
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
    return next();
  }

  // Confirmation has its own durable identity and must recheck current
  // account/farmer scope even on replay; do not serve a stale HTTP cache hit.
  if (/\/upload\/confirm\/?$/i.test(req.path)) return next();

  // Manual review creation owns its durable identity and rechecks authorization on replay.
  if (req.method === 'POST' && /\/ai\/reviews\/?$/i.test(req.path)) return next();

  // Knowledge asks own their durable write admission. Never replay a stale answer or share token here.
  if (req.method === 'POST' && /\/knowledge\/ask\/?$/i.test(req.path)) return next();

  // Workflow receipts are transaction-owned and recheck current account scope.
  if (/\/workflows(?:\/[^/]+(?:\/publish)?)?\/?$/i.test(req.path)) return next();

  const rawKey = (req.headers['x-idempotency-key'] || req.headers['idempotency-key']) as string | undefined;

  if (!rawKey) return next();
  if (typeof rawKey !== 'string' || rawKey.length > 256) {
    res.status(400).json({ success: false, errorCode: 'INVALID_IDEMPOTENCY_KEY', error: 'Invalid idempotency key' });
    return;
  }
  let requestHash: string;
  try {
    requestHash = crypto.createHash('sha256')
      .update(canonicalJson({ body: req.body, query: req.query })).digest('hex');
  } catch {
    // Reject unrepresentable payloads before acquiring a replay reservation.
    res.status(400).json({ success: false, errorCode: 'INVALID_IDEMPOTENCY_PAYLOAD', error: 'Request payload cannot be processed' });
    return;
  }

  const key = scopedKey(req, rawKey);
  const cacheKey = `idem:${key}`;
  const inflightKey = `idem:inflight:${key}`;

  const owner = crypto.randomUUID();
  let reservation: Awaited<ReturnType<typeof reserveHttpReplay>>;
  try {
    reservation = await reserveHttpReplay(cacheKey, inflightKey, owner, INFLIGHT_TTL_MS);
  } catch (error) {
    logger.error('Idempotency reservation unavailable:', error);
    res.status(503).json({ success: false, errorCode: 'IDEMPOTENCY_UNAVAILABLE', error: 'Request replay protection unavailable; retry later' });
    return;
  }
  if (reservation.kind === 'cached') {
    return replayCachedResponse(res, reservation.value, requestHash);
  }
  if (reservation.kind === 'inflight') {
    res.status(409).json({ success: false, error: 'Duplicate request in progress', errorCode: 'IDEMPOTENT_IN_FLIGHT' });
    return;
  }

  const stopHeartbeat = startReplayHeartbeat(inflightKey, owner);
  res.once?.('finish', stopHeartbeat);
  const originalJson = res.json.bind(res);
  let completed = false;
  res.json = (body: unknown): Response => {
    if (!completed) {
      completed = true;
      stopHeartbeat();
      const record: CachedResponse | null = res.statusCode >= 200 && res.statusCode < 300
        ? { statusCode: res.statusCode, body, cachedAt: Date.now(), requestHash }
        : null;
      void completeHttpReplay(cacheKey, inflightKey, owner, record ? JSON.stringify(record) : null, IDEMPOTENCY_TTL_MS)
        .then(published => { if (!published) logger.warn('Idempotency lease expired before completion'); })
        .catch(error => logger.error('Could not publish idempotency response:', error));
    }
    return originalJson(body);
  };
  // A disconnected client does not imply the server-side mutation stopped.
  // Keep renewing until response completion or the bounded heartbeat deadline.

  next();
}

export function clearIdempotencyStore(): void {
  for (const stop of activeHeartbeats) stop();
  resetHttpReplayForTests();
}
