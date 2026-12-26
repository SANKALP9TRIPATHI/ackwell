import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300; // 5 minutes replay window

function computeHexSignature(secret: string, timestampSeconds: number, rawBody: string): string {
  const signedPayload = `${timestampSeconds}.${rawBody}`;
  return createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
}

/**
 * Produces the `X-Ackwell-Signature` header value: `t=<unix_seconds>,v1=<hmac_sha256_hex>`.
 */
export function signWebhookPayload(
  secret: string,
  timestampSeconds: number,
  rawBody: string,
): string {
  const sigHex = computeHexSignature(secret, timestampSeconds, rawBody);
  return `t=${timestampSeconds},v1=${sigHex}`;
}

/**
 * Verifies an incoming `X-Ackwell-Signature` header in constant time with replay protection.
 */
export function verifyWebhookSignature(params: {
  secret: string;
  rawBody: string;
  signatureHeader: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): boolean {
  const tolerance = params.toleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);

  let timestampStr: string | undefined;
  let receivedHex: string | undefined;

  for (const part of params.signatureHeader.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') timestampStr = val;
    if (key === 'v1') receivedHex = val;
  }

  if (
    !timestampStr ||
    !receivedHex ||
    !/^\d+$/.test(timestampStr) ||
    !/^[a-fA-F0-9]{64}$/.test(receivedHex)
  ) {
    return false;
  }

  const timestamp = Number(timestampStr);
  if (Math.abs(now - timestamp) > tolerance) {
    return false;
  }

  const expectedHex = computeHexSignature(params.secret, timestamp, params.rawBody);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(receivedHex, 'hex');

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, receivedBuf);
}
