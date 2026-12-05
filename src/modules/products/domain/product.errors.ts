import { DomainError } from '../../../shared/errors/domain-error';

export class InvalidProductError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_PRODUCT', message, 'VALIDATION', details);
  }
}

/** Referenced from an order: the request is well-formed but points at unknown products. */
export class ProductNotFoundError extends DomainError {
  constructor(productIds: readonly string[]) {
    super('PRODUCT_NOT_FOUND', `Unknown product(s): ${productIds.join(', ')}`, 'UNPROCESSABLE', {
      productIds,
    });
  }
}

/** Direct lookup of a product resource: a plain 404. */
export class ProductResourceNotFoundError extends DomainError {
  constructor(productId: string) {
    super('PRODUCT_NOT_FOUND', `Product ${productId} was not found`, 'NOT_FOUND', { productId });
  }
}

export class ProductInactiveError extends DomainError {
  constructor(productId: string) {
    super(
      'PRODUCT_INACTIVE',
      `Product ${productId} is not available for purchase`,
      'UNPROCESSABLE',
      {
        productId,
      },
    );
  }
}

export class DuplicateSkuError extends DomainError {
  constructor(sku: string) {
    super('SKU_ALREADY_EXISTS', `A product with SKU ${sku} already exists`, 'CONFLICT', { sku });
  }
}
