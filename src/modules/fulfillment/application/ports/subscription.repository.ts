export interface SubscriptionGrantResult {
  subscriptionId: string;
  periodStart: Date;
  periodEnd: Date;
  /** False when this order item had already extended the subscription. */
  created: boolean;
}

export interface SubscriptionRepository {
  /**
   * Activates or extends the (customer, product) subscription. The grant ledger
   * (UNIQUE order_item_id) guarantees one extension per order item, even on replay.
   */
  applyExtension(input: {
    orderItemId: string;
    customerId: string;
    productId: string;
    days: number;
    now: Date;
  }): Promise<SubscriptionGrantResult>;
  /** Marks the grant reverted and pulls the period end back by the granted days. */
  revertExtension(orderItemId: string, now: Date): Promise<boolean>;
}
