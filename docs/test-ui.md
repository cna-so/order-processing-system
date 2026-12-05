# Test console

A single static page, `public/index.html`, served by the API at `http://localhost:3000/ui/`. It has no build step and no dependencies, and it calls the API on the same origin, so there is no CORS setup.

| Tab | What it exercises |
| --- | --- |
| Products | `GET/POST /v1/products`, type filter, keyset pagination, live stock (`onHand`, `reserved`, `available`) |
| New order | `POST /v1/orders` with several items, payment scenarios (`FAIL`, `TIMEOUT`, `FAIL-TIMEOUT`), `Idempotency-Key`, send twice for a 201 then 200 replay, 422 on key reuse with a different body |
| Orders | `GET /v1/orders` filters (customer, status, date range), pagination, auto-refresh, open by id |
| Order page | Live status polling, items, payment, shipments, entitlements, event timeline, retry order, retry item, cancel |
| Concurrency lab | N parallel orders for one physical product, follows them to a final status, checks completed units never exceed the starting stock |
| Raw requests | Any request with custom headers and body, plus shortcuts for health, metrics and `/docs-json` |

The header shows `/health/ready` every 10 seconds and links to Swagger, metrics and the RabbitMQ management UI (port 15672 on the same host).

The page is served in every environment because it is plain static files. Remove the `useStaticAssets` line in `src/main.ts` to turn it off.
