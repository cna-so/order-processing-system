export interface ShipmentRepository {
  /** Idempotent per order item (UNIQUE order_item_id). */
  create(input: {
    orderItemId: string;
    orderId: string;
    trackingNumber: string;
  }): Promise<{ shipmentId: string; created: boolean }>;
  cancelForItem(orderItemId: string): Promise<boolean>;
}
