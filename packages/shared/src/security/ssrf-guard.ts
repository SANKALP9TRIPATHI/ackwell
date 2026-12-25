import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ValidationError } from '../errors/app-error.js';

export interface SsrfOptions {
  /** Must stay FALSE in production! Only enable in local dev/testing for localhost targets. */
  allowPrivateTargets?: boolean;
  /** Must stay FALSE in production! Enforces https:// when false. */
  allowHttp?: boolean;
}

export type DnsResolver = (hostname: string) => Promise<string[]>;

const defaultDnsResolver: DnsResolver = async (hostname: string) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => r.address);
};

function isBlockedIpv4(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return true; // fail closed on malformed IPv4
  }
  const [a, b] = octets as [number, number, number, number];

  if (a === 0) return true; // 0.0.0.0/8 (unspecified / "this host")
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918 private)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & AWS/GCP metadata!)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918 private)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 0) return true; // 192.0.0.0/16 (IETF/TEST-NET-1)
  if (a >= 224) return true; // multicast & reserved (224.0.0.0+)
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true; // unspecified & loopback

  // IPv4-mapped IPv6 bypass check (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (isIP(mapped) === 4) {
      return isBlockedIpv4(mapped);
    }
    // Hex-encoded IPv4-mapped form (e.g. ::ffff:7f00:1) -> fail closed
    return true;
  }

  // Unique Local Addresses (fc00::/7) and Link-Local (fe80::/10)
  const firstHextet = parseInt(lower.split(':')[0] || '0', 16);
  if (Number.isNaN(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast

  return false;
}

export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return true; // fail closed on non-IP strings
}

/**
 * Validates URL syntax, scheme, embedded credentials, and literal IP hostnames.
 */
export function validateWebhookUrl(rawUrl: string, options: SsrfOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ValidationError('Invalid webhook endpoint URL', [
      { field: 'url', reason: 'Must be a valid absolute URL' },
    ]);
  }

  const allowHttp = options.allowHttp ?? options.allowPrivateTargets ?? false;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new ValidationError('Invalid webhook endpoint URL', [
      { field: 'url', reason: allowHttp ? 'Must use http:// or https://' : 'Must use https://' },
    ]);
  }

  if (parsed.username || parsed.password) {
    throw new ValidationError('Invalid webhook endpoint URL', [
      { field: 'url', reason: 'URL must not contain embedded credentials' },
    ]);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!options.allowPrivateTargets) {
    if (hostname.toLowerCase() === 'localhost' || hostname.toLowerCase().endsWith('.localhost')) {
      throw new ValidationError('Webhook target is not allowed', [
        { field: 'url', reason: 'Localhost targets are blocked for security (SSRF protection)' },
      ]);
    }
    if (isIP(hostname) !== 0 && isBlockedIp(hostname)) {
      throw new ValidationError('Webhook target is not allowed', [
        { field: 'url', reason: 'Private, loopback, or link-local IP addresses are blocked' },
      ]);
    }
  }

  return parsed;
}

/**
 * Resolves DNS and asserts every resolved IP address is safe (defends against DNS rebinding).
 * Call BOTH at endpoint create/update AND immediately before every outbound delivery attempt!
 */
export async function resolveAndAssertSafeHost(
  hostname: string,
  options: SsrfOptions = {},
  resolver: DnsResolver = defaultDnsResolver,
): Promise<string[]> {
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  if (isIP(cleanHost) !== 0) {
    if (!options.allowPrivateTargets && isBlockedIp(cleanHost)) {
      throw new ValidationError('Webhook target IP is blocked (SSRF protection)');
    }
    return [cleanHost];
  }

  const addresses = await resolver(cleanHost);
  if (addresses.length === 0) {
    throw new ValidationError('Webhook hostname did not resolve to any IP address');
  }

  if (!options.allowPrivateTargets) {
    for (const addr of addresses) {
      if (isBlockedIp(addr)) {
        throw new ValidationError(
          `Webhook hostname resolved to a blocked IP address (SSRF protection)`,
        );
      }
    }
  }

  return addresses;
}
