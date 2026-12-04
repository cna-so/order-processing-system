# Order Processing System

A production-style order processing service built with NestJS, Prisma/PostgreSQL, RabbitMQ and Redis.

## What it does

- Create orders (idempotent) for physical, digital and subscription products
- Process payments asynchronously with exactly-once semantics, timeout reconciliation and compensation on cancellation
- Fulfil items with per-type processors, fenced item claiming and lease-based recovery
- Compensate completed work (stock release, access revoke, subscription revert) and refund payments when an order is cancelled after payment
- Expose cancel and retry APIs for operational recovery

## Architecture

- **API process**: NestJS HTTP server, order/product use cases, PostgreSQL via Prisma
- **Worker process**: RabbitMQ consumers for payment, fulfillment and compensation; lease reaper; reconciliation sweeper
- **Database**: PostgreSQL (orders, items, payments, inventory, shipments, entitlements, subscriptions, outbox, inbox, idempotency, events)
- **Messaging**: RabbitMQ (order.created, payment.succeeded, item.process_requested, order.compensation_requested)
- **Cache/lock**: Redis (rate limiting, optional distributed lock)

See `docs/architecture.md` for the full flow and `docs/api.openapi.yaml` for the HTTP API.

## Running

```bash
npm install
npm run build
npm test
# integration tests need TEST_DATABASE_URL (a throwaway PostgreSQL database)
```

## Environment

- `DATABASE_URL` — PostgreSQL connection string for the app
- `TEST_DATABASE_URL` — separate PostgreSQL database for integration tests (must differ from DATABASE_URL)
- `RABBITMQ_URL` — RabbitMQ connection string
- `REDIS_URL` — Redis connection string

## License

MIT
