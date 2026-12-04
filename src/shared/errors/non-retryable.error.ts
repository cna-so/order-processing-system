/**
 * Thrown by message handlers when retrying can never succeed
 * (e.g. an impossible state). The consumer dead-letters immediately.
 */
export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}
