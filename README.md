# Tomato Live — Real-Time Food Order Dispatch & Delivery Tracking System

## 1. Project Introduction

**Tomato Live** is a production-oriented backend platform for real-time food ordering, asynchronous rider dispatch, payment verification, live customer order tracking, and data-grounded AI customer support operating across a single city (~50,000 orders/day).

## 2. Problem Statement

High-volume food delivery backends must coordinate concurrent customers, restaurants, and riders without race conditions:
- Duplicate order submissions under network retries must be prevented.
- Orders must not enter preparation before payment verification.
- Rider dispatch must run asynchronously outside HTTP request/response lifecycles.
- Concurrent offer acceptances must never assign one order to two riders or exceed a rider's capacity.
- Customers need real-time visibility into order status, rider coordinates, and estimated delivery time.

## 3. Features

- **Idempotent Order Creation** (`Idempotency-Key` + SHA-256 request hash + PostgreSQL unique constraints).
- **Strict Order State Machine** with role-based ownership checks and full `OrderTimeline` audit trail.
- **HMAC-SHA256 Payment Webhook** with raw-body verification, constant-time comparison, timestamp replay protection, and event deduplication.
- **Redis GEO Rider Location Tracking** with freshness validation and automatic 60-second offline detection.
- **Asynchronous BullMQ Dispatch Engine** with transactional outbox publishing, radius expansion retries, and 30-second offer timeouts.
- **Race-Condition-Free Assignment** using deterministic PostgreSQL `SELECT ... FOR UPDATE` row locking (`Order -> Rider -> DeliveryOffer`).
- **Real-Time SSE Tracking** backed by Redis Pub/Sub for multi-instance scalability.
- **Approximate ETA Service** using the Haversine formula and configurable average rider speed.
- **Grounded AI Customer Support** with backend data tools, delay classification, and deterministic fallback.
- **OpenAPI / Swagger Documentation** at `/docs`.

## 4. Technology Stack

- **Backend**: Node.js, TypeScript, Express.js
- **Database**: PostgreSQL, Prisma ORM
- **Cache & Geospatial**: Redis (`GEOADD`, `GEOSEARCH`), Redis Pub/Sub
- **Background Queues**: BullMQ (`dispatch-orders`, `offer-timeouts`)
- **Validation & Auth**: Zod, JWT (`jsonwebtoken`), `bcryptjs`, `helmet`, `express-rate-limit`
- **API Docs**: Swagger / OpenAPI 3.0 (`swagger-ui-express`)
- **Testing**: Jest, Supertest, `ts-jest`
- **Infrastructure**: Docker, Docker Compose

## 5. System Architecture

```mermaid
flowchart TD
    Client["Customer / Restaurant / Rider"] -->|REST + SSE| API["Express API Server"]
    PaymentGW["Payment Provider"] -->|HMAC Webhook| API
    API -->|Transactions & Locks| PG[("PostgreSQL")]
    API -->|GEO + Pub/Sub| Redis[("Redis")]
    API -->|Transactional Outbox| PG
    Outbox["Outbox Poller / Publisher"] -->|Enqueue Jobs| BullMQ["BullMQ Queues"]
    BullMQ -->|Async Jobs| Worker["Background Dispatch Worker"]
    Worker -->|GEOSEARCH| Redis
    Worker -->|Offers & Timeouts| PG
    Worker -->|Publish Events| Redis
    Redis -->|Pub/Sub Stream| API
```

## 6. Folder Structure

```text
tomato-live/
├── prisma/
│   ├── schema.prisma
│   └── seed.ts
├── scripts/
│   └── simulator.ts
├── src/
│   ├── config/
│   ├── controllers/
│   ├── docs/
│   ├── events/
│   ├── middlewares/
│   ├── queues/
│   ├── routes/
│   ├── services/
│   ├── types/
│   ├── utils/
│   ├── validators/
│   ├── workers/
│   ├── app.ts
│   └── server.ts
├── tests/
│   ├── unit/
│   ├── integration/
│   └── concurrency/
├── docker-compose.yml
├── Dockerfile
├── package.json
├── tsconfig.json
└── .env.example
```

## 7. Database Design

Core entities in `prisma/schema.prisma`:
- `User`, `Customer`, `Restaurant`, `Rider`
- `Order`, `OrderItem`, `OrderTimeline`
- `Payment`, `WebhookEvent`
- `DeliveryOffer`
- `IdempotencyRecord` (unique on `(customerId, key)`)
- `OutboxEvent` (transactional outbox for reliable BullMQ publishing)

All monetary amounts (`Order.total`, `OrderItem.unitPrice`, `OrderItem.totalPrice`, `Payment.amount`) are stored as integer minor currency units (e.g., `50000` = 500.00).

## 8. Order State Machine

```mermaid
stateDiagram-v2
    [*] --> PAYMENT_PENDING: POST /api/orders
    PAYMENT_PENDING --> PLACED: Webhook payment.succeeded
    PAYMENT_PENDING --> CANCELLED: Customer/Admin cancel
    PLACED --> ACCEPTED: Restaurant accepts
    PLACED --> CANCELLED: Customer/Restaurant/Admin cancel
    ACCEPTED --> READY: Restaurant marks ready (Outbox -> BullMQ)
    ACCEPTED --> CANCELLED: Restaurant/Admin cancel
    READY --> PICKED_UP: Assigned Rider picks up
    READY --> CANCELLED: Restaurant(unassigned)/Admin cancel
    PICKED_UP --> DELIVERED: Assigned Rider delivers
```

Invalid transitions return HTTP `409 Conflict` (`INVALID_STATE_TRANSITION`).

## 9. Dispatch Algorithm

```mermaid
flowchart LR
    Ready["Order -> READY"] --> Outbox["OutboxEvent (PostgreSQL)"]
    Outbox --> Queue["BullMQ: dispatch-orders"]
    Queue --> Worker["Dispatch Worker"]
    Worker --> Geo["Redis GEOSEARCH (radiusKm)"]
    Geo --> Filter["Filter: Online, Fresh, Capacity, Not Rejected/Expired"]
    Filter -->|Rider Found| Offer["Create PENDING Offer (30s)"]
    Offer --> Timeout["BullMQ Delayed Job: expire-offer (30s)"]
    Filter -->|None Found| Retry{"attempt < maxRetries?"}
    Retry -->|Yes| Expand["Expand Radius & Backoff Retry"]
    Retry -->|No| Fail["Keep READY & Record Failure"]
```

## 10. Rider Capacity Management

- Each `Rider` has `capacity` (default `1`, configurable) and `activeOrderCount`.
- Capacity is incremented atomically inside the offer-acceptance PostgreSQL transaction only when `activeOrderCount < capacity`.
- Capacity is released **exactly once** when an order transitions to `DELIVERED` or `CANCELLED`, guarded by `Order.capacityReleased` inside a row-locked transaction.

## 11. Concurrency and Race-Condition Prevention

To prevent two riders from accepting the same order or two orders from consuming a rider's last capacity slot:
1. `acceptOffer` executes inside a PostgreSQL `REPEATABLE READ` / row-locked transaction.
2. Rows are always locked in a strict deterministic order (`Order` -> `Rider` -> `DeliveryOffer`) using `SELECT ... FOR UPDATE` to eliminate deadlocks.
3. The transaction verifies `order.status === 'READY'`, `order.assignedRiderId === null`, `offer.status === 'PENDING'`, `offer.expiresAt > NOW()`, `rider.isOnline === true`, and `rider.activeOrderCount < rider.capacity`.
4. All other `PENDING` offers for that order are atomically marked `CANCELLED`.

## 12. Offer Expiration Mechanism

- When a `DeliveryOffer` is created, a BullMQ delayed job is scheduled for `OFFER_TIMEOUT_SECONDS` (30s).
- Additionally, `acceptOffer` independently checks `offer.expiresAt <= NOW()` against database time so late acceptances are rejected with HTTP `409` even if the timeout job has not yet run.
- Expiration jobs only transition `PENDING` offers, ensuring old jobs never expire newer offers.

## 13. Redis GEO Location Management

- Riders send GPS pings to `POST /api/riders/:id/location`.
- Coordinates are indexed in Redis GEO key `riders:locations` (`GEOADD`) alongside freshness metadata in `rider:meta:<riderId>`.
- Outdated timestamps are rejected (`409 STALE_LOCATION_UPDATE`).
- PostgreSQL is only synced on status change or every 30 seconds to avoid write amplification.
- Riders without updates for more than `RIDER_OFFLINE_SECONDS` (60s) are excluded from dispatch and marked offline.

## 14. Real-Time Tracking

- `GET /api/orders/:id/track` opens an authenticated Server-Sent Events (SSE) stream.
- Sends an initial `snapshot` event with order status, rider coordinates, and ETA.
- Subscribes to Redis Pub/Sub channel `order:events:<orderId>` so multiple API instances broadcast updates seamlessly.
- Sends 15-second heartbeats and cleans up subscriptions on client disconnect.

## 15. ETA Calculation

- Uses the **Haversine formula** and `AVERAGE_RIDER_SPEED_KMH` (default 25 km/h) plus remaining preparation time where applicable.
- **Note**: This is an approximate travel-time estimate and does not reflect live road traffic unless an external traffic provider is integrated.

## 16. Payment Webhook Security

```mermaid
sequenceDiagram
    participant GW as Payment Provider
    participant API as POST /api/payments/webhook
    participant DB as PostgreSQL
    GW->>API: Raw JSON + X-Signature (t, v1)
    API->>API: Check timestamp tolerance (300s)
    API->>API: Constant-time HMAC-SHA256(secret, "t.rawBody")
    API->>DB: Insert WebhookEvent (unique eventId)
    alt Duplicate eventId
        DB-->>API: Unique violation
        API-->>GW: 200 OK (deduplicated: true)
    else New Event
        API->>DB: Lock Order & verify amount === order.total
        API->>DB: Update Payment=SUCCEEDED & Order=PLACED
        API-->>GW: 200 OK (status: PLACED)
    end
```

## 17. AI Customer Support

- `POST /api/support/ask` executes grounded backend tools (`getOrderDetails`, `getOrderStatus`, `getRiderLocation`, `calculateETA`, `getOrderTimeline`, `classifyDelayReason`) before generating any response.
- Classifies delays into `RESTAURANT_PREPARATION_DELAY`, `RIDER_UNAVAILABLE`, `RIDER_ASSIGNMENT_DELAY`, `RIDER_LOCATION_STALE`, `PAYMENT_DELAY`, `TRAFFIC_DELAY` (only when real traffic data exists), or `UNKNOWN`.
- Falls back to a deterministic, fact-grounded response when `AI_PROVIDER_API_KEY` is not configured.

## 18. API Endpoint Reference

See interactive Swagger UI at `http://localhost:5000/docs`.

Key endpoints:
- `POST /api/auth/register/customer`, `POST /api/auth/register/restaurant`, `POST /api/auth/register/rider`, `POST /api/auth/login`
- `POST /api/orders` (requires `Idempotency-Key`)
- `GET /api/orders/:id`
- `POST /api/orders/:id/status`
- `GET /api/orders/:id/track` (SSE)
- `POST /api/riders/:id/location`
- `GET /api/riders/:id/offers`
- `POST /api/riders/:id/offers/:offerId/accept`
- `POST /api/riders/:id/offers/:offerId/reject`
- `POST /api/payments/webhook`
- `POST /api/support/ask`
- `POST /api/eval/actors` (when `ENABLE_EVAL_ENDPOINTS=true`)

## 19. Environment Setup

Copy `.env.example` to `.env` and configure `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `WEBHOOK_SECRET`.

## 20. Local Development Instructions

```bash
npm install
npx prisma generate
npx prisma migrate dev
npm run dev
# In a second terminal:
npm run dev:worker
```

## 21. Docker Instructions

```bash
docker compose up --build
```

This starts PostgreSQL, Redis, runs Prisma migrations (`migrate`), and launches `api` and `worker` as separate containers with health checks.

## 22. Database Migration Instructions

```bash
# Development
npx prisma migrate dev --name init

# Production / CI
npx prisma migrate deploy

# Seed sample data
npm run prisma:seed
```

## 23. Testing Instructions

```bash
# All tests
npm test

# Targeted suites
npm run test:unit
npm run test:integration
npm run test:concurrency
```

## 24. Simulation Instructions

```bash
npm run simulate
```

Simulates 100 riders and 200 orders with 5-second GPS updates, rejections, timeouts, deliveries, and reports latency, distance, and zero capacity/assignment violations.

## 25. Deployment Considerations

- Run `api` and `worker` as independently scalable stateless services behind a load balancer supporting SSE/HTTP streaming.
- Use managed PostgreSQL with connection pooling (e.g., PgBouncer) and Redis with persistence/replication.
- Disable `ENABLE_EVAL_ENDPOINTS=false` in production and rotate `JWT_SECRET` and `WEBHOOK_SECRET`.
