export const DISTRIBUTED_LOCK = Symbol('DISTRIBUTED_LOCK');

export interface LockHandle {
  readonly key: string;
  /** Unique ownership token; release only succeeds while it still matches. */
  readonly token: string;
  release(): Promise<boolean>;
}

export type LockAttempt =
  | { status: 'ACQUIRED'; handle: LockHandle }
  | { status: 'BUSY' }
  /** Redis is down: callers must proceed; PostgreSQL is the correctness authority. */
  | { status: 'UNAVAILABLE' };

export interface DistributedLock {
  tryAcquire(key: string, ttlMs: number): Promise<LockAttempt>;
}
