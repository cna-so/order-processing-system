import type { Page } from '../../../../shared/application/pagination';
import type { Money } from '../../../../shared/domain/money';
import type { PaymentSnapshot } from '../../../payments/domain/payment';
import type { OrderHeader, OrderItemSnapshot } from '../../domain/order';
import type { OrderStatus } from '../../domain/order-status';

export const ORDER_QUERY_REPOSITORY = Symbol('ORDER_QUERY_REPOSITORY');

export interface OrderListQuery {
  customerId?: string;
  status?: OrderStatus;
  createdFrom?: Date;
  createdTo?: Date;
  limit: number;
  cursor?: string;
}

export interface OrderSummary {
  id: string;
  customerId: string;
  status: OrderStatus;
  total: Money;
  itemCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShipmentView {
  id: string;
  orderItemId: string;
  status: string;
  carrier: string;
  trackingNumber: string;
  createdAt: Date;
}

export interface EntitlementView {
  id: string;
  orderItemId: string;
  status: string;
  grantedAt: Date;
}

export interface OrderView {
  order: OrderHeader;
  items: OrderItemSnapshot[];
  payment: PaymentSnapshot | null;
  shipments: ShipmentView[];
  entitlements: EntitlementView[];
}

/** Read side of the orders module: plain reads, no transaction needed. */
export interface OrderQueryRepository {
  findView(orderId: string): Promise<OrderView | null>;
  list(query: OrderListQuery): Promise<Page<OrderSummary>>;
}
