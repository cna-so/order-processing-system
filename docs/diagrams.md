# Architecture and sequence diagrams

All diagrams are Mermaid and render on GitHub. They describe the flow documented in `docs/architecture.md`
and the order/item state machines in the source (`order-status.ts`, `order-item-status.ts`).
The exact RabbitMQ exchange and queue layout was not part of this review, so the diagrams show message names only.

## 1. Component view

```mermaid
flowchart LR
  Client([Client / Swagger / Postman]) -->|HTTP /v1| API

  subgraph Processes
    API[API process<br/>NestJS, port 3000]
    W[Worker process x N<br/>consumers, lease reaper,<br/>payment reconciliation]
  end

  API -->|state + outbox, one transaction| PG[(PostgreSQL)]
  API -->|rate limiting| Redis[(Redis)]
  PG -->|outbox poller| API
  API -->|publish| MQ{{RabbitMQ}}
  MQ -->|order.created<br/>payment.succeeded<br/>item.process_requested<br/>order.compensation_requested| W
  W -->|state changes, inbox, events| PG
  W --> Redis
  W -->|charge / lookup / refund| GW[[Payment gateway simulator]]
```

## 2. Hexagonal layering (per module)

```mermaid
flowchart TB
  subgraph presentation
    C[Controllers + DTOs + presenters]
  end
  subgraph application
    U[Use cases]
    P[[Ports: repositories, gateway, publisher]]
  end
  subgraph domain
    D[Entities, state machines, rules]
  end
  subgraph infrastructure
    A[Adapters: Prisma, RabbitMQ, Redis, simulator]
  end
  C --> U --> D
  U --> P
  A -. implements .-> P
```

## 3. Create order (idempotent)

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API
  participant R as Redis
  participant DB as PostgreSQL
  participant P as Outbox publisher
  participant MQ as RabbitMQ

  C->>API: POST /v1/orders (Idempotency-Key)
  API->>R: consume rate limit (IP, customer)
  alt limit exceeded
    API-->>C: 429 + Retry-After
  else allowed
    API->>DB: BEGIN
    API->>DB: look up idempotency key
    alt key already used with same request
      API-->>C: 200 + Idempotency-Replayed: true
    else new request
      API->>DB: read product prices and snapshot them
      API->>DB: insert order PENDING, items, ORDER_CREATED event
      API->>DB: insert outbox row (order.created)
      API->>DB: COMMIT
      API-->>C: 201 order PENDING
    end
  end
  loop every OUTBOX_POLL_MS
    P->>DB: read unpublished outbox rows
    P->>MQ: publish order.created
    P->>DB: mark published
  end
```

## 4. Payment

```mermaid
sequenceDiagram
  autonumber
  participant MQ as RabbitMQ
  participant PW as Payment worker
  participant DB as PostgreSQL
  participant GW as Gateway simulator

  MQ->>PW: order.created
  PW->>DB: inbox check (message id), skip if seen
  PW->>DB: order PENDING -> PAYMENT_PROCESSING, create payment
  PW->>GW: charge(providerReference, paymentReference)
  alt SUCCEEDED
    GW-->>PW: transaction id
    PW->>DB: payment SUCCEEDED, order -> PAID, outbox payment.succeeded
  else DECLINED (reference contains FAIL)
    GW-->>PW: declined
    PW->>DB: payment FAILED, order -> PAYMENT_FAILED
  else UNKNOWN (reference contains TIMEOUT)
    GW--xPW: response lost
    PW->>DB: order -> PAYMENT_UNKNOWN
  end
```

## 5. Payment reconciliation after a lost response

```mermaid
sequenceDiagram
  autonumber
  participant S as Reconciliation sweeper
  participant DB as PostgreSQL
  participant GW as Gateway simulator

  S->>DB: find orders in PAYMENT_UNKNOWN
  S->>GW: lookup(providerReference)
  alt first lookup of a lost response
    GW-->>S: PENDING
    Note over S: try again on a later sweep
  else later lookup
    GW-->>S: SUCCEEDED or DECLINED
    S->>DB: PAYMENT_RECONCILED event
    alt SUCCEEDED
      S->>DB: order -> PAID, outbox payment.succeeded
    else DECLINED
      S->>DB: order -> PAYMENT_FAILED
    end
  end
```

## 6. Fulfillment

```mermaid
sequenceDiagram
  autonumber
  participant MQ as RabbitMQ
  participant FS as Fulfillment starter
  participant IW as Item worker
  participant DB as PostgreSQL

  MQ->>FS: payment.succeeded
  FS->>DB: order PAID -> FULFILLING
  FS->>DB: outbox: one item.process_requested per item
  MQ->>IW: item.process_requested
  IW->>DB: claim item (worker id, fencing token, lease)
  alt claim refused (already owned, or cancel requested)
    IW-->>MQ: ack, nothing to do
  else claimed
    alt DIGITAL
      IW->>DB: grant entitlement
    else SUBSCRIPTION
      IW->>DB: activate or extend subscription
    else PHYSICAL
      IW->>DB: reserve stock (row lock), create shipment
    end
    IW->>DB: complete item (only the lease owner may)
    IW->>DB: refreshOrderStatus
    Note over DB: COMPLETED when all items complete,<br/>PARTIALLY_FULFILLED or FAILED otherwise
  end
```

## 7. Failure and retry

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operator
  participant API
  participant DB as PostgreSQL
  participant MQ as RabbitMQ

  Note over DB: an item failed (for example no stock),<br/>order is PARTIALLY_FULFILLED or FAILED
  Op->>API: POST /v1/orders/{id}/retry<br/>or /items/{itemId}/retry
  alt status not retryable
    API-->>Op: 409
  else retryable
    API->>DB: failed items -> PENDING, order -> FULFILLING
    API->>DB: outbox item.process_requested
    API-->>Op: 202 retriedItemIds
    DB-->>MQ: outbox publishes
    Note over MQ: item workers process again (see fulfillment)
  end
  Note over Op,API: PAYMENT_FAILED retry charges again<br/>under a new provider reference
```

## 8. Cancellation and compensation

```mermaid
sequenceDiagram
  autonumber
  actor C as Client
  participant API
  participant DB as PostgreSQL
  participant MQ as RabbitMQ
  participant CW as Compensation worker
  participant GW as Gateway simulator

  C->>API: POST /v1/orders/{id}/cancel
  alt PENDING or PAYMENT_FAILED
    API->>DB: order -> CANCELLED
    API-->>C: 200
  else COMPLETED or CANCELLED
    API-->>C: 409
  else in flight
    API->>DB: set cancel_requested, CANCEL_REQUESTED event
    API-->>C: 202
    Note over DB: running items finish, new claims are refused
    DB-->>MQ: order.compensation_requested once settled
    MQ->>CW: order.compensation_requested
    CW->>DB: step 1: undo completed items (release stock, revoke access, revert subscription)
    CW->>GW: step 2: refund payment
    CW->>DB: step 3: finalize, order -> CANCELLED (inbox record)
  end
```

## 9. Lease recovery after a worker crash

```mermaid
sequenceDiagram
  autonumber
  participant W1 as Worker A (crashes)
  participant R as Lease reaper (every 15 s)
  participant DB as PostgreSQL
  participant MQ as RabbitMQ
  participant W2 as Worker B

  W1->>DB: claim item, lease for LEASE_SECONDS
  W1--xW1: crash
  R->>DB: find items with expired lease (SKIP LOCKED)
  alt order has cancel requested
    R->>DB: ask for compensation instead
  else
    R->>DB: item PROCESSING -> PENDING, LEASE_EXPIRED event
    R->>MQ: re-announce item.process_requested
    MQ->>W2: item.process_requested
    W2->>DB: claim with a new fencing token
  end
  Note over W1,DB: a stale worker that wakes up later cannot complete the item (old fencing token)
```

## 10. Order state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PAYMENT_PROCESSING
  PENDING --> CANCELLED
  PAYMENT_PROCESSING --> PAID
  PAYMENT_PROCESSING --> PAYMENT_FAILED
  PAYMENT_PROCESSING --> PAYMENT_UNKNOWN
  PAYMENT_UNKNOWN --> PAID
  PAYMENT_UNKNOWN --> PAYMENT_FAILED
  PAID --> FULFILLING
  PAID --> CANCELLED
  FULFILLING --> COMPLETED
  FULFILLING --> PARTIALLY_FULFILLED
  FULFILLING --> FAILED
  FULFILLING --> CANCELLED
  PARTIALLY_FULFILLED --> FULFILLING
  PARTIALLY_FULFILLED --> CANCELLED
  FAILED --> FULFILLING
  FAILED --> CANCELLED
  PAYMENT_FAILED --> PAYMENT_PROCESSING
  PAYMENT_FAILED --> CANCELLED
  COMPLETED --> [*]
  CANCELLED --> [*]
```

## 11. Item state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PROCESSING
  PENDING --> CANCELLED
  PROCESSING --> COMPLETED
  PROCESSING --> FAILED
  PROCESSING --> PENDING: claim released or lease expired
  COMPLETED --> COMPENSATED
  FAILED --> PENDING: retry
  FAILED --> CANCELLED
  CANCELLED --> [*]
  COMPENSATED --> [*]
```
