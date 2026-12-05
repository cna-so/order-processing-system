# Order Processing System

A distributed, asynchronous order processing service built with **NestJS**, **PostgreSQL (Prisma)**,
**RabbitMQ** and **Redis**. It accepts orders containing digital, subscription and physical items,
simulates payment, fulfils each item with its own processor, and stays correct under concurrency,
duplicate messages, crashes and partial failures.

PostgreSQL is the source of truth. RabbitMQ and Redis speed things up but never decide correctness.

## Highlights

- **Idempotent order creation** (`Idempotency-Key`), server-side pricing, `201` returned before any fulfillment
- **Payments with exactly-once recording:** success, decline and timeout, with reconciliation of lost responses
- **Per-type item processors:** digital access, subscription activation/extension, physical stock reservation + shipment
- **No overselling:** a conditional `UPDATE` plus `CHECK` constraints; no negative stock
- **No double processing:** lease + fencing token on every item, lease reaper for crashed workers
- **Transactional outbox and inbox:** state, history and messages commit together; duplicate deliveries are harmless
- **Cancellation with compensation:** release stock, revoke access, revert subscription, refund payment
- **Retry APIs** for failed items, failed orders and failed payments
- **Full event history** per order, append-only
- **Operations:** health checks, Prometheus metrics, structured logs with correlation IDs, DLQs

## Quick start (Docker)

Requirements: Docker with Compose v2.

```bash
docker compose up --build
```

This starts PostgreSQL, Redis, RabbitMQ (with management UI), runs migrations and seeds demo products,
then starts the API and **2 worker replicas**.

| What | Where |
|---|---|
| API | http://localhost:3000 (all routes under `/v1`) |
| Swagger UI | http://localhost:3000/docs |
| Health | http://localhost:3000/health/live and `/health/ready` |
| Metrics | http://localhost:3000/metrics |
| RabbitMQ management | http://localhost:15672 (user `orders`, password `orders`) |

Try it:

```bash
# 1. See the seeded products
curl -s localhost:3000/v1/products | jq

# 2. Create an order (digital + subscription + physical)
curl -s -X POST localhost:3000/v1/orders \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: demo-$(date +%s)" \
  -d '{
    "customerId": "cust-1",
    "items": [
      {"productId": "00000000-0000-4000-8000-000000000001", "quantity": 1},
      {"productId": "00000000-0000-4000-8000-000000000003", "quantity": 1},
      {"productId": "00000000-0000-4000-8000-000000000005", "quantity": 1}
    ]
  }' | jq

# 3. Poll the order: PENDING -> PAYMENT_PROCESSING -> PAID -> FULFILLING -> COMPLETED
curl -s localhost:3000/v1/orders/<orderId> | jq '.status, .items[].status'

# 4. Read its history
curl -s localhost:3000/v1/orders/<orderId>/events | jq
```

Stop with `Ctrl+C`; `docker compose down -v` also removes the database volume.

### Seed products

| SKU | ID | Type | Price | Stock |
|---|---|---|---|---|
| `EBOOK-DS` | `00000000-0000-4000-8000-000000000001` | DIGITAL | $19.99 | n/a |
| `COURSE-NEST` | `00000000-0000-4000-8000-000000000002` | DIGITAL | $49.99 | n/a |
| `SUB-PRO-MONTHLY` | `00000000-0000-4000-8000-000000000003` | SUBSCRIPTION (30 d) | $9.99 | n/a |
| `SUB-PRO-ANNUAL` | `00000000-0000-4000-8000-000000000004` | SUBSCRIPTION (365 d) | $99.99 | n/a |
| `KEYBOARD-MECH` | `00000000-0000-4000-8000-000000000005` | PHYSICAL | $129.00 | 100 |
| `CABLE-USBC` | `00000000-0000-4000-8000-000000000006` | PHYSICAL | $8.99 | 500 |
| `POSTER-LIMITED` | `00000000-0000-4000-8000-000000000007` | PHYSICAL | $25.00 | **3** (last-units demo) |
| `STICKERS-SOLDOUT` | `00000000-0000-4000-8000-000000000008` | PHYSICAL | $5.00 | **0** (out-of-stock demo) |

### Simulating payment outcomes

Set `paymentReference` on the order:

| Reference contains | Result |
|---|---|
| nothing special | Charge succeeds |
| `FAIL` | Declined: order ends `PAYMENT_FAILED` |
| `TIMEOUT` | Charged, but the response is lost: `PAYMENT_UNKNOWN`, reconciled to `PAID` without a second charge |
| `TIMEOUT` and `FAIL` | Declined, response lost: reconciled to `PAYMENT_FAILED` |

## Local development (without Docker for the app)

Requirements: Node.js 22+, pnpm 9+, Docker (for the infrastructure).

```bash
cp .env.example .env
docker compose up -d postgres redis rabbitmq

pnpm install
pnpm prisma:generate
pnpm prisma:migrate:deploy
pnpm prisma:seed
pnpm build

pnpm start:api          # terminal 1: http://localhost:3000
pnpm start:worker       # terminal 2: health and metrics on :3001 (run more than one to see concurrency)
```

`start:api` and `start:worker` run the compiled output, so run `pnpm build` after code changes, or use
`pnpm start:dev` / `pnpm start:worker:dev` for watch mode. Configuration is read from `.env` or the
process environment.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | PostgreSQL connection string |
| `REDIS_URL` | required | Redis connection string |
| `RABBITMQ_URL` | required | RabbitMQ connection string |
| `NODE_ENV` | required | `development`, `test` or `production` |
| `PORT` | `3000` | API port |
| `WORKER_HTTP_PORT` | `3001` | Worker health/metrics port |
| `WORKER_ID` | `<hostname>-<pid>` | Identifies the lease owner |
| `LEASE_SECONDS` | `60` | Item lease duration (crash recovery delay) |
| `OUTBOX_POLL_MS` / `OUTBOX_BATCH_SIZE` | `500` / `50` | Outbox relay cadence |
| `CONSUMER_PREFETCH` | `10` | In-flight messages per consumer |
| `MAX_DELIVERY_ATTEMPTS` | `5` | Attempts before a message is dead-lettered |
| `RATE_LIMIT_PER_MINUTE` | `120` | Per-IP request limit (30/min per customer for order creation) |
| `PAYMENT_TIMEOUT_MS` | `3000` | Provider call timeout before a charge is treated as `UNKNOWN` |
| `LOG_LEVEL` | `info` | pino log level |

## API

Interactive: **Swagger UI** at `/docs`. Static: [`docs/api.openapi.yaml`](docs/api.openapi.yaml) (OpenAPI 3,
importable into Postman, Insomnia and similar tools).
Ready-made requests: [`docs/postman/order-processing.postman_collection.json`](docs/postman/order-processing.postman_collection.json)
(import into Postman or Insomnia; covers the happy path, idempotency, payment failures, last-units
contention, retry and cancel, and stores `orderId`/`itemId` between requests).

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/v1/orders` | Create an order (requires `Idempotency-Key` header) |
| `GET` | `/v1/orders` | List with filters (`customerId`, `status`, `createdFrom`, `createdTo`) and keyset pagination (`limit`, `cursor`) |
| `GET` | `/v1/orders/{id}` | Order with items, payment, shipments, entitlements and processing status |
| `GET` | `/v1/orders/{id}/events` | Event history, oldest first (`afterId`, `limit`) |
| `POST` | `/v1/orders/{id}/retry` | Retry a failed payment or the failed items of an order |
| `POST` | `/v1/orders/{id}/items/{itemId}/retry` | Retry one failed item |
| `POST` | `/v1/orders/{id}/cancel` | Cancel (immediate before payment, compensating afterwards) |
| `GET`/`POST` | `/v1/products`, `/v1/products/{id}` | Browse and create products |
| `GET` | `/health/live`, `/health/ready`, `/metrics` | Operations |

Status codes worth knowing: `201` created, `200` idempotent replay (`Idempotency-Replayed: true`),
`202` retry or cancellation accepted, `409` invalid state (not retryable, cannot cancel), `422`
idempotency key reused with a different body, `429` rate limited (`Retry-After`).

## Architecture documentation

| Document | Contents |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | High-level flow, guarantees, cancellation, recovery |
| [`docs/diagrams.md`](docs/diagrams.md) | Component, sequence, state-machine and RabbitMQ topology diagrams (Mermaid) |
| [`docs/concurrency-and-correctness.md`](docs/concurrency-and-correctness.md) | Locking strategy and the key SQL: idempotent create, inventory reservation, item claim/complete, final order status |
| [`docs/data-model.md`](docs/data-model.md) | ERD, state representation, constraints, indexes, modelling decisions |
| [`docs/failure-scenarios.md`](docs/failure-scenarios.md) | Every load/failure scenario: behaviour, mechanism, tests; partial-failure policy |
| [`docs/assumptions-and-tradeoffs.md`](docs/assumptions-and-tradeoffs.md) | Assumptions, trade-offs, observability, deliberately omitted features |

## Project layout

```
src/
  modules/           orders, payments, fulfillment, inventory, compensation, events, messaging, products
    <module>/domain          entities, state machines, rules (no framework imports)
    <module>/application     use cases and ports
    <module>/infrastructure  Prisma / RabbitMQ / Redis adapters
    <module>/presentation    controllers, DTOs, presenters
  infrastructure/    database (unit of work), rabbitmq (topology, publisher, consumers), redis, health, logging
  shared/            Money, state machine, clock, id generator, lock and rate-limit ports
  main.ts            API process
  worker.ts          worker process: consumers, outbox relay, lease reaper, payment reconciliation
prisma/              schema, migrations (incl. CHECK constraints and partial indexes), seed
test/                unit and integration tests
docs/                design documents, OpenAPI, Postman collection
```

## Testing

```bash
pnpm test                 # unit tests, no infrastructure needed
pnpm lint
pnpm build
```

Integration tests run against a **real PostgreSQL** and `TRUNCATE` tables, so they need a dedicated
database that is *not* your development one:

```bash
docker compose up -d postgres
docker compose exec postgres createdb -U orders orders_test

export TEST_DATABASE_URL='postgresql://orders:orders@localhost:5432/orders_test?schema=public'
DATABASE_URL="$TEST_DATABASE_URL" pnpm prisma:migrate:deploy

pnpm test:integration
```

The integration suite covers: 20 concurrent identical create requests, concurrent inventory reservation
with no overselling, a single winner among many workers claiming one item, fencing out a stale worker,
exactly-once payment under duplicate delivery, reconciliation of lost responses, and outbox/inbox
exactly-once behaviour.

## Try the failure scenarios

See the table in [`docs/failure-scenarios.md`](docs/failure-scenarios.md#how-to-reproduce-the-main-scenarios-locally).
A few one-liners (with the Docker stack running):

```bash
docker compose kill -s KILL worker      # crash workers mid-processing; items are reclaimed after LEASE_SECONDS
docker compose up -d worker             # bring them back
docker compose stop redis               # orders keep flowing; /health/ready reports "degraded"
docker compose stop rabbitmq            # orders are accepted and queued in the outbox, then drain on restart
```

## License

MIT
