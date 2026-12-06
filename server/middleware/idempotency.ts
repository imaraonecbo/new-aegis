import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { db } from '../db/database';
import { logger } from './logger';
import { asyncHandler } from './asyncHandler';
import { IdempotencyRow } from '../db/database';

const financialWritePaths = new Set([
  '/treasury/deposit',
  '/treasury/withdraw-net-profit',
  '/treasury/route-profits'
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const idempotencyMiddleware = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  // Never cache login tokens or non-financial responses.
  if (req.path.startsWith('/auth/') || !financialWritePaths.has(req.path)) return next();

  const header = req.headers['idempotency-key'];
  const idempotencyKey = typeof header === 'string' ? header : '';
  if (!idempotencyKey) {
    return res.status(400).json({
      error: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'Financial transactions must provide a unique Idempotency-Key header to prevent double-spending.'
    });
  }
  if (!/^[\x21-\x7e]{1,128}$/.test(idempotencyKey)) {
    return res.status(400).json({ error: 'INVALID_IDEMPOTENCY_KEY' });
  }

  const requestHash = crypto.createHash('sha256').update(`${req.method}\n${JSON.stringify(req.body || {})}`).digest('hex');
  const requestEndpoint = `${req.method}:${req.originalUrl}`;
  const actorId = req.user?.id && UUID_PATTERN.test(req.user.id) ? req.user.id : null;

  const respondForExisting = (record: IdempotencyRow) => {
    if (record.endpoint !== requestEndpoint || record.request_hash !== requestHash || record.user_id !== actorId) {
      return res.status(409).json({
        error: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This idempotency key was already used for a different request.'
      });
    }
    if (record.response_status === 102) {
      return res.status(409).json({
        error: 'IDEMPOTENT_REQUEST_IN_PROGRESS',
        message: 'A request with this idempotency key is still being processed.'
      });
    }
    logger.audit('Replaying idempotent cached response', { idempotencyKey, endpoint: req.originalUrl });
    res.setHeader('X-Idempotent-Replay', 'true');
    return res.status(record.response_status).json(record.response_body);
  };

  const existing = await db.getIdempotencyRecord(idempotencyKey);
  if (existing) return respondForExisting(existing);

  // Reserve the key before executing the handler. Concurrent retries receive 409 instead of duplicating a write.
  const pending: IdempotencyRow = {
    idempotency_key: idempotencyKey,
    endpoint: requestEndpoint,
    request_hash: requestHash,
    response_status: 102,
    response_body: { pending: true },
    user_id: actorId,
    expires_at: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    created_at: new Date().toISOString()
  };
  const reserved = await db.saveIdempotencyRecord(pending);
  if (!reserved) {
    const raced = await db.getIdempotencyRecord(idempotencyKey);
    if (raced) return respondForExisting(raced);
    return res.status(503).json({ error: 'IDEMPOTENCY_STORAGE_UNAVAILABLE' });
  }

  const originalJson = res.json.bind(res);
  let responseQueued = false;
  res.json = function (body: any) {
    if (responseQueued) return res;
    responseQueued = true;
    const status = res.statusCode;
    if (status >= 500) {
      Promise.resolve(db.deleteIdempotencyRecord(idempotencyKey, requestHash))
        .catch(() => undefined)
        .then(() => originalJson(body));
      return res;
    }

    const completed: IdempotencyRow = {
      ...pending,
      response_status: status,
      response_body: body,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    };
    Promise.resolve(db.saveIdempotencyRecord(completed)).then(saved => {
      if (saved) return originalJson(body);
      if (!res.headersSent) {
        res.status(503);
        return originalJson({ error: 'IDEMPOTENCY_STORAGE_UNAVAILABLE' });
      }
    }).catch(() => {
      if (!res.headersSent) {
        res.status(503);
        return originalJson({ error: 'IDEMPOTENCY_STORAGE_UNAVAILABLE' });
      }
    });
    return res;
  };

  next();
});
