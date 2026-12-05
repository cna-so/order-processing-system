# Load and failure scenarios

For each scenario in the brief: what happens, which mechanism makes it safe, and where it is
tested. Mechanisms are explained in [concurrency-and-correctness.md](concurrency-and-correctness.md);
tables and constraints in [data-model.md](data-model.md).

Test references point at `test/`. Integration tests need a throwaway PostgreSQL database
(`TEST_DATABASE_URL`); unit tests need nothing.

## Scenario matrix

| # | Scenario | What happens | Mechanism | Tests |
|---|---|---|---|---|
| 1 | **Many customers order the last units of one product** | Exactly as many items reserve stock as there are units; the rest fail with `INSUFFICIENT_STOCK` (item `FAILED`, order `PARTIALLY_FULFILLED` or `FAILED`). Stock never goes negative. | Conditional `UPDATE inventory ... WHERE on_hand - reserved >= qty`; `CHECK (reserved <= on_hand)`; reservation rolls back with the item transaction | `integration/inventory.integration.spec.ts`, `integration/fulfillment-flow.integration.spec.ts` ("never oversells when many customers order the last units"); seed product `POSTER-LIMITED` (3 units) is the demo |
| 2 | **Same create-order request submitted many times** | One order is created; every other attempt gets that order back (`200`, `Idempotency-Replayed: true`). Reusing the key with a different body is `422`. | `UNIQUE(customer_id, key)` + request hash; key row is in the same transaction as the order | `integration/idempotency-and-outbox.integration.spec.ts`, `unit/application/create-order.use-case.spec.ts`, `unit/shared/request-hash.spec.ts` |
| 3 | **Same RabbitMQ message delivered multiple times** | The effect happens once; duplicates are acknowledged and dropped. | Inbox `(consumer, message_id)` for payment, fulfillment start and compensation; `UNIQUE(order_item_id)` on every effect table; fenced item claim | `integration/payment-flow.integration.spec.ts`, `integration/fulfillment-flow.integration.spec.ts`, `integration/item-claim.integration.spec.ts` |
| 4 | **Worker crashes during fulfillment** | The transaction (effects + completion) never committed, so nothing is half-done. After the lease expires the item is reclaimed and processed again by any worker. | Lease + fencing token; lease reaper every 15 s; claim also accepts expired leases; stale owner's completion matches 0 rows and rolls back | `integration/item-claim.integration.spec.ts`, `integration/fulfillment-flow.integration.spec.ts` ("recovers an item whose worker crashed and fences the stale worker out"), `unit/infrastructure/claim-classification.spec.ts` |
| 5 | **Worker crashes after the work but before the ack** | The message is redelivered; the claim is refused (`ALREADY_COMPLETED`) or the idempotent effects replay with identical results; the message is acked. | Same as 3 and 4; deterministic tracking number; `ON CONFLICT` effect inserts | `unit/fulfillment/item-processors.spec.ts` |
| 6 | **PostgreSQL temporarily unavailable** | API requests fail with 5xx and nothing is created (no partial state). Consumers fail the transaction and the message goes to a delay queue, then retries (5 s, 30 s, 2 min) before the DLQ. Readiness reports `down` (503) so orchestrators stop routing traffic. Nothing is acknowledged before it is durably recorded. | Transactional boundaries; retry/DLQ topology; `/health/ready` | No automated test: verify manually with `docker compose stop postgres` (see below) |
| 7 | **Redis temporarily unavailable** | Order creation still works; rate limiting fails open; the product-price cache falls back to PostgreSQL; the per-item lock reports `UNAVAILABLE` and processing proceeds (fenced claim still guarantees a single owner). Readiness is `degraded`, not `down`. `redis_errors_total` increments. | Redis is advisory; `RedisService.safe(...)` returns a fallback on error | `unit/infrastructure/redis-adapters.spec.ts`, `unit/products/product-cache.spec.ts` |
| 8 | **RabbitMQ temporarily unavailable** | API still accepts orders (outbox rows accumulate, `outbox_pending` gauge rises). The relay skips polling while the broker is down so rows do not burn their attempts. When the broker returns, rows are published in order of availability and processing resumes. | Transactional outbox; relay `isAvailable()` check; exponential backoff (cap 60 s) | `unit/messaging/outbox-relay.spec.ts` |
| 9 | **One item fails after others succeeded** | The order becomes `PARTIALLY_FULFILLED`; successful items are retained (not rolled back automatically). An operator can retry the failed item (`POST /v1/orders/{id}/items/{itemId}/retry`) or cancel, which compensates the completed items and refunds. | Per-item status; aggregation; compensation saga | `unit/domain/order-aggregation.spec.ts`, `unit/orders/refresh-order-status.spec.ts`, `integration/fulfillment-flow.integration.spec.ts` ("keeps completed items when another item fails and reports PARTIALLY_FULFILLED") |
| 10 | **Retry while another worker is processing** | Retry takes the order lock, only resets items that are `FAILED` (conditional update), and is rejected with `409` if cancellation was requested. It cannot disturb a `PROCESSING` item. | Order row lock; `WHERE status = 'FAILED'` | `unit/domain/order-retry-policy.spec.ts` |
| 11 | **Cancel while another worker is processing** | `cancel_requested` is set under the order lock; new claims are refused immediately; the in-flight item finishes; once the order settles, compensation undoes completed items, refunds the payment and only then marks the order `CANCELLED`. | Claim predicate `cancel_requested = false`; `refreshOrderStatus` never writes `CANCELLED`; 3-step compensation | `integration/payment-flow.integration.spec.ts` ("requests compensation instead of fulfillment when cancellation arrived while the charge was in flight"), `unit/orders/refresh-order-status.spec.ts`, `unit/fulfillment/start-fulfillment.use-case.spec.ts` |
| 12 | **Payment times out** | Recorded as `UNKNOWN`; the charge is never repeated, only looked up by its provider reference until the true outcome (paid or declined) is known. | `PAYMENT_UNKNOWN` state; reconcile queue; `PaymentReconciliationSweeper` (leader-locked, every 5 min) for stragglers | `unit/payments/payment-processor.spec.ts`, `unit/payments/payment-sweeper.spec.ts`, `unit/payments/simulated-payment-gateway.spec.ts` |
| 13 | **Payment declined** | Payment `FAILED`, order `PAYMENT_FAILED` (final unless retried). Retry creates a new provider reference; cancel is immediate and nothing needs refunding. | State machine; `PAYMENT_FAILED → PAYMENT_PROCESSING \| CANCELLED` | `integration/payment-flow.integration.spec.ts` |
| 14 | **Out-of-order or late messages** | Handlers inspect current state and skip messages that no longer apply (for example `payment.succeeded` for an order that is not `PAID`). | State checks + conditional transitions | `unit/fulfillment/start-fulfillment.use-case.spec.ts` |
| 15 | **Poison message** | After `MAX_DELIVERY_ATTEMPTS` the message lands in `<queue>.dlq` for inspection instead of blocking the queue. Non-retryable errors go to the DLQ immediately. | Retry queues + DLX | No automated test; topology in `src/infrastructure/rabbitmq/topology.ts`, handling in `rabbitmq.service.ts` |
| 16 | **Burst traffic from one client** | `429` with `Retry-After`. Limits: 120 requests/min per IP and 30 order creations/min per customer. | Redis fixed-window counter (atomic Lua) | `unit/infrastructure/redis-adapters.spec.ts` |

## Partial failure policy

The brief asks whether completed actions are retained or compensated. The policy is explicit:

- **Item failures do not automatically roll back successful items.** Digital access, subscription
  extension and shipments that succeeded stay in place; the order is `PARTIALLY_FULFILLED` (some
  items completed) or `FAILED` (none did). The order never claims to be `COMPLETED` unless every item
  is.
- **Recovery is operator-driven and safe to repeat.** `retry` re-queues only failed items, using the
  same idempotent effects. If the cause was transient (stock replenished, dependency back), the
  order moves to `COMPLETED`.
- **Cancellation compensates.** After a payment, cancel means: let running items finish, then undo
  every completed item (release stock + cancel shipment, revoke access, revert the subscription
  extension), refund the payment, and finally mark the order `CANCELLED`. Each step is idempotent and
  recorded in the event history (`COMPENSATION_STARTED`, `ITEM_COMPENSATED`, `INVENTORY_RELEASED`,
  `PAYMENT_REFUNDED`).
- **Before payment, cancellation is immediate** (nothing was charged or done).
- **After `COMPLETED`, cancellation is rejected (`409`).** Post-completion refunds and returns are
  out of scope (see [assumptions-and-tradeoffs.md](assumptions-and-tradeoffs.md)).

## How to reproduce the main scenarios locally

Seed data includes products built for this (see README for the full IDs):

| Scenario | How |
|---|---|
| Last-units contention | Fire many parallel `POST /v1/orders` for `POSTER-LIMITED` (3 units). Expect 3 fulfilled, the rest failed on stock. |
| Sold out | Order `STICKERS-SOLDOUT` (0 units): the item fails, the order ends `FAILED`. |
| Payment failure | `paymentReference` containing `FAIL`. |
| Payment timeout | `paymentReference` containing `TIMEOUT` (charged but response lost), or `TIMEOUT-FAIL` (declined, response lost). |
| Duplicate create | Send the same request twice with the same `Idempotency-Key`. |
| Worker crash | `docker compose kill -s KILL worker` while items are processing; they are reclaimed after `LEASE_SECONDS` (60 s by default). |
| Postgres down | `docker compose stop postgres`; `POST /v1/orders` returns 5xx, `/health/ready` returns 503; restart it and consumers retry through the delay queues. |
| Redis down | `docker compose stop redis`; orders keep flowing, `/health/ready` reports `degraded`. |
| Broker down | `docker compose stop rabbitmq`; create orders; restart it and watch them drain. |
