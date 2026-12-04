import { NonRetryableError } from '../../../shared/errors/non-retryable.error';

/** Reads a required string field from an untrusted message payload; malformed messages go to the DLQ. */
export function requireString(payload: unknown, field: string): string {
  if (typeof payload === 'object' && payload !== null) {
    const value = (payload as Record<string, unknown>)[field];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  throw new NonRetryableError(`Message payload is missing "${field}"`);
}
