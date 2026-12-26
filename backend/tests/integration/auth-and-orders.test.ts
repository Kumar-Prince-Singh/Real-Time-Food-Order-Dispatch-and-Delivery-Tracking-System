import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/config/prisma';
import { closeRedisConnections } from '../../src/config/redis';
import { closeQueues } from '../../src/queues/dispatch.queue';

const app = createApp();

function signWebhook(body: object, timestampSec = Math.floor(Date.now() / 1000)): string {
  const raw = JSON.stringify(body);
  const sig = crypto
    .createHmac('sha256', env.WEBHOOK_SECRET)
    .update(`${timestampSec}.${raw}`)
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

describe('Auth, Orders, Idempotency, State Machine, Payment Webhook & Support', () => {
  let customerToken: string;
  let otherCustomerToken: string;
  let restaurantId: string;
  let restaurantToken: string;
  let riderToken: string;

  beforeAll(async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 2,
        near: { lat: 30.7333, lng: 76.7794 },
        rider_capacity: 2,
      });

    expect(evalRes.status).toBe(201);
    customerToken = evalRes.body.customers[0].token;
    otherCustomerToken = evalRes.body.customers[1].token;
    restaurantId = evalRes.body.restaurants[0].id;
    restaurantToken = evalRes.body.restaurants[0].token;
    riderToken = evalRes.body.riders[0].token;
  });

  afterAll(async () => {
    await closeQueues();
    await closeRedisConnections();
    await prisma.$disconnect();
  });

  describe('Authentication & Authorization', () => {
    it('rejects missing token with 401', async () => {
      const res = await request(app).post('/api/orders').send({});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('rejects invalid token with 401', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', 'Bearer invalid.jwt.token')
        .send({});
      expect(res.status).toBe(401);
    });

    it('rejects expired token with 401', async () => {
      const expired = jwt.sign(
        { userId: 'u1', email: 'e@test.com', role: 'CUSTOMER', customerId: 'c1' },
        env.JWT_SECRET,
        { expiresIn: -10 },
      );
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${expired}`)
        .send({});
      expect(res.status).toBe(401);
    });

    it('rejects wrong role (rider creating an order) with 403', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${riderToken}`)
        .set('Idempotency-Key', 'wrong-role-1')
        .send({
          restaurantId,
          items: [{ name: 'Burger', quantity: 1, unitPrice: 10000 }],
          deliveryLatitude: 30.7333,
          deliveryLongitude: 76.7794,
        });
      expect(res.status).toBe(403);
    });
  });

  describe('Order Idempotency, Payment Webhook & State Machine', () => {
    let orderId: string;
    const idemKey = `idem-${Date.now()}`;
    const orderPayload = () => ({
      restaurantId,
      items: [{ name: 'Paneer Tikka', quantity: 2, unitPrice: 25000 }],
      deliveryLatitude: 30.735,
      deliveryLongitude: 76.78,
    });

    it('creates an order in PAYMENT_PENDING state', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', idemKey)
        .send(orderPayload());

      expect(res.status).toBe(201);
      expect(res.body.id).toBeDefined();
      expect(res.body.status).toBe('PAYMENT_PENDING');
      expect(res.body.total).toBe(50000);
      orderId = res.body.id;
    });

    it('returns the original order on repeated idempotency key with same body', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', idemKey)
        .send(orderPayload());

      expect(res.status).toBe(201);
      expect(res.body.id).toBe(orderId);
    });

    it('returns 409 when same idempotency key is reused with different body', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', idemKey)
        .send({
          restaurantId,
          items: [{ name: 'Different Dish', quantity: 1, unitPrice: 12000 }],
          deliveryLatitude: 30.735,
          deliveryLongitude: 76.78,
        });

      expect(res.status).toBe(409);
    });

    it('prevents another customer from viewing the order', async () => {
      const res = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${otherCustomerToken}`);
      expect(res.status).toBe(403);
    });

    it('rejects restaurant accepting order before payment is verified (409)', async () => {
      const res = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'ACCEPTED' });
      expect(res.status).toBe(409);
    });

    it('rejects payment webhook with wrong amount', async () => {
      const body = {
        id: `evt-wrong-amt-${Date.now()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 999 },
      };
      const res = await request(app)
        .post('/api/payments/webhook')
        .set('X-Signature', signWebhook(body))
        .send(body);
      expect(res.status).toBe(409);
    });

    it('rejects forged/invalid webhook signature', async () => {
      const body = {
        id: `evt-forged-${Date.now()}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 50000 },
      };
      const res = await request(app)
        .post('/api/payments/webhook')
        .set('X-Signature', `t=${Math.floor(Date.now() / 1000)},v1=deadbeef`)
        .send(body);
      expect(res.status).toBe(401);
    });

    it('processes valid payment webhook and transitions order to PLACED, then deduplicates replay', async () => {
      const eventId = `evt-valid-${Date.now()}`;
      const body = {
        id: eventId,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 50000 },
      };
      const sig = signWebhook(body);

      const first = await request(app)
        .post('/api/payments/webhook')
        .set('X-Signature', sig)
        .send(body);
      expect(first.status).toBe(200);
      expect(first.body.deduplicated).toBe(false);
      expect(first.body.status).toBe('PLACED');

      const replay = await request(app)
        .post('/api/payments/webhook')
        .set('X-Signature', sig)
        .send(body);
      expect(replay.status).toBe(200);
      expect(replay.body.deduplicated).toBe(true);
    });

    it('allows restaurant to ACCEPT and rejects invalid jump directly to DELIVERED', async () => {
      const acceptRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'ACCEPTED' });
      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.status).toBe('ACCEPTED');

      const invalidJump = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'DELIVERED' });
      expect(invalidJump.status).toBe(403);
    });

    it('returns grounded AI support response', async () => {
      const res = await request(app)
        .post('/api/support/ask')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          order_id: orderId,
          question: 'Why is my order late?',
        });
      expect(res.status).toBe(200);
      expect(res.body.verified_facts.status).toBe('ACCEPTED');
      expect(res.body.verified_facts.delay_classification.category).toBe(
        'RESTAURANT_PREPARATION_DELAY',
      );
      expect(res.body.estimates.is_approximate).toBe(true);
    });
  });
});
