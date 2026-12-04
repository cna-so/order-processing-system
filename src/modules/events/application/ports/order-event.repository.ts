import type { NewOrderEvent, OrderEventRecord } from '../../domain/order-event';

export interface OrderEventRepository {
  append(event: NewOrderEvent): Promise<void>;
  /** Ordered by id ascending; `afterId` is an exclusive keyset cursor. */
  list(input: { orderId: string; afterId?: bigint; limit: number }): Promise<OrderEventRecord[]>;
}
