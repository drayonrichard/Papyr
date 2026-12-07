/**
 * Local-first network and origin guards for Papyr.
 *
 * Prevents:
 *   - unintended LAN exposure (defaults to 127.0.0.1 instead of 0.0.0.0);
 *   - DNS rebinding (Host header must match loopback or explicit ALLOWED_ORIGINS/APP_URL);
 *   - unauthorized cross-origin or headerless LAN session bootstrap.
 */
import type express from 'express';

export interface SecurityPolicyOptions {
  isContainerEnv?: boolean;
  allowedOriginsEnv?: string;
  appUrlEnv?: string;
}

export function isContainerEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.K_SERVICE || env.PAPYR_ALLOW_REMOTE === 'true');
}

export function resolveBindHost(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.HOST?.trim();
  if (explicit) return explicit;
  return isContainerEnvironment(env) ? '0.0.0.0' : '127.0.0.1';
}

export function isLoopbackAddress(remoteAddress: string | undefined | null): boolean {
  if (!remoteAddress) return false;
  const normalized = remoteAddress.trim().toLowerCase();
  if (normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1') {
    return true;
  }
  const ipv4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ipv4)) {
    const parts = ipv4.split('.').map(Number);
    return parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

export function parseAllowedExtraHosts(
  allowedOriginsEnv = process.env.ALLOWED_ORIGINS || '',
  appUrlEnv = process.env.APP_URL || ''
): Set<string> {
  const hosts = new Set<string>();
  const rawList = [allowedOriginsEnv, appUrlEnv]
    .join(',')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const entry of rawList) {
    try {
      const parsed = new URL(entry);
      if (parsed.host) hosts.add(parsed.host.toLowerCase());
    } catch {
      if (/^[a-z0-9.:\[\]-]+$/i.test(entry)) {
        hosts.add(entry.toLowerCase());
      }
    }
  }
  return hosts;
}

function extractHostnameFromHostHeader(rawHost: string): string {
  const host = rawHost.trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(1, end) : '';
  }
  const colonIdx = host.indexOf(':');
  return colonIdx >= 0 ? host.slice(0, colonIdx) : host;
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1';
}

export function isAllowedHostHeader(
  rawHost: string,
  allowedExtraHosts: Set<string>,
  isContainerEnv: boolean
): boolean {
  const cleanHost = rawHost.trim().toLowerCase();
  if (!cleanHost) return false;
  if (allowedExtraHosts.has(cleanHost)) return true;
  const hostname = extractHostnameFromHostHeader(cleanHost);
  if (isLoopbackHostname(hostname)) return true;
  // In Cloud Run / container deployments without explicit APP_URL, allow the reverse proxy host.
  if (isContainerEnv && allowedExtraHosts.size === 0) return true;
  return false;
}

export function checkSameOriginRequest(
  req: Pick<express.Request, 'headers' | 'socket'>,
  opts: SecurityPolicyOptions = {}
): { ok: boolean; reason?: string } {
  const isContainerEnv = opts.isContainerEnv ?? isContainerEnvironment();
  const allowedExtra = parseAllowedExtraHosts(opts.allowedOriginsEnv, opts.appUrlEnv);

  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { ok: false, reason: 'cross_site_fetch' };
  }

  const rawHost = String(req.headers.host || '').trim().toLowerCase();
  if (!isAllowedHostHeader(rawHost, allowedExtra, isContainerEnv)) {
    return { ok: false, reason: 'host_not_allowed' };
  }

  const expectedHosts = new Set<string>(allowedExtra);
  if (rawHost) expectedHosts.add(rawHost);
  if (isContainerEnv) {
    const rawForwarded = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (rawForwarded) expectedHosts.add(rawForwarded);
  }

  const origin = String(req.headers.origin || '').trim();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return expectedHosts.has(originHost) ? { ok: true } : { ok: false, reason: 'origin_mismatch' };
    } catch {
      return { ok: false, reason: 'invalid_origin' };
    }
  }

  const referer = String(req.headers.referer || '').trim();
  if (referer) {
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      return expectedHosts.has(refererHost) ? { ok: true } : { ok: false, reason: 'referer_mismatch' };
    } catch {
      return { ok: false, reason: 'invalid_referer' };
    }
  }

  // Neither Origin nor Referer is present: only allow when browser explicitly signals
  // same-origin (e.g. GET requests under strict Referrer-Policy).
  if (fetchSite === 'same-origin') {
    return { ok: true };
  }

  return { ok: false, reason: 'missing_origin_and_referer' };
}
