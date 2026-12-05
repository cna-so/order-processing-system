# Data model

Source of truth: `prisma/schema.prisma` plus two migrations:

- `20261204000000_init`: tables, enums, keys, plain indexes.
- `20261204000100_constraints`: `CHECK` constraints, partial indexes and the append-only trigger,
  i.e. everything Prisma's schema language cannot express.

Table and column names are `snake_case`; all timestamps are `timestamptz`; identifiers are UUIDs
(`gen_random_uuid()`), except `order_events.id`, a `bigserial` that gives a cheap total order.

## Entity relationships

```mermaid
erDiagram
  products ||--o| inventory : "stock (PHYSICAL only)"
  products ||--o{ order_items : "snapshotted into"
  orders ||--|{ order_items : "contains"
  orders ||--o| payments : "paid by"
  orders ||--o| idempotency_keys : "created by"
  orders ||--o{ order_events : "history"
  order_items ||--o| inventory_reservations : "PHYSICAL"
  order_items ||--o| shipments : "PHYSICAL"
  order_items ||--o| digital_entitlements : "DIGITAL"
  order_items ||--o| subscription_grants : "SUBSCRIPTION"
  subscriptions ||--o{ subscription_grants : "extended by"
  products ||--o{ subscriptions : "plan"

  orders {
    uuid id PK
    text customer_id
    order_status status
    bigint total_minor
    char3 currency
    bool cancel_requested
    int version
  }
  order_items {
    uuid id PK
    uuid order_id FK
    uuid product_id FK
    order_item_status status
    bigint unit_price_minor
    bigint line_total_minor
    bigint fencing_token
    text locked_by
    timestamptz lease_expires_at
    timestamptz next_attempt_at
  }
  payments {
    uuid id PK
    uuid order_id UK
    payment_status status
    text provider_reference UK
  }
  inventory {
    uuid product_id PK
    int on_hand
    int reserved
  }
```

Support tables, not shown above: `outbox_events` (producer side of messaging), `processed_messages`
(consumer-side inbox), `simulated_provider_charges` (the fake payment provider's own state).

## Ownership boundaries

| Module | Owns | Notes |
|---|---|---|
| products | `products` | Catalog and price source of truth |
| inventory | `inventory`, `inventory_reservations` | Only this module mutates stock |
| orders | `orders`, `order_items`, `idempotency_keys` | Order and item lifecycle; locks order then items |
| payments | `payments`, `simulated_provider_charges` | The simulator table stands in for a *remote* system and is only in this database for local convenience |
| fulfillment | `shipments`, `digital_entitlements`, `subscriptions`, `subscription_grants` | One processor per product type |
| events | `order_events` | Append-only audit log |
| messaging | `outbox_events`, `processed_messages` | Reliability plumbing shared by all modules |

Modules interact through ports (`application/ports/*`) and share one transaction through the unit of
work, so cross-module changes (for example item completion + stock + shipment + aggregate status)
remain atomic. All foreign keys are `ON DELETE RESTRICT`: nothing in the order graph is ever
cascade-deleted.

## How order-level and item-level state is represented

Both are Postgres enums, and both have a validated state machine in code
(`order-status.ts`, `order-item-status.ts`). Writes are conditional on the expected source state, so
an illegal or stale transition updates zero rows.

**Order:** `PENDING → PAYMENT_PROCESSING → (PAID | PAYMENT_FAILED | PAYMENT_UNKNOWN)`,
`PAYMENT_UNKNOWN → (PAID | PAYMENT_FAILED)`, `PAID → FULFILLING`,
`FULFILLING → (COMPLETED | PARTIALLY_FULFILLED | FAILED | CANCELLED)`,
`PARTIALLY_FULFILLED | FAILED → FULFILLING` (retry), and `CANCELLED` / `COMPLETED` are terminal.
There is deliberately no edge from an in-flight payment state to `CANCELLED`: the charge must be
resolved first, then compensated.

**Item:** `PENDING → PROCESSING → (COMPLETED | FAILED | PENDING)`, `FAILED → PENDING` (retry),
`PENDING | FAILED → CANCELLED`, `COMPLETED → COMPENSATED`.

**Order status is derived from item statuses** (`order-aggregation.ts`), computed under the order
row lock. The `cancel_requested` boolean is separate from `status` so a cancellation that arrives
mid-flight is recorded without pretending the order is already cancelled.

## Money

Amounts are `BIGINT` minor units (cents) with an ISO-4217-style `CHAR(3)` currency; there is no
floating point anywhere. `Money` in the domain layer wraps `bigint` and rejects mixed currencies.
Serialised to JSON as strings so nothing is lost in a JavaScript `number`. The database enforces
`price_minor >= 0`, `total_minor >= 0` and `line_total_minor = unit_price_minor * quantity`.
Order items store a **snapshot** of name, type and unit price, so later catalog changes never rewrite
history.

## How the required concerns are modelled

| Concern | Modelling |
|---|---|
| **Idempotent create** | `idempotency_keys` with `UNIQUE(customer_id, key)`, `request_hash` (sha-256 hex), and `order_id` set in the same transaction as the order |
| **Event history** | `order_events(order_id, order_item_id?, type, data jsonb, correlation_id, actor, created_at)`; index `(order_id, id)`; trigger rejects `UPDATE`/`DELETE` |
| **Inventory** | `inventory(on_hand, reserved)` with CHECKs; `inventory_reservations` one row per item (`UNIQUE(order_item_id)`) with `RESERVED`/`RELEASED`, so releases are idempotent and auditable |
| **Payment** | `payments` one row per order (`UNIQUE(order_id)`), `UNIQUE(provider_reference)`, `attempts`, `refund_reference`; CHECKs tie `SUCCEEDED/REFUNDED` to timestamps |
| **Fulfillment** | One effect table per type, each `UNIQUE(order_item_id)`: `shipments`, `digital_entitlements`, `subscription_grants` (ledger) feeding `subscriptions` |
| **Work ownership** | `order_items.locked_by`, `lease_expires_at`, `fencing_token`, `attempts`, `next_attempt_at`, `last_error` |
| **Messaging** | `outbox_events` (`available_at`, `published_at`, `locked_until`, `attempts`) and `processed_messages` PK `(consumer, message_id)` |

## Constraints that carry correctness

| Constraint | Prevents |
|---|---|
| `inventory`: `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand` | Overselling, negative stock |
| `order_items.line_total_minor = unit_price_minor * quantity`, `quantity > 0` | Inconsistent totals |
| `order_items` lease coherence: `(status = 'PROCESSING') = (locked_by IS NOT NULL AND lease_expires_at IS NOT NULL)` | Half-claimed items, items stuck without an owner |
| `UNIQUE(order_id, product_id)` on `order_items` | Duplicate lines (the API merges duplicates before insert) |
| `UNIQUE(customer_id, key)` on `idempotency_keys` | Duplicate orders from a replayed request |
| `payments`: `UNIQUE(order_id)`, `UNIQUE(provider_reference)`, status/timestamp CHECKs | Duplicate charges, "succeeded" without a time |
| `UNIQUE(order_item_id)` on reservations, shipments, entitlements, grants | Double effects on duplicate delivery or crash replay |
| `UNIQUE(tracking_number)`, `UNIQUE(access_key)` | Duplicate shipments / access keys |
| `subscriptions UNIQUE(customer_id, product_id)` | Two subscription rows for one plan; extension is a ledger row plus an update |
| `products`: price `>= 0`, currency pattern, `subscription_days > 0` for subscriptions | Invalid catalog data |
| `processed_messages` PK `(consumer, message_id)` | Handler running twice for one message |
| `order_events` append-only trigger | Tampering with history |

## Indexes

| Index | Query it serves |
|---|---|
| `orders (customer_id, created_at DESC)` | List a customer's orders |
| `orders (status, created_at DESC)` | Operational filtering by status |
| `orders (created_at DESC, id DESC)` | Keyset pagination without a filter |
| `order_items (product_id)` | Joins from product; FK support |
| partial `order_items (lease_expires_at) WHERE status = 'PROCESSING'` | Lease reaper scan stays tiny |
| partial `order_items (next_attempt_at) WHERE status = 'PENDING'` | Due-retry lookups |
| partial `outbox_events (available_at, created_at) WHERE published_at IS NULL` | Relay polls only unpublished rows |
| partial `payments (updated_at) WHERE status = 'UNKNOWN'` | Reconciliation sweeper |
| `order_events (order_id, id)` | Order history in order |
| `processed_messages (processed_at)` | Inbox cleanup |
| `products (type, active)`, `inventory_reservations (product_id)`, `shipments (order_id)`, `digital_entitlements (customer_id, product_id)`, `subscription_grants (subscription_id)` | Lookups and FK joins |

Pagination is keyset-based (cursor), so deep pages do not degrade as `OFFSET` would.

## Why these decisions

- **Reserve stock at fulfillment time, not at order creation.** Stock is only held for orders that
  have actually been paid and are being processed, so abandoned or declined orders never lock
  inventory. The cost: a customer can pay and then find the item out of stock. That case is a
  first-class path (item `FAILED`, order `PARTIALLY_FULFILLED`/`FAILED`, retry or cancel with refund);
  see [assumptions-and-tradeoffs.md](assumptions-and-tradeoffs.md).
- **`on_hand` / `reserved` instead of a single counter.** Separates physical stock from commitments,
  so release on cancellation is exact and the invariant `reserved <= on_hand` is checkable.
- **A reservation row per item.** Gives idempotency (`UNIQUE(order_item_id)`) and an audit trail for
  compensation.
- **A separate `subscription_grants` ledger.** Extending a subscription is not naturally idempotent
  (`current_period_end + days`). The ledger's `UNIQUE(order_item_id)` makes the extension idempotent
  and lets compensation revert exactly that grant.
- **Lease + fencing token instead of a bare lock.** A lock can expire while its holder is paused; a
  monotonically increasing token lets the database reject the stale holder at commit time.
- **Event log is relational and append-only,** not derived. It is for explanation and debugging;
  current state lives in the entity tables (this is not event sourcing).
- **Simulated provider state in the same database.** Only for local convenience, and it is accessed
  through the `PaymentGateway` port, so a real provider replaces one adapter.
