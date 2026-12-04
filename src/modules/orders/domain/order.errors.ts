import { DomainError } from '../../../shared/errors/domain-error';

export class InvalidOrderError extends DomainError {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, 'VALIDATION', details);
  }
}

export class MixedCurrencyOrderError extends DomainError {
  constructor(expected: string, actual: string, productId: string) {
    super(
      'MIXED_CURRENCY',
      `All items in an order must share one currency (expected ${expected}, got ${actual})`,
      'UNPROCESSABLE',
      { expected, actual, productId },
    );
  }
}

export class OrderNotFoundError extends DomainError {
  constructor(orderId: string) {
    super('ORDER_NOT_FOUND', `Order ${orderId} was not found`, 'NOT_FOUND', { orderId });
  }
}

export class OrderItemNotFoundError extends DomainError {
  constructor(orderId: string, itemId: string) {
    super('ORDER_ITEM_NOT_FOUND', `Item ${itemId} not found on order ${orderId}`, 'NOT_FOUND', {
      orderId,
      itemId,
    });
  }
}

export class IdempotencyKeyReuseError extends DomainError {
  constructor(key: string) {
    super(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used with a different request body',
      'UNPROCESSABLE',
      { key },
    );
  }
}

export class OrderNotRetryableError extends DomainError {
  constructor(orderId: string, status: string, reason: string) {
    super('ORDER_NOT_RETRYABLE', `Order ${orderId} cannot be retried: ${reason}`, 'INVALID_STATE', {
      orderId,
      status,
    });
  }
}

export class ItemNotRetryableError extends DomainError {
  constructor(itemId: string, status: string, reason: string) {
    super('ITEM_NOT_RETRYABLE', `Item ${itemId} cannot be retried: ${reason}`, 'INVALID_STATE', {
      itemId,
      status,
    });
  }
}

export class CancellationNotAllowedError extends DomainError {
  constructor(orderId: string, status: string) {
    super(
      'CANCELLATION_NOT_ALLOWED',
      `Order ${orderId} in status ${status} cannot be cancelled`,
      'INVALID_STATE',
      { orderId, status },
    );
  }
}

/** The worker no longer owns the item (lease expired or fencing token superseded). */
export class LostLeaseError extends DomainError {
  constructor(itemId: string) {
    super('LEASE_LOST', `Lease for item ${itemId} was lost`, 'CONFLICT', { itemId });
  }
}
