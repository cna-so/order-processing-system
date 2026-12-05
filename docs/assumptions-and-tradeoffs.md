# Assumptions, trade-offs and deliberately omitted features

The brief values clear reasoning over feature count. This page records what was assumed, what was
traded off, and what was left out on purpose.

## Assumptions

- **Single currency per order.** Every product carries a currency (default `USD`); an order's lines
  must share one, and mixing currencies is rejected.
- **Customers are opaque strings.** `customerId` is supplied by the caller; there is no
  authentication or customer table. In production this would come from a verified token.
- **Server-side pricing.** The request contains only product IDs and quantities. Prices come from the
  catalog and are snapshotted onto the order items.
- **Every item is required.** An order is `COMPLETED` only when all items are; there are no optional
  items.
- **Quantity limits.** 1–1000 per line, up to 50 lines per order. Subscription and digital products
  are ordered like any other line; a customer's repeat purchase of a subscription extends it.
- **RabbitMQ is at-least-once** and may duplicate, delay or reorder messages; PostgreSQL commits are
  durable.
- **The payment provider is idempotent per reference** and can look up a charge by reference. This is
  how real providers behave (idempotency keys, charge retrieval) and is what makes timeouts safe.
- **Simulated outcomes are deterministic.** A `paymentReference` containing `FAIL` is declined;
  containing `TIMEOUT` loses the response (the provider still charges unless `FAIL` is also
  present).
- **Clocks.** Leases and retries use the database clock (`now()`) so workers with skewed clocks cannot
  extend or steal each other's leases.

## Trade-offs

| Decision | Benefit | Cost / what we accept |
|---|---|---|
| **Reserve stock at fulfillment, after payment** | Abandoned and declined orders never hold inventory; no reservation expiry job needed | A customer can pay and then hit "out of stock". Handled explicitly: item `FAILED`, order `PARTIALLY_FULFILLED`/`FAILED`, then retry or cancel with refund. An alternative (reserve at order creation with a TTL) trades this for hold-expiry complexity and stock locked by unpaid orders |
| **Transactional outbox polled by workers** | Message is published if and only if the state committed; survives broker outages | Latency up to `OUTBOX_POLL_MS` (500 ms by default); duplicates are possible, so consumers are idempotent |
| **Outbox relay runs in the worker process only** | API stays a thin write path; no broker dependency to accept an order | If every worker is down, orders wait as `PENDING` (and `outbox_pending` rises) until a worker returns. Nothing is lost |
| **Lease + fencing token over distributed locks** | Correct even if a worker pauses beyond its lease; no reliance on Redis | A crashed worker's item waits for lease expiry (`LEASE_SECONDS`, default 60 s) before recovery |
| **Redis as advisory only** | Redis outages degrade performance, never correctness | Rate limiting fails open during a Redis outage; product prices may be up to 30 s stale (cache TTL), though the price actually charged is the one snapshotted at order creation |
| **Fixed-window rate limiting** | Simple, atomic (Lua), cheap | Allows a short burst at a window boundary (up to 2× the limit); a sliding window or token bucket would smooth that |
| **No automatic compensation of partial success** | Preserves work that succeeded; operator decides between retry and cancel | Orders can sit `PARTIALLY_FULFILLED` until someone acts; a production system might add an alert or an auto-retry policy |
| **Poll-based reaper and reconciliation sweeper** | Simple, robust to missed events | Recovery delay of seconds (reaper, 15 s) to minutes (payment sweeper, 5 min) |
| **Single PostgreSQL primary** | Strong consistency, simple reasoning | Write throughput bounded by one node; see scaling notes |
| **Simulated provider state stored in the same database** | Zero setup for reviewers | Not a real boundary; it is accessed through a port so a real gateway replaces one adapter |

## Scaling notes

- **API and workers scale horizontally** and independently (`docker compose up --scale worker=N`);
  the compose file runs 2 workers by default. Coordination happens in PostgreSQL, not in memory.
- **Hot rows.** A flash sale on one SKU serialises on that product's `inventory` row. This is the
  cost of strong no-oversell guarantees; sharding stock into buckets (N rows per SKU) is the usual
  next step if one row becomes the bottleneck.
- **Work queues stay small** thanks to partial indexes (`PROCESSING` leases, `PENDING` retries,
  unpublished outbox, `UNKNOWN` payments).
- **Consumer concurrency** is bounded by `CONSUMER_PREFETCH` per worker.
- **Table growth.** `order_events`, `processed_messages` and published `outbox_events` grow without
  bound; retention/partitioning is not implemented (see below).

## Observability

- **Logs:** structured JSON via pino (pretty in development). Log lines written inside a request or a
  message handler carry its `correlationId` field.
- **Correlation-based tracing:** an `x-correlation-id` header (generated if absent, returned in the
  response) is stored on the outbox row, carried in the message envelope, restored in the consumer
  and written to `order_events.correlation_id`. One ID therefore links the HTTP request, every
  message and every state change of that order. Full distributed tracing (OpenTelemetry spans and
  W3C `traceparent`) is **not** implemented; see "Omitted".
- **Metrics:** Prometheus text at `GET /metrics` on the API (port 3000) and the worker (port 3001):
  `orders_created_total`, `payment_outcomes_total`, `items_processed_total`,
  `messages_processed_total{queue,outcome}`, `outbox_published_total`, `outbox_pending`,
  `redis_errors_total`, `rabbitmq_reconnects_total`, plus default Node.js process metrics.
- **Health:** `GET /health/live` (process up) and `GET /health/ready` (PostgreSQL and RabbitMQ
  required → `503` when down; Redis down → `degraded`, still `200`). Both processes expose them.
- **Failure visibility:** failed and poisoned messages land in `<queue>.dlq` with `x-last-error` and
  `x-dead-reason` headers; failed items keep `last_error`; `GET /v1/orders/{id}/events` returns the
  full history.

## Deliberately omitted

- **Authentication and authorisation.** Out of scope for the exercise.
- **Real payment, subscription and shipping integrations.** Simulated behind ports.
- **Post-completion returns and refunds.** Cancelling a `COMPLETED` order is rejected.
- **Partial refunds / per-item refunds.** A cancellation refunds the full payment.
- **Distributed tracing (OpenTelemetry).** Correlation IDs cover linking requests, messages and
  history; adding OTel is mostly instrumentation (SDK + auto-instrumentations for HTTP, pg/Prisma
  and amqplib) and propagating `traceparent` through the message envelope next to `correlationId`.
- **Data retention.** No archival or partitioning of events, outbox or inbox rows.
- **Product update/delete APIs and stock adjustment APIs.** Products can be created and read;
  inventory is seeded or set at creation.
- **Multi-currency conversion, taxes, discounts, shipping costs.**
- **E2E tests over HTTP + real RabbitMQ.** Business logic is covered by unit tests and by
  integration tests against real PostgreSQL; the full compose stack can be exercised with the
  Postman collection in `docs/postman/`.
