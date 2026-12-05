export type ReserveResult = 'RESERVED' | 'ALREADY_RESERVED' | 'INSUFFICIENT_STOCK';

export interface InventoryRepository {
  /**
   * Idempotent per order item. Inserts the reservation (UNIQUE order_item_id), then runs
   * `UPDATE inventory SET reserved = reserved + q WHERE on_hand - reserved >= q`.
   * Zero rows updated rolls the reservation row back and reports INSUFFICIENT_STOCK.
   */
  reserve(input: {
    orderItemId: string;
    productId: string;
    quantity: number;
  }): Promise<ReserveResult>;
  /** RESERVED -> RELEASED and decrements `reserved`. Returns false if nothing was reserved. */
  releaseForItem(orderItemId: string): Promise<boolean>;
  /** Advisory only: available = on_hand - reserved. Never a substitute for `reserve`. */
  findAvailability(productIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
}
