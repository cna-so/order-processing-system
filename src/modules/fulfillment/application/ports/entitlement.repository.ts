export interface EntitlementRepository {
  /** Idempotent per order item (UNIQUE order_item_id). */
  grant(input: {
    orderItemId: string;
    customerId: string;
    productId: string;
    accessKey: string;
  }): Promise<{ entitlementId: string; created: boolean }>;
  revokeForItem(orderItemId: string): Promise<boolean>;
}
