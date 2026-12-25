import pino, { type Logger } from 'pino';

/**
 * Creates a structured JSON logger with automatic redaction of secrets.
 * Always use this instead of console.log in services and workers.
 */
export function createLogger(service: string): Logger {
  return pino({
    level: process.env.LOG_LEVEL ?? 'info',
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        '*.password',
        '*.passwordHash',
        '*.refreshToken',
        '*.tokenHash',
        '*.accessToken',
        '*.apiKey',
        '*.signingSecret',
        '*.secret',
      ],
      censor: '[REDACTED]',
    },
  });
}
