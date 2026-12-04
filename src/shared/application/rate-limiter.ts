export const RATE_LIMITER = Symbol('RATE_LIMITER');

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  /** Fails open: if Redis is unavailable the request is allowed. */
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision>;
}
