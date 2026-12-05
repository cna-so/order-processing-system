# Architecture

## High-level flow

1. `POST /v1/orders` creates an order (status PENDING) and enqueues `order.created`.
2. The payment worker consumes `order.created`, charges via the simulated gateway, and on success enqueues `payment.succeeded`.
3. The fulfillment starter consumes `payment.succeeded`, marks the order FULFILLING and enqueues one `item.process_requested` per item.
4. Item workers claim items with a fencing token and lease, run the per-type processor (digital entitlement, subscription extension, physical reservation+shipment), and complete.
5. `refreshOrderStatus` aggregates item statuses into the order status (COMPLETED / PARTIALLY_FULFILLED / FAILED).

## Exactly-once guarantees

- **Payments**: idempotency by message id (inbox) plus a DB unique constraint on provider reference; retries use a new provider reference.
- **Fulfillment**: fenced item claiming (worker id + fencing token) with a lease; only the lease owner can complete.
- **Compensation**: 3-step (undo items, refund, finalize) with an inbox record on the final step; each step is idempotent.
- **Outbox**: transactional outbox ensures domain events and messages are written atomically with the state change.

## Cancellation and compensation

- PENDING / PAYMENT_FAILED: cancelled immediately (nothing charged).
- Other statuses: `cancel_requested` is set; running items finish, then compensation runs (undo completed items, refund payment, mark order CANCELLED).
- `refreshOrderStatus` never transitions an order to CANCELLED itself; it always routes settled cancelled orders to compensation so the refund happens.

## Lease recovery

- Items with expired leases are returned to PENDING by the lease reaper (15s interval) and re-announced.
- For cancelled orders, the reaper asks for compensation instead (claims are refused after a cancel request).
- The reaper never locks order rows, avoiding deadlock with a stale worker still trying to complete the same item.

## Lock ordering

Global lock order: `orders` row, then `order_items` row. The reaper only touches item rows (SKIP LOCKED), preserving this order.

## Further reading

- `concurrency-and-correctness.md`: locking strategy and the key SQL (idempotent create, stock reservation, item claim/complete, order status aggregation)
- `data-model.md`: entities, constraints, indexes and modelling decisions
- `failure-scenarios.md`: behaviour and tests for each failure/load scenario, and the partial-failure policy
- `assumptions-and-tradeoffs.md`: assumptions, trade-offs, observability and omitted features
- `diagrams.md`: sequence diagrams, state machines and the RabbitMQ topology

