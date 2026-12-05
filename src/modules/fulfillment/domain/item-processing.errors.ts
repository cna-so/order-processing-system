/** A business failure that retrying cannot fix (for example, no stock). */
export class PermanentItemError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InsufficientStockError extends PermanentItemError {
  constructor(productId: string, quantity: number) {
    super(
      'INSUFFICIENT_STOCK',
      `Not enough stock for product ${productId} (requested ${quantity})`,
    );
  }
}

export class InvalidItemConfigurationError extends PermanentItemError {
  constructor(message: string) {
    super('INVALID_ITEM_CONFIGURATION', message);
  }
}

/** The lease or fencing token no longer matches: another worker owns the item now. */
export class LeaseLostError extends Error {
  constructor(itemId: string) {
    super(`Lease on item ${itemId} was lost`);
    this.name = 'LeaseLostError';
  }
}

/** Retryable: the item is locked, not yet due, or its order is not ready. */
export class ItemNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ItemNotReadyError';
  }
}
