import { UnauthorizedError } from '@ackwell/shared';

export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

export interface GitHubProfile {
  providerUserId: string;
  email: string;
  displayName: string;
}

interface GitHubTokenResponse {
  access_token?: string;
  error?: string;
}

interface GitHubUserResponse {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
}

interface GitHubEmailResponse {
  email: string;
  primary: boolean;
  verified: boolean;
}

/**
 * Minimal, dependency-free GitHub OAuth 2.0 client using native fetch.
 */
export class GitHubOAuthClient {
  constructor(private readonly config: GitHubOAuthConfig) {}

  buildAuthorizationUrl(state: string): string {
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', this.config.callbackUrl);
    url.searchParams.set('scope', 'read:user user:email');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCodeForProfile(code: string): Promise<GitHubProfile> {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code,
        redirect_uri: this.config.callbackUrl,
      }),
      signal: AbortSignal.timeout(5_000),
    });

    if (!tokenRes.ok) {
      throw new UnauthorizedError('Failed to exchange GitHub OAuth code', 'OAUTH_EXCHANGE_FAILED');
    }

    const tokenData = (await tokenRes.json()) as GitHubTokenResponse;
    if (!tokenData.access_token) {
      throw new UnauthorizedError('GitHub did not return an access token', 'OAUTH_EXCHANGE_FAILED');
    }

    const headers = {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Ackwell-Auth/1.0',
    };

    const userRes = await fetch('https://api.github.com/user', {
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    if (!userRes.ok) {
      throw new UnauthorizedError('Failed to fetch GitHub user profile', 'OAUTH_PROFILE_FAILED');
    }

    const user = (await userRes.json()) as GitHubUserResponse;
    let email = user.email;

    if (!email) {
      const emailsRes = await fetch('https://api.github.com/user/emails', {
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as GitHubEmailResponse[];
        const primaryVerified = emails.find((e) => e.primary && e.verified);
        const anyVerified = emails.find((e) => e.verified);
        email = primaryVerified?.email ?? anyVerified?.email ?? null;
      }
    }

    if (!email) {
      throw new UnauthorizedError(
        'GitHub account has no verified email address',
        'OAUTH_NO_VERIFIED_EMAIL',
      );
    }

    return {
      providerUserId: String(user.id),
      email,
      displayName: user.name?.trim() || user.login,
    };
  }
}
