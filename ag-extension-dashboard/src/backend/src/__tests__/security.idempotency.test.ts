import { Request, Response, NextFunction } from 'express';
import { idempotencyMiddleware, clearIdempotencyStore } from '@/middleware/idempotencyMiddleware';

interface MockResponse extends Partial<Response> {
  body?: unknown;
  json: (body: unknown) => Response;
}

describe('Deep-Tier Network Reliability — Idempotency Key Middleware', () => {
  let mockRequest: Partial<Request>;
  let mockResponse: MockResponse;
  let nextFunction: NextFunction;
  let originalJsonSpy: jest.Mock;

  beforeEach(() => {
    clearIdempotencyStore();
    originalJsonSpy = jest.fn().mockImplementation(function (body) {
      mockResponse.body = body;
      return mockResponse;
    });

    mockRequest = {
      method: 'POST',
      path: '/api/visits',
      headers: {
        'x-idempotency-key': 'visit_uuid_12345_unique',
      },
      body: { farmerId: 'farmer_001', notes: 'Checked maize crop for rust' },
    };
    mockResponse = {
      statusCode: 201,
      status: jest.fn().mockImplementation(function (code) {
        mockResponse.statusCode = code;
        return mockResponse;
      }),
      setHeader: jest.fn(),
      json: originalJsonSpy,
    };
    nextFunction = jest.fn();
  });

  afterEach(() => {
    clearIdempotencyStore();
    jest.useRealTimers();
  });

  it('keeps a long-running request reserved beyond the initial lease', async () => {
    jest.useFakeTimers();
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);
    await jest.advanceTimersByTimeAsync(180_000);
    const retry: MockResponse = { statusCode: 200, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const retryNext = jest.fn();
    await idempotencyMiddleware(mockRequest as Request, retry as Response, retryNext);
    expect(retryNext).not.toHaveBeenCalled();
    expect(retry.status).toHaveBeenCalledWith(409);
    mockResponse.json({ success: true });
    const replay: MockResponse = { statusCode: 200, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await idempotencyMiddleware(mockRequest as Request, replay as Response, retryNext);
    expect(retryNext).not.toHaveBeenCalled();
    expect(replay.status).toHaveBeenCalledWith(201);
    expect(replay.json).toHaveBeenCalledWith({ success: true });
  });

  it('should process first request and cache the 201 response', async () => {
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);

    expect(nextFunction).toHaveBeenCalled();

    // Emulate route handler completing
    mockResponse.json!({ success: true, visitId: 'visit_999' });

    expect(originalJsonSpy).toHaveBeenCalledWith({ success: true, visitId: 'visit_999' });
    expect(mockResponse.body).toEqual({ success: true, visitId: 'visit_999' });
  });

  it('should replay cached response on duplicate retry without calling next() handler again', async () => {
    // 1st request
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);
    mockResponse.json!({ success: true, visitId: 'visit_999' });

    // 2nd request (spotty 2G retry with identical key)
    const secondReq = { ...mockRequest };
    const secondRes: MockResponse = {
      statusCode: 200,
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
      json: jest.fn().mockReturnThis(),
    };
    const secondNext = jest.fn();

    await idempotencyMiddleware(secondReq as Request, secondRes as Response, secondNext);

    // Should NOT call handler a second time!
    expect(secondNext).not.toHaveBeenCalled();
    expect(secondRes.setHeader).toHaveBeenCalledWith('X-Cache-Lookup', 'HIT-IDEMPOTENT');
    expect(secondRes.status).toHaveBeenCalledWith(201);
    expect(secondRes.json).toHaveBeenCalledWith({ success: true, visitId: 'visit_999' });
  });
  it('rejects a reused key with a different payload', async () => {
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);
    mockResponse.json({ success: true });
    const retry = { ...mockRequest, body: { farmerId: 'other' } };
    const response: MockResponse = { statusCode: 200, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    await idempotencyMiddleware(retry as Request, response as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'IDEMPOTENCY_KEY_REUSED' }));
  });
  it('rejects excessively nested JSON without reserving the key or calling the handler', async () => {
    mockRequest.body = JSON.parse('['.repeat(20000) + '0' + ']'.repeat(20000));
    await expect(idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction)).resolves.toBeUndefined();
    expect(nextFunction).not.toHaveBeenCalled();
    expect(mockResponse.statusCode).toBe(400);
    expect(mockResponse.body).toEqual(expect.objectContaining({ errorCode: 'INVALID_IDEMPOTENCY_PAYLOAD' }));
    // A valid request with the same key can still acquire the reservation.
    mockRequest.body = { farmerId: 'farmer_001' };
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalledTimes(1);
  });
  it.each(['/api/upload/confirm', '/api/v1/upload/confirm', '/api/v1/en/upload/confirm/', '/api/knowledge/ask', '/api/v1/knowledge/ask/'])('does not cache domain-idempotent direct confirmation: %s', async path => {
    mockRequest = { ...mockRequest, path };
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalledTimes(1);
    expect(mockResponse.json).toBe(originalJsonSpy);
    mockResponse.json({ success: true });
    const retryNext = jest.fn();
    await idempotencyMiddleware(mockRequest as Request, mockResponse as Response, retryNext);
    expect(retryNext).toHaveBeenCalledTimes(1);
  });
});
