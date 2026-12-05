# Concurrency and correctness

PostgreSQL is the single source of truth. RabbitMQ and Redis are accelerators: the system stays
correct if a message is duplicated, delayed or reordered, if a worker dies mid-task, and if Redis
disappears. This document explains how, and shows the important SQL for the four operations the
design brief calls out. Every snippet below is taken from the code (file paths given), not
rewritten for the document.

## Principles

1. **State changes are conditional updates.** Every transition is `UPDATE ... WHERE <expected state>`
   and the affected-row count decides whether we won. No read-then-write without a lock.
2. **Invariants live in the database.** `CHECK`, `UNIQUE` and partial indexes (see
   [data-model.md](data-model.md)) are the last line of defence; application code is expected never
   to trip them.
3. **Side effects and their records commit together.** State change, event row and outbox row are
   written in one transaction, so a message exists if and only if the state change committed.
4. **Consumers are idempotent.** Either an inbox row `(consumer, message_id)` or a natural unique key
   (`order_item_id`, `provider_reference`) makes a replay a no-op.
5. **Redis is advisory.** It never decides ownership. If it is down, rate limiting fails open and the
   item lock reports `UNAVAILABLE`; the PostgreSQL fencing token still prevents double processing.

## Locking strategy

| Level | Mechanism | Purpose |
|---|---|---|
| Order | `SELECT ... FOR UPDATE` on the `orders` row (`lockHeader`) | Serialises status transitions, cancel, retry, aggregation |
| Item | Lease + fencing token on `order_items` (conditional `UPDATE`) | Exactly one worker owns an item at a time; stale owners cannot commit |
| Stock | Row lock taken implicitly by the conditional `UPDATE inventory` | Concurrent buyers queue on the row and re-check the predicate |
| Outbox | `FOR UPDATE SKIP LOCKED` + `locked_until` lease | Multiple relays never publish the same batch concurrently |
| Lease reaper | `FOR UPDATE SKIP LOCKED` on item rows only | Never blocks, never takes an order lock |
| Redis | `SET NX PX` per item, rate-limit counters, sweeper leader lock | Reduces contention only |

**Global lock order: `orders` row first, then `order_items` row.** Every code path that needs both
(item completion, failure recording, cancel, retry, compensation, aggregation) locks the order first.
The reaper deliberately touches only item rows with `SKIP LOCKED`, so it cannot deadlock with a stale
worker that is still trying to complete the same item.

---

## 1. Creating an order idempotently

Code: `src/modules/orders/application/create-order.use-case.ts`,
`src/modules/orders/infrastructure/prisma-idempotency.repository.ts`

Prices are read from the catalog on the server (the request carries only product IDs and
quantities). The normalised order is hashed (`customerId`, `paymentReference`, items merged and
sorted) so an equivalent body maps to the same hash.

```sql
BEGIN;

-- A concurrent duplicate blocks on this INSERT until the first transaction commits or rolls back.
INSERT INTO idempotency_keys (customer_id, key, request_hash)
VALUES ($customer, $key, $hash)
ON CONFLICT (customer_id, key) DO NOTHING
RETURNING id;
```

- **A row was returned** → this request is the first. Insert `orders` + `order_items` (prices
  snapshotted), `UPDATE idempotency_keys SET order_id = ...`, append the `ORDER_CREATED` event, insert
  the `order.created` outbox row, `COMMIT`. Response: `201`.
- **No row returned** → the key already exists. `SELECT request_hash, order_id` and compare:
  - same hash → return the original order, `200` with `Idempotency-Replayed: true`;
  - different hash → `422` (`IDEMPOTENCY_KEY_REUSED`): the key was reused for a different request.

Why it is safe:

- `UNIQUE (customer_id, key)` is the arbiter. Two simultaneous requests cannot both insert; the loser
  waits on the unique index, then sees the winner's committed row.
- If the winner rolls back, the loser's `INSERT` succeeds and it becomes the first request. No
  orphaned key is left behind because the key row is inside the same transaction as the order.
- The key is scoped per customer, so one customer cannot replay or block another's key.

---

## 2. Reserving physical inventory concurrently

Code: `src/modules/inventory/infrastructure/prisma-inventory.repository.ts`

Stock is modelled as `on_hand` and `reserved`; available = `on_hand - reserved`.

```sql
-- Step 1: register the reservation. UNIQUE(order_item_id) makes a replay a no-op.
INSERT INTO inventory_reservations (order_item_id, product_id, quantity)
VALUES ($item, $product, $qty)
ON CONFLICT (order_item_id) DO UPDATE
  SET status = 'RESERVED', released_at = NULL, quantity = EXCLUDED.quantity
  WHERE inventory_reservations.status = 'RELEASED';
-- 0 rows affected  => ALREADY_RESERVED (replay): do nothing more.

-- Step 2: atomic stock guard.
UPDATE inventory
SET reserved = reserved + $qty, updated_at = now()
WHERE product_id = $product
  AND on_hand - reserved >= $qty;
-- 0 rows affected  => INSUFFICIENT_STOCK: delete the reservation row, fail the item.
```

Why it cannot oversell:

- The `UPDATE` takes a row lock on the `inventory` row. Under `READ COMMITTED`, a concurrent buyer
  waits, then **re-evaluates the `WHERE` predicate against the freshly committed row**. With 3 units
  left and 10 buyers, exactly 3 updates match.
- `CHECK (reserved <= on_hand)`, `CHECK (on_hand >= 0)` and `CHECK (reserved >= 0)` make an
  oversell or negative stock impossible even if a future code change forgets the predicate.
- The whole thing runs inside the item-completion transaction. If the item later loses its lease or
  anything else fails, the reservation rolls back with it.
- Replays (duplicate message, retry after crash) hit `UNIQUE(order_item_id)` and do not reserve twice.

Release (cancellation/compensation) is symmetrical and idempotent:

```sql
WITH released AS (
  UPDATE inventory_reservations
  SET status = 'RELEASED', released_at = now()
  WHERE order_item_id = $item AND status = 'RESERVED'
  RETURNING product_id, quantity
)
UPDATE inventory AS i
SET reserved = i.reserved - r.quantity, updated_at = now()
FROM released AS r
WHERE i.product_id = r.product_id;
```

A second release finds no `RESERVED` row and changes nothing, so stock is never released twice.

---

## 3. Claiming and completing an item safely

Code: `src/modules/orders/infrastructure/prisma-order-item.repository.ts`,
`src/modules/fulfillment/application/item-fulfillment.service.ts`

An item is owned through a **lease** (`locked_by`, `lease_expires_at`) and a **fencing token**
(`fencing_token`, incremented on every claim). A `CHECK` constraint keeps the representation
coherent: an item is `PROCESSING` exactly when it has a lock owner and a lease.

**Claim** (own short transaction, so the lease is visible to every other worker immediately):

```sql
UPDATE order_items AS i
SET status = 'PROCESSING',
    locked_by = $worker,
    lease_expires_at = now() + make_interval(secs => $leaseSeconds),
    attempts = i.attempts + 1,
    fencing_token = i.fencing_token + 1,
    next_attempt_at = NULL,
    updated_at = now()
FROM orders AS o
WHERE i.id = $item
  AND o.id = i.order_id
  AND o.status = 'FULFILLING'
  AND o.cancel_requested = false
  AND (
        (i.status = 'PENDING' AND (i.next_attempt_at IS NULL OR i.next_attempt_at <= now()))
     OR (i.status = 'PROCESSING' AND i.lease_expires_at < now())      -- take over an expired lease
  )
RETURNING ...;
```

If zero rows come back, a diagnostic `SELECT` classifies why (`ALREADY_COMPLETED`, `CANCELLED`,
`LOCKED_BY_OTHER`, `RETRY_NOT_DUE`, `ORDER_NOT_READY`, ...). The diagnosis is advisory; the
`UPDATE` was authoritative. Already-done and cancelled items are acknowledged and dropped; items
owned by someone else or not yet due are redelivered later.

**Do the work and complete in ONE transaction**, with the fencing check:

```sql
BEGIN;
SELECT ... FROM orders WHERE id = $order FOR UPDATE;          -- order lock first

-- processor effects: INSERT entitlement / UPDATE subscription / reserve stock + INSERT shipment
-- (each guarded by UNIQUE(order_item_id))

UPDATE order_items
SET status = 'COMPLETED', locked_by = NULL, lease_expires_at = NULL,
    last_error = NULL, completed_at = now(), updated_at = now()
WHERE id = $item AND status = 'PROCESSING'
  AND locked_by = $worker AND fencing_token = $token;
-- 0 rows  => LeaseLostError: throw, the whole transaction (including the effects) rolls back.

-- then append ITEM_COMPLETED and run refreshOrderStatus (section 4)
COMMIT;
```

Why two workers cannot both finish an item:

- A worker that was paused past its lease and then resumes still holds an old `fencing_token`. Another
  worker has since claimed (token + 1). The stale worker's completion `UPDATE` matches zero rows, it
  throws `LeaseLostError`, and every effect it performed rolls back with the transaction.
- Effects are additionally idempotent by `UNIQUE(order_item_id)` on reservations, shipments,
  entitlements and subscription grants, and the tracking number is derived from the item id, so even
  a replay after a crash produces identical rows.
- Failures use the same fenced guard (`release` → back to `PENDING` with `next_attempt_at`, or
  `fail` → `FAILED`), so a stale worker cannot overwrite a newer owner's state.

**Crash recovery.** If a worker dies, its lease expires. The lease reaper (every 15 s) runs:

```sql
UPDATE order_items
SET status = 'PENDING', locked_by = NULL, lease_expires_at = NULL,
    last_error = 'lease expired', updated_at = now()
WHERE id IN (
  SELECT id FROM order_items
  WHERE status = 'PROCESSING' AND lease_expires_at < now()
  ORDER BY lease_expires_at
  LIMIT $n
  FOR UPDATE SKIP LOCKED
)
RETURNING id, order_id;
```

and re-announces the items. The partial index `order_items_lease_idx` keeps this scan tiny.
Because claim also accepts `PROCESSING` with an expired lease, recovery works even if the reaper
itself is down.

The Redis lock (`lock:item:<id>`, `SET NX PX`) in front of the claim only avoids pointless
contention; it is allowed to be missing or to expire.

---

## 4. Updating the final order status

Code: `src/modules/orders/application/refresh-order-status.ts`,
`src/modules/orders/domain/order-aggregation.ts`

The order status is **derived** from item statuses inside the same transaction that changes an item,
under the order row lock:

```sql
SELECT ... FROM orders WHERE id = $order FOR UPDATE;   -- serialise all aggregation for this order
-- read all item statuses, then in code:
--   any PENDING/PROCESSING                     -> FULFILLING
--   all CANCELLED/COMPENSATED                  -> CANCELLED (never set here; see below)
--   all COMPLETED                              -> COMPLETED
--   cancel_requested (and settled)             -> keep status; compensation will finish the job
--   some COMPLETED, some FAILED                -> PARTIALLY_FULFILLED
--   none COMPLETED, some FAILED                -> FAILED

UPDATE orders
SET status = $next, version = version + 1, updated_at = now(),
    failure_reason = CASE WHEN $setReason THEN $reason ELSE failure_reason END,
    completed_at = CASE WHEN $next = 'COMPLETED' THEN now() ELSE completed_at END
WHERE id = $order AND status = ANY($allowedFrom);
-- 0 rows => the state moved underneath us: raise, roll back, let the message be retried.
```

Why the result is correct:

- **Every item is required.** `COMPLETED` is reachable only when all items are `COMPLETED`.
- **Last writer cannot be wrong.** Two items finishing at the same moment both lock the order row;
  the second one reads the first one's committed item status and computes the right aggregate.
- **Transitions are validated** by a state machine (`order-status.ts`) and guarded by the `WHERE`
  clause, so an out-of-order or duplicate message cannot move an order backwards.
- **`refreshOrderStatus` never writes `CANCELLED`.** When cancellation was requested and all items
  have settled, it enqueues `order.compensation_requested` instead, so the refund and rollback
  always run before the order becomes `CANCELLED` (the compensation service finalises it).
- `orders.version` increments on every change, which is useful for debugging and optimistic checks.

---

## Retry or cancel while a worker is processing

- Cancel and retry both start with `SELECT ... FOR UPDATE` on the order, so they serialise with item
  completion and aggregation.
- Cancel on an in-flight order sets `cancel_requested = true`. From that moment the claim `UPDATE`
  refuses new claims (`o.cancel_requested = false`). An item that is already `PROCESSING` finishes;
  the order then settles and compensation runs (undo completed items, refund, finalise).
- Retry is rejected (`409`) when `cancel_requested` is true, and only `FAILED` items of a `FAILED`
  or `PARTIALLY_FULFILLED` order can be retried. The reset itself is a conditional update
  (`WHERE status = 'FAILED'`), so two concurrent retries cannot both succeed.

## Messaging reliability

- **Outbox.** State change + outbox row commit atomically. The relay claims rows with
  `FOR UPDATE SKIP LOCKED` and a `locked_until` lease, publishes with broker confirms, then marks
  them published. A crash between publish and mark causes a duplicate, never a loss.
- **Inbox.** Handlers that must not run twice record `(consumer, message_id)` in
  `processed_messages` in the same transaction as their effects; the primary key rejects a replay.
- **Retry and dead-lettering.** Failed deliveries go to delay queues (5 s, 30 s, 2 min) and then to a
  per-queue DLQ after `MAX_DELIVERY_ATTEMPTS`.
- **Out-of-order delivery.** Handlers check the current state before acting and ignore messages that
  no longer apply (for example a duplicate or late `payment.succeeded` is skipped unless the order is still `PAID`).

## Payments: exactly one recorded charge

Code: `src/modules/payments/application/payment-processor.ts`

1. **Claim** (short transaction): lock order, `PENDING → PAYMENT_PROCESSING`, create the payment row
   with `provider_reference = <orderId>:<attempt>`.
2. **Charge** (no transaction held open): call the provider with a timeout. The provider is
   idempotent per `provider_reference`.
3. **Record** (short transaction): inbox check, lock order and payment, compare-and-set both.

A timeout is recorded as `UNKNOWN`, never retried as a new charge; a reconciliation job looks the
charge up by its reference. `UNIQUE(order_id)` and `UNIQUE(provider_reference)` on `payments` make a
second charge for the same attempt impossible, and a retry after `PAYMENT_FAILED` uses a new
reference deliberately.
