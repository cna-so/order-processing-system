import {
  classifyClaimRejection,
  type ClaimDiagnosis,
} from '../../../src/modules/orders/infrastructure/prisma-order-item.repository';

const base: ClaimDiagnosis = {
  item_status: 'PENDING',
  order_status: 'FULFILLING',
  cancel_requested: false,
  retry_pending: false,
  lease_active: null,
};

describe('classifyClaimRejection', () => {
  it('maps terminal item states', () => {
    expect(classifyClaimRejection({ ...base, item_status: 'COMPLETED' })).toBe('ALREADY_COMPLETED');
    expect(classifyClaimRejection({ ...base, item_status: 'CANCELLED' })).toBe('CANCELLED');
    expect(classifyClaimRejection({ ...base, item_status: 'COMPENSATED' })).toBe('CANCELLED');
    expect(classifyClaimRejection({ ...base, item_status: 'FAILED' })).toBe('FAILED');
  });

  it('detects an actively leased item and a retry that is not due yet', () => {
    expect(classifyClaimRejection({ ...base, item_status: 'PROCESSING', lease_active: true })).toBe(
      'LOCKED_BY_OTHER',
    );
    expect(classifyClaimRejection({ ...base, retry_pending: true })).toBe('RETRY_NOT_DUE');
  });

  it('distinguishes cancellation from an order that is not ready yet', () => {
    expect(classifyClaimRejection({ ...base, cancel_requested: true })).toBe('CANCELLED');
    expect(classifyClaimRejection({ ...base, order_status: 'CANCELLED' })).toBe('CANCELLED');
    expect(classifyClaimRejection({ ...base, order_status: 'PAID' })).toBe('ORDER_NOT_READY');
  });

  it('reports NOT_FOUND when the item does not exist', () => {
    expect(classifyClaimRejection(undefined)).toBe('NOT_FOUND');
  });
});
