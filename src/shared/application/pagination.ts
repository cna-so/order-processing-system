import { DomainError } from '../errors/domain-error';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface CursorPosition {
  createdAt: Date;
  id: string;
}

export class InvalidCursorError extends DomainError {
  constructor() {
    super('INVALID_CURSOR', 'The pagination cursor is invalid', 'VALIDATION');
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isInteger(limit) || limit < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(limit, MAX_PAGE_SIZE);
}

/** Keyset cursor over (created_at DESC, id DESC): stable under concurrent inserts. */
export function encodeCursor(position: CursorPosition): string {
  const json = JSON.stringify({ t: position.createdAt.toISOString(), i: position.id });
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): CursorPosition {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) throw new InvalidCursorError();
    const { t, i } = parsed as Record<string, unknown>;
    if (typeof t !== 'string' || typeof i !== 'string' || !UUID_PATTERN.test(i)) {
      throw new InvalidCursorError();
    }
    const createdAt = new Date(t);
    if (Number.isNaN(createdAt.getTime())) throw new InvalidCursorError();
    return { createdAt, id: i };
  } catch {
    throw new InvalidCursorError();
  }
}
