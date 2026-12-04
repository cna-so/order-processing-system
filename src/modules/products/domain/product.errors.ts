import { DomainError } from '../../../shared/errors/domain-error';

export class InvalidProductError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_PRODUCT', message, 'VALIDATION', details);
  }
}

export class ProductNotFoundError extends DomainError {
  constructor(productIds: readonly string[]) {
    super('PRODUCT_NOT_FOUND', `Unknown product(s): ${productIds.join(', ')}`, 'UNPROCESSABLE', {
      productIds,
    });
  }
}

export class ProductInactiveError extends DomainError {
  constructor(productId: string) {
    super('PRODUCT_INACTIVE', `Product ${productId} is not available for purchase`, 'UNPROCESSABLE', {
      productId,
    });
  }
}

export class DuplicateSkuError extends DomainError {
  constructor(sku: string) {
    super('SKU_ALREADY_EXISTS', `A product with SKU ${sku} already exists`, 'CONFLICT', { sku });
  }
}
