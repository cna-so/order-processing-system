import { hashRequest, stableStringify } from '../../../src/shared/application/request-hash';

describe('request hashing', () => {
  it('ignores key order and undefined fields', () => {
    expect(hashRequest({ a: 1, b: { c: 2, d: 3 } })).toBe(
      hashRequest({ b: { d: 3, c: 2 }, a: 1, e: undefined }),
    );
  });

  it('distinguishes different values and array order', () => {
    expect(hashRequest({ a: 1 })).not.toBe(hashRequest({ a: 2 }));
    expect(hashRequest([1, 2])).not.toBe(hashRequest([2, 1]));
  });

  it('produces a 64 character hex digest', () => {
    expect(hashRequest({})).toMatch(/^[0-9a-f]{64}$/);
    expect(stableStringify({ b: 1, a: [null, 'x'] })).toBe('{"a":[null,"x"],"b":1}');
  });
});
