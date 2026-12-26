import { Router, type RequestHandler } from 'express';
import type { AuthController } from './auth.controller.js';

export interface AuthRouterOptions {
  /** Per-IP limiter protecting credential/OAuth endpoints from brute-force attacks. */
  authRateLimit?: RequestHandler;
}

export function createAuthRouter(
  controller: AuthController,
  options: AuthRouterOptions = {},
): Router {
  const router = Router();
  const limit: RequestHandler = options.authRateLimit ?? ((_req, _res, next) => next());

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'auth-service' });
  });
  router.post('/register', limit, controller.register);
  router.post('/login', limit, controller.login);
  router.post('/refresh', limit, controller.refresh);
  router.post('/logout', limit, controller.logout);
  router.get('/me', controller.me);
  router.get('/oauth/github', limit, controller.githubRedirect);
  router.get('/oauth/github/callback', limit, controller.githubCallback);

  return router;
}
