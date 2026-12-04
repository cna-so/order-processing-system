export interface MessageEnvelope<T = unknown> {
  /** Stable across republication; consumers use it as the idempotency key. */
  messageId: string;
  type: string;
  aggregateId: string;
  correlationId: string;
  occurredAt: string;
  payload: T;
}

export function parseEnvelope(content: Buffer): MessageEnvelope {
  const parsed: unknown = JSON.parse(content.toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Envelope is not an object');
  }
  const record = parsed as Record<string, unknown>;
  for (const field of ['messageId', 'type', 'aggregateId', 'correlationId', 'occurredAt']) {
    if (typeof record[field] !== 'string' || record[field] === '') {
      throw new Error(`Envelope field "${field}" missing or invalid`);
    }
  }
  if (!('payload' in record)) {
    throw new Error('Envelope field "payload" missing');
  }
  return record as unknown as MessageEnvelope;
}
