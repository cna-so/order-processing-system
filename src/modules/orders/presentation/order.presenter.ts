import type { OrderEventRecord } from '../../events/domain/order-event';
import type { PaymentSnapshot } from '../../payments/domain/payment';
import { presentMoney } from '../../products/presentation/product.presenter';
import type { OrderHeader, OrderItemSnapshot } from '../domain/order';
import type { OrderSummary, OrderView } from '../application/ports/order-query.repository';

export function presentOrder(order: OrderHeader) {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    total: presentMoney(order.total),
    paymentReference: order.paymentReference,
    cancelRequested: order.cancelRequested,
    failureReason: order.failureReason,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    completedAt: order.completedAt,
  };
}

/** The fencing token is an internal concurrency detail and is never exposed. */
export function presentItem(item: OrderItemSnapshot) {
  return {
    id: item.id,
    productId: item.productId,
    productName: item.productName,
    productType: item.productType,
    quantity: item.quantity,
    unitPrice: presentMoney(item.unitPrice),
    lineTotal: presentMoney(item.lineTotal),
    status: item.status,
    attempts: item.attempts,
    lastError: item.lastError,
    nextAttemptAt: item.nextAttemptAt,
    completedAt: item.completedAt,
  };
}

export function presentPayment(payment: PaymentSnapshot) {
  return {
    id: payment.id,
    status: payment.status,
    amount: presentMoney(payment.amount),
    attempts: payment.attempts,
    providerReference: payment.providerReference,
    providerTransactionId: payment.providerTransactionId,
    failureReason: payment.failureReason,
    succeededAt: payment.succeededAt,
    refundedAt: payment.refundedAt,
  };
}

export function presentOrderView(view: OrderView) {
  return {
    ...presentOrder(view.order),
    items: view.items.map(presentItem),
    payment: view.payment ? presentPayment(view.payment) : null,
    shipments: view.shipments,
    entitlements: view.entitlements,
  };
}

export function presentSummary(summary: OrderSummary) {
  return {
    id: summary.id,
    customerId: summary.customerId,
    status: summary.status,
    total: presentMoney(summary.total),
    itemCount: summary.itemCount,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}

export function presentEvent(event: OrderEventRecord) {
  return {
    id: event.id.toString(),
    orderItemId: event.orderItemId,
    type: event.type,
    data: event.data,
    correlationId: event.correlationId,
    actor: event.actor,
    createdAt: event.createdAt,
  };
}
