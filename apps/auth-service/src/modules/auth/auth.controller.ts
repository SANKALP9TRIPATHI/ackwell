import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@ackwell/shared';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthService } from './auth.service.js';
import type { GitHubOAuthClient } from './github-oauth.client.js';
import type { TokenService } from './token.service.js';

export const REFRESH_COOKIE_NAME = 'ackwell_refresh';
export const OAUTH_STATE_COOKIE_NAME = 'ackwell_oauth_state';

const PASSWORD_POLICY = {
  minLength: 10,
  maxLength: 128,
} as const;

export const strongPasswordSchema = z
  .string()
  .min(
    PASSWORD_POLICY.minLength,
    `Password must be at least ${PASSWORD_POLICY.minLength} characters`,
  )
  .max(
    PASSWORD_POLICY.maxLength,
    `Password must be at most ${PASSWORD_POLICY.maxLength} characters`,
  )
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character');

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: strongPasswordSchema,
  displayName: z.string().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

export interface AuthControllerConfig {
  isProduction: boolean;
  refreshTokenTtlSeconds: number;
  allowedOrigins: string[];
  frontendBaseUrl: string;
}

export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly tokenService: TokenService,
    private readonly githubOAuth: GitHubOAuthClient | null,
    private readonly config: AuthControllerConfig,
  ) {}

  private refreshCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.isProduction,
      sameSite: 'lax',
      path: '/auth',
      maxAge: this.config.refreshTokenTtlSeconds * 1000,
    };
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: this.config.isProduction,
      sameSite: 'lax',
      path: '/auth',
    });
  }

  /**
   * CSRF defense-in-depth for cookie-authenticated state-changing endpoints (/refresh, /logout).
   * Combined with SameSite=Lax, rejects cross-origin browser requests from untrusted Origins.
   */
  private assertTrustedOrigin(req: Request): void {
    const origin = req.header('origin');
    if (origin && !this.config.allowedOrigins.includes(origin)) {
      throw new ForbiddenError('Untrusted request origin');
    }
  }

  jwks = async (_req: Request, res: Response): Promise<void> => {
    const jwks = await this.tokenService.getJwks();
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).json(jwks);
  };

  register = async (req: Request, res: Response): Promise<void> => {
    const input = registerSchema.parse(req.body);
    const session = await this.authService.register(input);
    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, this.refreshCookieOptions());
    res.status(201).json({ user: session.user, accessToken: session.accessToken });
  };

  login = async (req: Request, res: Response): Promise<void> => {
    const input = loginSchema.parse(req.body);
    const session = await this.authService.login(input);
    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, this.refreshCookieOptions());
    res.status(200).json({ user: session.user, accessToken: session.accessToken });
  };

  refresh = async (req: Request, res: Response): Promise<void> => {
    this.assertTrustedOrigin(req);
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new UnauthorizedError('Missing refresh token cookie', 'MISSING_REFRESH_TOKEN');
    }

    try {
      const session = await this.authService.refresh(rawToken);
      res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, this.refreshCookieOptions());
      res.status(200).json({ user: session.user, accessToken: session.accessToken });
    } catch (err) {
      this.clearRefreshCookie(res);
      throw err;
    }
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    this.assertTrustedOrigin(req);
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
    await this.authService.logout(typeof rawToken === 'string' ? rawToken : undefined);
    this.clearRefreshCookie(res);
    res.status(204).send();
  };

  me = async (req: Request, res: Response): Promise<void> => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing Bearer access token');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedError('Missing Bearer access token');
    }

    let claims;
    try {
      claims = await this.tokenService.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedError('Invalid or expired access token', 'INVALID_ACCESS_TOKEN');
    }

    const user = await this.authService.getCurrentUser(claims.sub);
    res.status(200).json({ user });
  };

  githubRedirect = async (_req: Request, res: Response): Promise<void> => {
    if (!this.githubOAuth) {
      throw new NotFoundError('GitHub OAuth is not configured');
    }
    const state = randomBytes(24).toString('base64url');
    res.cookie(OAUTH_STATE_COOKIE_NAME, state, {
      httpOnly: true,
      secure: this.config.isProduction,
      sameSite: 'lax',
      path: '/auth/oauth/github',
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(302, this.githubOAuth.buildAuthorizationUrl(state));
  };

  githubCallback = async (req: Request, res: Response): Promise<void> => {
    if (!this.githubOAuth) {
      throw new NotFoundError('GitHub OAuth is not configured');
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const expectedState =
      typeof req.cookies?.[OAUTH_STATE_COOKIE_NAME] === 'string'
        ? req.cookies[OAUTH_STATE_COOKIE_NAME]
        : '';

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: this.config.isProduction,
      sameSite: 'lax',
      path: '/auth/oauth/github',
    });

    if (!code || !state || !expectedState) {
      throw new ValidationError('Missing OAuth code or state');
    }
    const stateBuf = Buffer.from(state);
    const expectedBuf = Buffer.from(expectedState);
    if (stateBuf.length !== expectedBuf.length || !timingSafeEqual(stateBuf, expectedBuf)) {
      throw new UnauthorizedError('Invalid OAuth state parameter', 'INVALID_OAUTH_STATE');
    }

    const profile = await this.githubOAuth.exchangeCodeForProfile(code);
    const session = await this.authService.loginWithOAuth({
      provider: 'github',
      ...profile,
    });

    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, this.refreshCookieOptions());
    res.redirect(302, `${this.config.frontendBaseUrl}/auth/callback`);
  };
}
