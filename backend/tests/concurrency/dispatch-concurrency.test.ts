import crypto from 'crypto';
import request from 'supertest';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/config/prisma';
import { closeRedisConnections } from '../../src/config/redis';
import { closeQueues } from '../../src/queues/dispatch.queue';
import { dispatchService } from '../../src/services/dispatch.service';
import { locationService } from '../../src/services/location.service';

const app = createApp();

function signWebhook(body: object): string {
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', env.WEBHOOK_SECRET)
    .update(`${t}.${JSON.stringify(body)}`)
    .digest('hex');
  return `t=${t},v1=${sig}`;
}

describe('Critical Concurrency Tests', () => {
  let restaurantId: string;
  let restaurantToken: string;
  let customerToken: string;

  beforeAll(async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 30.7333, lng: 76.7794 },
      });
    restaurantId = evalRes.body.restaurants[0].id;
    restaurantToken = evalRes.body.restaurants[0].token;
    customerToken = evalRes.body.customers[0].token;
  });

  afterAll(async () => {
    await closeQueues();
    await closeRedisConnections();
    await prisma.$disconnect();
  });

  async function createReadyOrder(): Promise<string> {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', `conc-${Date.now()}-${Math.random()}`)
      .send({
        restaurantId,
        items: [{ name: 'Thali', quantity: 1, unitPrice: 20000 }],
        deliveryLatitude: 30.7333,
        deliveryLongitude: 76.7794,
      });

    const orderId = res.body.id as string;
    const payBody = {
      id: `evt-conc-${orderId}`,
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 20000 },
    };
    await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', signWebhook(payBody))
      .send(payBody);

    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantToken}`)
      .send({ status: 'ACCEPTED' });
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantToken}`)
      .send({ status: 'READY' });

    return orderId;
  }

  it('creates only ONE order when 10 concurrent identical POST /api/orders requests arrive', async () => {
    const sharedKey = `concurrent-idem-${Date.now()}`;
    const payload = {
      restaurantId,
      items: [{ name: 'Momos', quantity: 2, unitPrice: 15000 }],
      deliveryLatitude: 30.734,
      deliveryLongitude: 76.778,
    };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${customerToken}`)
          .set('Idempotency-Key', sharedKey)
          .send(payload),
      ),
    );

    const orderIds = new Set(responses.map((r) => r.body.id));
    expect(orderIds.size).toBe(1);
    for (const r of responses) {
      expect(r.status).toBe(201);
    }
  });

  it('CRITICAL: allows only ONE order to consume a rider’s final capacity slot under concurrent acceptances', async () => {
    // Provision 1 rider with capacity = 1
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 0,
        customers: 0,
        near: { lat: 30.7333, lng: 76.7794 },
        rider_capacity: 1,
      });

    const riderId = evalRes.body.riders[0].id as string;
    const riderToken = evalRes.body.riders[0].token as string;

    await locationService.updateRiderLocation(
      riderId,
      { latitude: 30.7333, longitude: 76.7794, isOnline: true },
      { userId: riderId, email: '', role: 'RIDER', riderId },
    );

    const [order1Id, order2Id] = await Promise.all([createReadyOrder(), createReadyOrder()]);

    // Create two pending offers for the same rider on two different orders
    const [offer1, offer2] = await Promise.all([
      prisma.deliveryOffer.create({
        data: {
          orderId: order1Id,
          riderId,
          status: 'PENDING',
          distanceKm: 0.5,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
      prisma.deliveryOffer.create({
        data: {
          orderId: order2Id,
          riderId,
          status: 'PENDING',
          distanceKm: 0.5,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
    ]);

    // Fire two concurrent acceptance requests for the rider's single capacity slot
    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/riders/${riderId}/offers/${offer1.id}/accept`)
        .set('Authorization', `Bearer ${riderToken}`),
      request(app)
        .post(`/api/riders/${riderId}/offers/${offer2.id}/accept`)
        .set('Authorization', `Bearer ${riderToken}`),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const [dbOrder1, dbOrder2, dbRider] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: order1Id } }),
      prisma.order.findUniqueOrThrow({ where: { id: order2Id } }),
      prisma.rider.findUniqueOrThrow({ where: { id: riderId } }),
    ]);

    const assignedOrders = [dbOrder1, dbOrder2].filter((o) => o.assignedRiderId !== null);
    expect(assignedOrders).toHaveLength(1);
    expect(dbRider.activeOrderCount).toBe(1);
    expect(dbRider.activeOrderCount).toBeLessThanOrEqual(dbRider.capacity);
  });

  it('prevents two riders from accepting the same order concurrently', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 0,
        customers: 0,
        near: { lat: 30.7333, lng: 76.7794 },
        rider_capacity: 2,
      });

    const riderA = evalRes.body.riders[0];
    const riderB = evalRes.body.riders[1];
    const orderId = await createReadyOrder();

    const [offerA, offerB] = await Promise.all([
      prisma.deliveryOffer.create({
        data: {
          orderId,
          riderId: riderA.id,
          status: 'PENDING',
          distanceKm: 0.4,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
      prisma.deliveryOffer.create({
        data: {
          orderId,
          riderId: riderB.id,
          status: 'PENDING',
          distanceKm: 0.5,
          expiresAt: new Date(Date.now() + 30_000),
        },
      }),
    ]);

    const [resA, resB] = await Promise.all([
      dispatchService
        .acceptOffer(riderA.id, offerA.id, {
          userId: riderA.id,
          email: '',
          role: 'RIDER',
          riderId: riderA.id,
        })
        .then(() => 200)
        .catch(() => 409),
      dispatchService
        .acceptOffer(riderB.id, offerB.id, {
          userId: riderB.id,
          email: '',
          role: 'RIDER',
          riderId: riderB.id,
        })
        .then(() => 200)
        .catch(() => 409),
    ]);

    expect([resA, resB].sort()).toEqual([200, 409]);
  });
});
