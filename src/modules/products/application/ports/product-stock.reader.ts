export const PRODUCT_STOCK_READER = Symbol('PRODUCT_STOCK_READER');

export interface ProductStock {
  onHand: number;
  reserved: number;
  /** on_hand - reserved. */
  available: number;
}

/**
 * Read-only view of physical stock for the product API.
 *
 * Advisory only: a later reservation can still fail, and `InventoryRepository.reserve` remains the
 * only authority on whether stock can be taken. Implementations must read PostgreSQL directly and
 * never a cache, so the numbers are never staler than the last committed transaction.
 */
export interface ProductStockReader {
  findByProductIds(productIds: readonly string[]): Promise<ReadonlyMap<string, ProductStock>>;
}
