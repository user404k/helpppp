import type { Context, MiddlewareHandler } from 'hono';
import { logError, logInfo, type WorkerEnv } from './utils';

export const TIMEOUT_MS = {
  gemini: 25_000,
  geminiTest: 10_000,
  youtube: 6_000,
  webSearch: 6_000,
  driveList: 12_000,
  driveDownload: 15_000,
  docxConverter: 25_000,
  turnstile: 10_000,
} as const;

export type CircuitUpstream = 'gemini' | 'youtube-html' | 'web-search';

interface CircuitRecord {
  consecutiveFailures: number;
  openUntil: number;
}

const FAILURE_THRESHOLD = 3;
const OPEN_DURATION_MS = 60_000;
const circuits = new Map<CircuitUpstream, CircuitRecord>();

/** Returns true while the circuit is open (failing fast to backup engines). */
export function isCircuitOpen(name: CircuitUpstream): boolean {
  const rec = circuits.get(name);
  if (!rec) return false;
  if (rec.openUntil > Date.now()) {
    return true;
  }
  // Half-open window elapsed: allow a single recovery probe
  if (rec.openUntil !== 0) {
    rec.openUntil = 0;
    rec.consecutiveFailures = Math.max(0, FAILURE_THRESHOLD - 1);
  }
  return false;
}

export function recordCircuitSuccess(name: CircuitUpstream): void {
  const rec = circuits.get(name);
  if (!rec) return;
  if (rec.consecutiveFailures > 0 || rec.openUntil > 0) {
    circuits.delete(name);
    logInfo('circuit_closed', { upstream: name });
  }
}

export function recordCircuitFailure(name: CircuitUpstream): void {
  const now = Date.now();
  const prev = circuits.get(name) ?? { consecutiveFailures: 0, openUntil: 0 };
  const nextFailures = prev.consecutiveFailures + 1;
  const openUntil = nextFailures >= FAILURE_THRESHOLD ? now + OPEN_DURATION_MS : 0;

  circuits.set(name, {
    consecutiveFailures: nextFailures,
    openUntil,
  });

  if (openUntil > 0 && prev.openUntil === 0) {
    logInfo('circuit_opened', {
      upstream: name,
      failures: nextFailures,
      openForSeconds: OPEN_DURATION_MS / 1000,
    });
  }
}

export function getCircuitSnapshot(): Record<
  CircuitUpstream,
  { consecutiveFailures: number; open: boolean; retryInSeconds: number }
> {
  const now = Date.now();
  const names: CircuitUpstream[] = ['gemini', 'youtube-html', 'web-search'];
  const out = {} as Record<
    CircuitUpstream,
    { consecutiveFailures: number; open: boolean; retryInSeconds: number }
  >;
  for (const name of names) {
    const rec = circuits.get(name);
    const remainingMs = rec ? Math.max(0, rec.openUntil - now) : 0;
    out[name] = {
      consecutiveFailures: rec?.consecutiveFailures ?? 0,
      open: remainingMs > 0,
      retryInSeconds: Math.ceil(remainingMs / 1000),
    };
  }
  return out;
}

export function resetCircuitsForTest(): void {
  circuits.clear();
}

// ---------------------------------------------------------------------------
// Cloudflare Edge Cache API helpers (safely guarded when `caches` is absent)
// ---------------------------------------------------------------------------

const MAX_TRACKED_CACHE_KEYS = 100;
const libraryCacheKeys = new Set<string>();

function getDefaultEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

export async function matchEdgeCache(cacheKeyUrl: string): Promise<Response | null> {
  const cache = getDefaultEdgeCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(new Request(cacheKeyUrl, { method: 'GET' }));
    return hit ?? null;
  } catch {
    return null;
  }
}

export async function putEdgeCache(
  cacheKeyUrl: string,
  response: Response,
  maxAgeSeconds: number,
  options?: { trackAsLibrary?: boolean },
): Promise<void> {
  const cache = getDefaultEdgeCache();
  if (!cache || !response.ok) return;
  try {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', `public, max-age=${maxAgeSeconds}`);
    const cacheable = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    await cache.put(new Request(cacheKeyUrl, { method: 'GET' }), cacheable);
    if (options?.trackAsLibrary) {
      if (libraryCacheKeys.size >= MAX_TRACKED_CACHE_KEYS) {
        const oldest = libraryCacheKeys.values().next().value;
        if (oldest) libraryCacheKeys.delete(oldest);
      }
      libraryCacheKeys.add(cacheKeyUrl);
    }
  } catch {
    // Ignore cache write errors gracefully
  }
}

export async function purgeTrackedLibraryCache(): Promise<void> {
  const cache = getDefaultEdgeCache();
  const keys = Array.from(libraryCacheKeys);
  libraryCacheKeys.clear();
  if (!cache || keys.length === 0) return;
  await Promise.allSettled(
    keys.map((url) => cache.delete(new Request(url, { method: 'GET' }))),
  );
}

// ---------------------------------------------------------------------------
// Lightweight in-isolate sliding-window per-IP rate limiter
// ---------------------------------------------------------------------------

const rateBuckets = new Map<string, number[]>();
const MAX_RATE_KEYS = 2_000;

function pruneRateBuckets(now: number, maxWindowMs: number): void {
  if (rateBuckets.size < MAX_RATE_KEYS) return;
  for (const [key, timestamps] of rateBuckets.entries()) {
    const active = timestamps.filter((t) => now - t < maxWindowMs);
    if (active.length === 0) {
      rateBuckets.delete(key);
    } else {
      rateBuckets.set(key, active);
    }
  }
}

export function getClientIp(c: Context): string {
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const fwd = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (fwd) return fwd;
  return 'unknown';
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
  const now = Date.now();
  pruneRateBuckets(now, windowMs);

  const existing = rateBuckets.get(key) ?? [];
  const active = existing.filter((t) => now - t < windowMs);

  if (active.length >= maxRequests) {
    const oldestInWindow = active[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldestInWindow)) / 1000));
    rateBuckets.set(key, active);
    return { allowed: false, retryAfterSeconds, remaining: 0 };
  }

  active.push(now);
  rateBuckets.set(key, active);
  return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, maxRequests - active.length) };
}

export function resetRateLimitsForTest(): void {
  rateBuckets.clear();
}

export function rateLimitMiddleware(
  bucket: string,
  maxRequests: number,
  windowMs = 60_000,
): MiddlewareHandler {
  return async (c, next) => {
    const ip = getClientIp(c);
    const result = checkRateLimit(`${bucket}:${ip}`, maxRequests, windowMs);
    if (!result.allowed) {
      logInfo('rate_limit_blocked', { bucket, ip, retryAfterSeconds: result.retryAfterSeconds });
      return c.json(
        {
          error: 'Too many requests. Please wait a moment and try again.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        429,
        {
          'Retry-After': String(result.retryAfterSeconds),
          'X-RateLimit-Limit': String(maxRequests),
          'X-RateLimit-Remaining': '0',
        },
      );
    }
    await next();
  };
}

// ---------------------------------------------------------------------------
// Cloudflare Turnstile server-side Siteverify middleware (fail closed)
// ---------------------------------------------------------------------------

export function getExpectedTurnstileHostnames(env: WorkerEnv, reqUrl: string): Set<string> {
  const configured = (env.TURNSTILE_HOSTNAMES ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const set = new Set(configured);

  // Only allow localhost / 127.0.0.1 when the Worker itself is actually running on loopback
  try {
    const reqHost = new URL(reqUrl).hostname.toLowerCase();
    if (reqHost === 'localhost' || reqHost === '127.0.0.1') {
      set.add('localhost');
      set.add('127.0.0.1');
    }
  } catch {
    // ignore invalid URL
  }
  return set;
}

async function readTurnstileToken(c: Context): Promise<string> {
  const headerToken = c.req.header('x-turnstile-token')?.trim();
  if (headerToken) return headerToken;

  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  try {
    if (contentType.includes('application/json')) {
      const cloned = c.req.raw.clone();
      const body = (await cloned.json()) as Record<string, unknown>;
      if (typeof body['cf-turnstile-response'] === 'string') {
        return body['cf-turnstile-response'].trim();
      }
    } else if (
      contentType.includes('multipart/form-data') ||
      contentType.includes('application/x-www-form-urlencoded')
    ) {
      const cloned = c.req.raw.clone();
      const fd = await cloned.formData();
      const field = fd.get('cf-turnstile-response');
      if (typeof field === 'string') return field.trim();
    }
  } catch {
    // Malformed body — treat as missing token
  }
  return '';
}

export function turnstileMiddleware(
  expectedAction: string,
): MiddlewareHandler<{ Bindings: WorkerEnv }> {
  return async (c, next) => {
    const secret = (c.env.TURNSTILE_SECRET ?? '').trim();
    const expectedHostnames = getExpectedTurnstileHostnames(c.env, c.req.url);

    // Fail closed if Turnstile is not properly configured
    if (!secret || expectedHostnames.size === 0) {
      logError('turnstile_misconfigured', new Error('TURNSTILE_SECRET or TURNSTILE_HOSTNAMES missing'), {
        action: expectedAction,
      });
      return c.json({ error: 'Security verification is temporarily unavailable.' }, 503);
    }

    const token = await readTurnstileToken(c);
    if (!token || token.length > 2048) {
      return c.json(
        { error: 'Please complete the quick security check and try again.', code: 'TURNSTILE_REQUIRED' },
        403,
      );
    }

    const clientIp = getClientIp(c);
    const form = new URLSearchParams({
      secret,
      response: token,
    });
    if (clientIp && clientIp !== 'unknown') {
      form.set('remoteip', clientIp);
    }

    let result: { success?: boolean; action?: string; hostname?: string; 'error-codes'?: string[] };
    try {
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(TIMEOUT_MS.turnstile),
        body: form,
      });
      if (!r.ok) throw new Error(`siteverify HTTP ${r.status}`);
      result = (await r.json()) as typeof result;
    } catch (err) {
      logError('turnstile_siteverify_failed', err, { action: expectedAction });
      return c.json({ error: 'Security verification failed. Please retry.', code: 'TURNSTILE_FAILED' }, 403);
    }

    const returnedHost = (result.hostname ?? '').trim().toLowerCase();
    if (
      !result.success ||
      result.action !== expectedAction ||
      !expectedHostnames.has(returnedHost)
    ) {
      logInfo('turnstile_rejected', {
        action: expectedAction,
        gotAction: result.action,
        gotHost: returnedHost,
        errorCodes: result['error-codes'],
      });
      return c.json(
        { error: 'Security check could not be verified. Please try again.', code: 'TURNSTILE_REJECTED' },
        403,
      );
    }

    await next();
  };
}
