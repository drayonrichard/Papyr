import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import net from 'node:net';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit, type Response as UndiciResponse } from 'undici';

export const MAX_DOI_LENGTH = 300;
const STRICT_DOI_REGEX = /^10\.\d{4,9}\/[^\s]+$/;

export type SsrfFetchResponse = UndiciResponse;

export type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

export type LookupImpl = (
  hostname: string,
  options: dns.LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void
) => void;

export type AsyncLookupImpl = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

/**
 * Port lock toggle: can only be changed via server-side environment configuration
 * (never via API or UI). Even when enabled, private/loopback/metadata IPs stay blocked.
 */
export function isNonStandardPortAllowed(): boolean {
  return /^(1|true|yes|on)$/i.test(String(process.env.PAPYR_ALLOW_NONSTANDARD_PORTS || '').trim());
}

/**
 * Blocks private, loopback, link-local, CGNAT, benchmarking, documentation,
 * multicast, broadcast, and reserved IPv4 ranges (fail-closed on malformed input).
 */
export function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return Number.NaN;
    return Number(p);
  });
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = nums;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local / Cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 Multicast, 240.0.0.0/4 Reserved, 255.255.255.255 Broadcast
  return false;
}

function hextetsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Expands any valid IPv6 literal (including compressed :: and embedded IPv4 tail)
 * into 8 16-bit hextets. Returns null if malformed.
 */
function parseIPv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!ip) return null;

  // Handle embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const full = parseGroups(ip);
  if (!full || full.length !== 8) return null;
  return full;
}

/**
 * Blocks loopback, unspecified, ULA, link-local, deprecated site-local, multicast,
 * documentation, discard, IPv4-compatible, IPv4-mapped (decimal or hex), NAT64,
 * and 6to4 addresses pointing to blocked IPv4 ranges (fail-closed on malformed input).
 */
export function isBlockedIPv6(ip: string): boolean {
  const h = parseIPv6Hextets(ip);
  if (!h) return true;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;

  // ::/96 (unspecified ::, loopback ::1, and deprecated IPv4-compatible ::a.b.c.d)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6, both ::ffff:127.0.0.1 and ::ffff:7f00:1)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isBlockedIPv4(hextetsToIPv4(h6, h7));
  }

  // 64:ff9b::/96 (NAT64 Well-Known Prefix — embeds IPv4 in last 32 bits)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isBlockedIPv4(hextetsToIPv4(h6, h7));
  }

  // 64:ff9b:1::/48 (NAT64 Local-Use Prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
    return true;
  }

  // 100::/64 (Discard-Only Address Block)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }

  // 2001:db8::/32 (Documentation)
  if (h0 === 0x2001 && h1 === 0x0db8) {
    return true;
  }

  // 2002::/16 (6to4 — embeds IPv4 in bits 16..47)
  if (h0 === 0x2002) {
    return isBlockedIPv4(hextetsToIPv4(h1, h2));
  }

  // fc00::/7 (Unique Local Addresses)
  if ((h0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-Local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return true;
  }

  // fec0::/10 (Deprecated Site-Local)
  if ((h0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isBlockedIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  if (net.isIPv4(clean)) return isBlockedIPv4(clean);
  if (net.isIPv6(clean)) return isBlockedIPv6(clean);
  return true;
}

function makeBlockedAddressError(message = 'O destino resolve para um endereço interno não permitido.'): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = 'EADDRNOTAVAIL';
  return err;
}

/**
 * Creates a socket-level DNS lookup function that validates EVERY resolved IP at
 * connection time, preventing DNS rebinding / TOCTOU bypasses.
 */
export function createGuardedLookup(lookupImpl: LookupImpl = dns.lookup as unknown as LookupImpl) {
  return function guardedLookup(
    hostname: string,
    options: dns.LookupOptions,
    callback: LookupCallback
  ): void {
    const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (net.isIPv4(cleanHost) || net.isIPv6(cleanHost)) {
      if (isBlockedIp(cleanHost)) {
        callback(makeBlockedAddressError(), '');
        return;
      }
      const family = net.isIPv4(cleanHost) ? 4 : 6;
      if (options && options.all) {
        callback(null, [{ address: cleanHost, family }]);
      } else {
        callback(null, cleanHost, family);
      }
      return;
    }

    const lookupOptions: dns.LookupAllOptions = {
      ...options,
      all: true,
    };

    lookupImpl(hostname, lookupOptions, (err, addresses) => {
      if (err) {
        callback(err, '');
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((entry) => isBlockedIp(entry.address))) {
        callback(makeBlockedAddressError(), '');
        return;
      }
      if (options && options.all) {
        callback(null, list);
      } else {
        callback(null, list[0].address, list[0].family);
      }
    });
  };
}

export const ssrfSafeAgent = new Agent({
  connect: {
    lookup: createGuardedLookup(),
  },
});

/**
 * Validates URL syntax, scheme, credentials, port lock, forbidden hostnames,
 * and literal IPv4/IPv6 addresses without performing DNS resolution.
 */
export function validatePublicUrlSyntax(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL inválida.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas URLs http ou https são permitidas.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs com credenciais embutidas não são permitidas.');
  }

  if (parsed.port !== '' && !isNonStandardPortAllowed()) {
    throw new Error(
      `Porta :${parsed.port} bloqueada por segurança. Usuários avançados podem liberar com PAPYR_ALLOW_NONSTANDARD_PORTS=true no .env.`
    );
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Endereço de destino não permitido.');
  }

  if (net.isIPv4(host)) {
    if (isBlockedIPv4(host)) {
      throw new Error('Endereço IP privado ou reservado bloqueado.');
    }
    return parsed;
  }

  if (net.isIPv6(host)) {
    if (isBlockedIPv6(host)) {
      throw new Error('Endereço IPv6 privado ou reservado bloqueado.');
    }
    return parsed;
  }

  return parsed;
}

const defaultAsyncLookup: AsyncLookupImpl = (host) => dnsPromises.lookup(host, { all: true });

/**
 * Full pre-flight validation of a public HTTP/HTTPS URL, including DNS pre-check.
 * Must be paired with `ssrfSafeFetch` so the IP is also pinned at socket connect time.
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  lookupImpl: AsyncLookupImpl = defaultAsyncLookup
): Promise<URL> {
  const parsed = validatePublicUrlSyntax(rawUrl);
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (net.isIPv4(host) || net.isIPv6(host)) {
    return parsed;
  }

  const records = await lookupImpl(host);
  if (!records.length) {
    throw new Error('Não foi possível resolver o domínio.');
  }

  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error('O destino resolve para um endereço interno não permitido.');
    }
  }

  return parsed;
}

/**
 * Executes an HTTP GET/request using the SSRF-guarded undici Agent (pins validated IPs
 * at connect time and disables automatic redirects so each hop is re-validated).
 */
export function ssrfSafeFetch(url: URL, init: UndiciRequestInit = {}): Promise<SsrfFetchResponse> {
  return undiciFetch(url, {
    ...init,
    redirect: 'manual',
    dispatcher: ssrfSafeAgent,
  });
}

/**
 * Strictly validates and normalizes a DOI (10.NNNN/...). Returns '' if invalid.
 */
export function normalizeDoi(doi?: string): string {
  if (typeof doi !== 'string') return '';
  const cleaned = doi
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  if (!cleaned || cleaned.length > MAX_DOI_LENGTH) return '';
  if (!STRICT_DOI_REGEX.test(cleaned)) return '';
  if (/[\\@\x00-\x1f\x7f]/.test(cleaned)) return '';
  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return '';
  return cleaned;
}

/**
 * Builds a canonical https://doi.org/<doi> URL with a constant host and encoded path.
 */
export function buildDoiUrl(rawDoi: string): string | null {
  const doi = normalizeDoi(rawDoi);
  if (!doi) return null;
  const encodedPath = doi
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = new URL(encodedPath, 'https://doi.org/');
  if (url.hostname !== 'doi.org') return null;
  return url.toString();
}
