import type { NewOrder, OrderHeader, OrderItemSnapshot } from '../../domain/order';
import type { OrderStatus } from '../../domain/order-status';

export interface OrderRepository {
  insert(order: NewOrder): Promise<{ order: OrderHeader; items: OrderItemSnapshot[] }>;
  findHeader(id: string): Promise<OrderHeader | null>;
  /** SELECT ... FOR UPDATE: serialises status aggregation and cancellation per order. */
  lockHeader(id: string): Promise<OrderHeader | null>;
  findItems(orderId: string): Promise<OrderItemSnapshot[]>;
  /**
   * Compare-and-set transition. `from` defaults to every state the state machine allows
   * to enter `to`. Returns false when the order was not in an allowed source state.
   */
  transition(input: {
    orderId: string;
    to: OrderStatus;
    from?: readonly OrderStatus[];
    failureReason?: string | null;
  }): Promise<boolean>;
  /** Sets cancel_requested on a non-terminal order. Returns false for terminal orders. */
  markCancelRequested(orderId: string): Promise<boolean>;
}
