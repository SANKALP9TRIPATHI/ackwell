import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { AppError, ValidationError, type ErrorDetail } from '../errors/app-error.js';
import { uuidv7 } from '../ids/uuidv7.js';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
    }
  }
}

/**
 * Propagates incoming X-Request-Id (e.g. from Nginx) or generates a UUIDv7 correlation ID.
 */
export function createRequestIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header('x-request-id');
    const id = incoming && incoming.length > 0 && incoming.length <= 128 ? incoming : uuidv7();
    req.requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  };
}

/**
 * Logs request completion with correlation ID, status, and latency.
 */
export function createHttpLoggerMiddleware(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = performance.now();
    res.on('finish', () => {
      const latencyMs = Math.round((performance.now() - start) * 100) / 100;
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          route: req.originalUrl,
          statusCode: res.statusCode,
          latencyMs,
        },
        'http_request',
      );
    });
    next();
  };
}

interface ZodLikeError {
  name: string;
  issues: Array<{ path: Array<PropertyKey>; message: string }>;
}

function isZodError(err: unknown): err is ZodLikeError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'ZodError' &&
    'issues' in err &&
    Array.isArray((err as { issues: unknown }).issues)
  );
}

/**
 * Global Express error handler mapping all errors into our ADR-0003 JSON envelope.
 * Never leaks stack traces or internal details to clients.
 */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) {
      return;
    }

    const requestId = req.requestId;

    if (err instanceof AppError) {
      res.status(err.statusCode).json(err.toEnvelope(requestId));
      return;
    }

    if (isZodError(err)) {
      const details: ErrorDetail[] = err.issues.map((issue) => ({
        field: issue.path.map(String).join('.'),
        reason: issue.message,
      }));
      const validationErr = new ValidationError('Invalid request input', details);
      res.status(validationErr.statusCode).json(validationErr.toEnvelope(requestId));
      return;
    }

    // Handle body-parser malformed JSON or payload-too-large errors cleanly
    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type: unknown }).type === 'entity.parse.failed'
    ) {
      const parseErr = new ValidationError('Malformed JSON request body');
      res.status(parseErr.statusCode).json(parseErr.toEnvelope(requestId));
      return;
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type: unknown }).type === 'entity.too.large'
    ) {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds maximum allowed size',
          requestId,
        },
      });
      return;
    }

    logger.error({ err, requestId }, 'unhandled_error');
    res.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        requestId,
      },
    });
  };
}
