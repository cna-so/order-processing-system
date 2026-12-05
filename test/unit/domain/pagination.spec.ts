import {
  clampLimit,
  decodeCursor,
  encodeCursor,
  InvalidCursorError,
} from '../../../src/shared/application/pagination';

describe('cursor pagination helpers', () => {
  it('round-trips a cursor', () => {
    const position = {
      createdAt: new Date('2026-12-04T10:00:00.000Z'),
      id: '00000000-0000-4000-8000-000000000001',
    };
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it('rejects malformed cursors', () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow(InvalidCursorError);
    const badId = Buffer.from(JSON.stringify({ t: '2026-12-04T10:00:00.000Z', i: 'x' })).toString(
      'base64url',
    );
    expect(() => decodeCursor(badId)).toThrow(InvalidCursorError);
  });

  it('clamps page sizes', () => {
    expect(clampLimit(undefined)).toBe(20);
    expect(clampLimit(0)).toBe(20);
    expect(clampLimit(500)).toBe(100);
    expect(clampLimit(50)).toBe(50);
  });
});
