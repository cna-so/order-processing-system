import { DomainError } from '../../../shared/errors/domain-error';

export class InsufficientStockError extends DomainError {
  constructor(productId: string, requested: number) {
    super(
      'INSUFFICIENT_STOCK',
      `Not enough stock for product ${productId} (requested ${requested})`,
      'CONFLICT',
      { productId, requested },
    );
  }
}
