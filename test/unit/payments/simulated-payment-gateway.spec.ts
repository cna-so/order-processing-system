import {
  planOutcome,
  toChargeOutcome,
  toLookupOutcome,
} from '../../../src/modules/payments/infrastructure/simulated-payment-gateway';

describe('simulated payment rules', () => {
  it('plans outcomes from the payment reference, case-insensitively', () => {
    expect(planOutcome(null)).toBe('SUCCEEDED');
    expect(planOutcome('order-123')).toBe('SUCCEEDED');
    expect(planOutcome('please-FAIL-this')).toBe('DECLINED');
    expect(planOutcome('slow-timeout')).toBe('TIMEOUT_SUCCEEDED');
    expect(planOutcome('Timeout-Fail')).toBe('TIMEOUT_DECLINED');
  });

  it('shows the client UNKNOWN when the response is lost', () => {
    expect(toChargeOutcome('SUCCEEDED', 'r1')).toEqual({
      kind: 'SUCCEEDED',
      transactionId: 'txn_r1',
    });
    expect(toChargeOutcome('DECLINED', 'r1').kind).toBe('DECLINED');
    expect(toChargeOutcome('TIMEOUT_SUCCEEDED', 'r1')).toEqual({ kind: 'UNKNOWN' });
    expect(toChargeOutcome('TIMEOUT_DECLINED', 'r1')).toEqual({ kind: 'UNKNOWN' });
  });

  it('reveals a lost-response charge from the second lookup on', () => {
    expect(toLookupOutcome('TIMEOUT_SUCCEEDED', 0, 'r1')).toEqual({ kind: 'PENDING' });
    expect(toLookupOutcome('TIMEOUT_SUCCEEDED', 1, 'r1')).toEqual({
      kind: 'SUCCEEDED',
      transactionId: 'txn_r1',
    });
    expect(toLookupOutcome('TIMEOUT_DECLINED', 1, 'r1').kind).toBe('DECLINED');
    expect(toLookupOutcome('SUCCEEDED', 0, 'r1').kind).toBe('SUCCEEDED');
  });
});
