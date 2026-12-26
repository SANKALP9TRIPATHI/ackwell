import {
  createErrorHandler,
  createHttpLoggerMiddleware,
  createRequestIdMiddleware,
  NotFoundError,
  UnauthorizedError,
  type DnsResolver,
  type RateLimiter,
  type SecretCipher,
  type SsrfOptions,
} from '@ackwell/shared';
import cors from 'cors';
import express, { Router, type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { CoreController } from './controllers/core.controller.js';
import {
  createApiKeyAuthMiddleware,
  createJwtAuthMiddleware,
  createRateLimitMiddleware,
  createRbacMiddleware,
  type JwtVerifier,
} from './middleware/auth.middleware.js';
import { openApiSpec } from './openapi.js';
import type { CoreRepository } from './repositories/core.repository.js';
import { CoreService } from './services/core.service.js';

export interface ReadinessProbe {
  check(): Promise<{ ok: boolean; postgres: boolean; redis: boolean }>;
}

export interface CoreAppDeps {
  repo: CoreRepository;
  jwtVerifier: JwtVerifier;
  rateLimiter: RateLimiter;
  cipher: SecretCipher;
  logger: Logger;
  instanceId: string;
  allowedOrigins: string[];
  ssrfOptions: SsrfOptions;
  dnsResolver?: DnsResolver;
  rateLimitApiPerMin: number;
  rateLimitIngestPerMin: number;
  metricsToken: string | null;
  readiness: ReadinessProbe;
}

/**
 * Composition root for Core API (strict layering: routes → controllers → services → repositories).
 */
export function createCoreApp(deps: CoreAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  let totalRequests = 0;
  let totalErrors = 0;
  const startedAt = Date.now();

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || deps.allowedOrigins.includes(origin)) callback(null, true);
        else callback(null, false);
      },
      credentials: true,
    }),
  );
  // SRS NFR-SEC-04: cap JSON payload at 64 KB
  app.use(express.json({ limit: '64kb' }));
  app.use(createRequestIdMiddleware());
  app.use((_req, res, next) => {
    totalRequests += 1;
    // Makes Nginx round-robin load balancing immediately visible in curl/browser headers!
    res.setHeader('X-Ackwell-Instance', deps.instanceId);
    res.on('finish', () => {
      if (res.statusCode >= 500) totalErrors += 1;
    });
    next();
  });
  app.use(createHttpLoggerMiddleware(deps.logger));

  // Health, readiness, metrics, and OpenAPI contract
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'core-api', instanceId: deps.instanceId });
  });

  app.get('/ready', async (_req, res) => {
    const probe = await deps.readiness.check();
    res.status(probe.ok ? 200 : 503).json({
      status: probe.ok ? 'ready' : 'unavailable',
      postgres: probe.postgres,
      redis: probe.redis,
      instanceId: deps.instanceId,
    });
  });

  app.get('/metrics', (req, res, next) => {
    if (deps.metricsToken && req.header('authorization') !== `Bearer ${deps.metricsToken}`) {
      next(new UnauthorizedError('Invalid metrics token'));
      return;
    }
    const uptimeSec = Math.floor((Date.now() - startedAt) / 1000);
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res
      .status(200)
      .send(
        [
          '# HELP ackwell_http_requests_total Total HTTP requests handled by this instance',
          '# TYPE ackwell_http_requests_total counter',
          `ackwell_http_requests_total{instance="${deps.instanceId}"} ${totalRequests}`,
          '# HELP ackwell_http_errors_total Total 5xx HTTP responses handled by this instance',
          '# TYPE ackwell_http_errors_total counter',
          `ackwell_http_errors_total{instance="${deps.instanceId}"} ${totalErrors}`,
          '# HELP ackwell_uptime_seconds Instance uptime in seconds',
          '# TYPE ackwell_uptime_seconds gauge',
          `ackwell_uptime_seconds{instance="${deps.instanceId}"} ${uptimeSec}`,
          '',
        ].join('\n'),
      );
  });

  app.get('/docs.json', (_req, res) => {
    res.status(200).json(openApiSpec);
  });

  const service = new CoreService(deps.repo, deps.cipher, deps.ssrfOptions, deps.dnsResolver);
  const controller = new CoreController(service);

  const requireJwt = createJwtAuthMiddleware(deps.jwtVerifier);
  const requireApiKey = createApiKeyAuthMiddleware(deps.repo);
  const ipRateLimit = createRateLimitMiddleware(deps.rateLimiter, {
    limit: deps.rateLimitApiPerMin,
    windowSeconds: 60,
    keyFn: (req) => `api:ip:${req.ip ?? 'unknown'}`,
    failOpen: true,
  });
  const ingestRateLimit = createRateLimitMiddleware(deps.rateLimiter, {
    limit: deps.rateLimitIngestPerMin,
    windowSeconds: 60,
    keyFn: (req) => `ingest:key:${req.apiKeyId ?? req.ip ?? 'unknown'}`,
    failOpen: true,
  });

  const v1 = Router();

  // Machine-to-machine event ingestion (API Key + per-key Redis rate limit)
  v1.post('/events', requireApiKey, ingestRateLimit, controller.ingestEvent);

  // Dashboard routes (JWT + per-IP rate limit + workspace RBAC)
  v1.use(requireJwt, ipRateLimit);
  v1.get('/workspaces', controller.listWorkspaces);
  v1.post('/workspaces', controller.createWorkspace);

  const viewer = createRbacMiddleware(deps.repo, 'viewer');
  const admin = createRbacMiddleware(deps.repo, 'admin');
  const owner = createRbacMiddleware(deps.repo, 'owner');

  v1.get('/workspaces/:wsId/members', viewer, controller.listMembers);
  v1.post('/workspaces/:wsId/members', owner, controller.addMember);
  v1.patch('/workspaces/:wsId/members/:userId', owner, controller.updateMemberRole);
  v1.delete('/workspaces/:wsId/members/:userId', owner, controller.removeMember);

  v1.get('/workspaces/:wsId/api-keys', viewer, controller.listApiKeys);
  v1.post('/workspaces/:wsId/api-keys', admin, controller.createApiKey);
  v1.delete('/workspaces/:wsId/api-keys/:keyId', admin, controller.revokeApiKey);

  v1.get('/workspaces/:wsId/endpoints', viewer, controller.listEndpoints);
  v1.get('/workspaces/:wsId/endpoints/:epId', viewer, controller.getEndpoint);
  v1.post('/workspaces/:wsId/endpoints', admin, controller.createEndpoint);
  v1.patch('/workspaces/:wsId/endpoints/:epId', admin, controller.updateEndpoint);
  v1.delete('/workspaces/:wsId/endpoints/:epId', admin, controller.deleteEndpoint);
  v1.post('/workspaces/:wsId/endpoints/:epId/test', admin, controller.sendTestEvent);

  v1.get('/workspaces/:wsId/events', viewer, controller.listEvents);
  v1.get('/workspaces/:wsId/deliveries', viewer, controller.listDeliveries);
  v1.get('/workspaces/:wsId/deliveries/:delId', viewer, controller.getDeliveryDetail);
  v1.post('/workspaces/:wsId/deliveries/:delId/replay', admin, controller.replayDelivery);
  v1.get('/workspaces/:wsId/metrics', viewer, controller.getMetrics);

  app.use('/v1', v1);

  app.use((_req, _res, next) => {
    next(new NotFoundError('Route not found'));
  });
  app.use(createErrorHandler(deps.logger));

  return app;
}
