import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Brute-force / mail-bomb brakes for the public auth routes (audit 2026-12-21: login, forgot-password and reset-password had
 * none). In memory on purpose: one backend container. Fixed windows.
 *
 * The per-ACCOUNT keys are the real limit. The per-IP keys are best effort: the colo origin's port is reachable directly
 * (port-forward, not only through Cloudflare), so CF-Connecting-IP can be typed by the caller.
 */
export class AuthLimiter {
  private hits = new Map<string, { n: number; reset: number }>();

  /** Throws 429 when `key` already has `limit` hits in its window. Does not count this call. */
  check(key: string, limit: number, message = 'Too many attempts. Wait 15 minutes and try again.') {
    const h = this.hits.get(key);
    if (h && h.reset > Date.now() && h.n >= limit) throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }

  bump(key: string, windowMs = 15 * 60_000) {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.reset <= now) this.hits.set(key, { n: 1, reset: now + windowMs });
    else h.n++;
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
  }

  clear(key: string) {
    this.hits.delete(key);
  }
}

/** Caddy is the socket peer on the VM; its X-Forwarded-For is its own view. Cloudflare's header wins when present. */
export function clientIp(req: { headers?: Record<string, string | string[] | undefined>; ip?: string; socket?: { remoteAddress?: string } }): string {
  const cf = req.headers?.['cf-connecting-ip'];
  const v = (Array.isArray(cf) ? cf[0] : cf)?.trim();
  return (v && v.length <= 45 ? v : '') || req.ip || req.socket?.remoteAddress || 'unknown';
}

export const LIMITS = {
  loginFailsPerAccount: 10,
  loginFailsPerIp: 50,
  forgotPerEmail: 3,
  forgotPerIp: 10,
  resetFailsPerIp: 20,
};
