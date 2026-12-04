export type IdempotencyBegin =
  | { kind: 'NEW'; keyId: string }
  | { kind: 'EXISTING'; requestHash: string; orderId: string | null };

export interface IdempotencyRepository {
  /**
   * INSERT ... ON CONFLICT DO NOTHING on UNIQUE(customer_id, key). A concurrent duplicate
   * blocks on the unique index until the first transaction commits or rolls back.
   */
  begin(input: { customerId: string; key: string; requestHash: string }): Promise<IdempotencyBegin>;
  attachOrder(keyId: string, orderId: string): Promise<void>;
}
