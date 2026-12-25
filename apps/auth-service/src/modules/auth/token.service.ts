import { createHash, randomBytes } from 'node:crypto';
import {
  exportJWK,
  importPKCS8,
  importSPKI,
  jwtVerify,
  SignJWT,
  type CryptoKey,
  type JWK,
} from 'jose';

export interface TokenServiceConfig {
  privateKeyPem: string;
  publicKeyPem: string;
  keyId: string;
  issuer: string;
  audience: string;
  accessTokenTtlSeconds: number;
  algorithm?: 'EdDSA' | 'RS256';
}

export interface AccessTokenClaims {
  sub: string; // user.id (UUIDv7)
  email: string;
}

export interface GeneratedRefreshToken {
  rawToken: string; // sent ONLY to client in HttpOnly cookie
  tokenHash: string; // stored in Postgres refresh_tokens.token_hash
}

/**
 * Handles asymmetric JWT signing/verification (EdDSA by default),
 * public-only JWKS export, and CSPRNG opaque refresh tokens hashed with SHA-256.
 */
export class TokenService {
  private readonly algorithm: 'EdDSA' | 'RS256';
  private privateKeyPromise: Promise<CryptoKey> | null = null;
  private publicKeyPromise: Promise<CryptoKey> | null = null;

  constructor(private readonly config: TokenServiceConfig) {
    this.algorithm = config.algorithm ?? 'EdDSA';
  }

  private getPrivateKey(): Promise<CryptoKey> {
    if (this.privateKeyPromise === null) {
      this.privateKeyPromise = importPKCS8(this.config.privateKeyPem, this.algorithm);
    }
    return this.privateKeyPromise;
  }

  private getPublicKey(): Promise<CryptoKey> {
    if (this.publicKeyPromise === null) {
      this.publicKeyPromise = importSPKI(this.config.publicKeyPem, this.algorithm);
    }
    return this.publicKeyPromise;
  }

  async signAccessToken(claims: AccessTokenClaims): Promise<string> {
    const privateKey = await this.getPrivateKey();
    const nowSeconds = Math.floor(Date.now() / 1000);

    return new SignJWT({ email: claims.email })
      .setProtectedHeader({ alg: this.algorithm, kid: this.config.keyId })
      .setSubject(claims.sub)
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + this.config.accessTokenTtlSeconds)
      .sign(privateKey);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    const publicKey = await this.getPublicKey();

    const { payload } = await jwtVerify(token, publicKey, {
      algorithms: [this.algorithm],
      issuer: this.config.issuer,
      audience: this.config.audience,
    });

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new Error('Access token missing valid sub claim');
    }
    if (typeof payload.email !== 'string' || payload.email.length === 0) {
      throw new Error('Access token missing valid email claim');
    }

    return {
      sub: payload.sub,
      email: payload.email,
    };
  }

  async getJwks(): Promise<{ keys: JWK[] }> {
    const publicKey = await this.getPublicKey();
    const jwk = await exportJWK(publicKey);

    return {
      keys: [
        {
          ...jwk,
          kid: this.config.keyId,
          use: 'sig',
          alg: this.algorithm,
        },
      ],
    };
  }

  hashRefreshToken(rawToken: string): string {
    return createHash('sha256').update(rawToken, 'utf8').digest('hex');
  }

  generateRefreshToken(): GeneratedRefreshToken {
    const rawToken = randomBytes(32).toString('base64url');
    return {
      rawToken,
      tokenHash: this.hashRefreshToken(rawToken),
    };
  }
}
