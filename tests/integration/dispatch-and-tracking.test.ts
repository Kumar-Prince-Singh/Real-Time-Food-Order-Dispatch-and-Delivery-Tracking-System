
import crypto from 'crypto';
import request from 'supertest';
import { OfferStatus, OrderStatus } from '@prisma/client';

import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/config/prisma';
import { closeRedisConnections, redis } from '../../src/config/redis';
import { closeQueues } from '../../src/queues/dispatch.queue';
import { dispatchService } from '../../src/services/dispatch.service';
import {
  locationService,
  RIDERS_GEO_KEY,
} from '../../src/services/location.service';

const app = createApp();

function signWebhook(body: object): string {
  const timestamp = Math.floor(Date.now() / 1000);

  const signature = crypto
    .createHmac('sha256', env.WEBHOOK_SECRET)
    .update(`${timestamp}.${JSON.stringify(body)}`)
    .digest('hex');

  return `t=${timestamp},v1=${signature}`;
}

describe('Dispatch Engine, Location Freshness, Capacity Release & SSE Tracking', () => {
  let nearRiderId: string;
  let nearRiderToken: string;

  let farRiderId: string;
  let farRiderToken: string;

  let offlineRiderId: string;
  let fullRiderId: string;

  let restaurantId: string;
  let restaurantToken: string;

  let customerToken: string;
  let otherCustomerToken: string;

  beforeAll(async () => {
    if (redis.status === 'wait') {
      await redis.connect();
    }

    await redis.del(RIDERS_GEO_KEY);

    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 4,
        restaurants: 1,
        customers: 2,
        near: {
          lat: 30.7333,
          lng: 76.7794,
        },
        rider_capacity: 1,
      });

    expect(evalRes.status).toBe(201);

    nearRiderId = evalRes.body.riders[0].id;
    nearRiderToken = evalRes.body.riders[0].token;

    farRiderId = evalRes.body.riders[1].id;
    farRiderToken = evalRes.body.riders[1].token;

    offlineRiderId = evalRes.body.riders[2].id;
    fullRiderId = evalRes.body.riders[3].id;

    restaurantId = evalRes.body.restaurants[0].id;
    restaurantToken = evalRes.body.restaurants[0].token;

    customerToken = evalRes.body.customers[0].token;
    otherCustomerToken = evalRes.body.customers[1].token;

    const restaurant = await prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
    });

    // Nearest rider
    await locationService.updateRiderLocation(
      nearRiderId,
      {
        latitude: restaurant.latitude + 0.001,
        longitude: restaurant.longitude + 0.001,
        isOnline: true,
      },
      {
        userId: nearRiderId,
        email: '',
        role: 'RIDER',
        riderId: nearRiderId,
      },
    );

    // Second-nearest rider
    await locationService.updateRiderLocation(
      farRiderId,
      {
        latitude: restaurant.latitude + 0.012,
        longitude: restaurant.longitude + 0.012,
        isOnline: true,
      },
      {
        userId: farRiderId,
        email: '',
        role: 'RIDER',
        riderId: farRiderId,
      },
    );

    // Offline rider
    await locationService.updateRiderLocation(
      offlineRiderId,
      {
        latitude: restaurant.latitude,
        longitude: restaurant.longitude,
        isOnline: false,
      },
      {
        userId: offlineRiderId,
        email: '',
        role: 'RIDER',
        riderId: offlineRiderId,
      },
    );

    // Online but already at capacity
    await locationService.updateRiderLocation(
      fullRiderId,
      {
        latitude: restaurant.latitude,
        longitude: restaurant.longitude,
        isOnline: true,
      },
      {
        userId: fullRiderId,
        email: '',
        role: 'RIDER',
        riderId: fullRiderId,
      },
    );

    await prisma.rider.update({
      where: { id: fullRiderId },
      data: {
        activeOrderCount: 1,
        capacity: 1,
      },
    });
  });

  afterAll(async () => {
    await closeQueues();
    await closeRedisConnections();
    await prisma.$disconnect();
  });

  async function createReadyOrder(): Promise<string> {
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set(
        'Idempotency-Key',
        `disp-${Date.now()}-${Math.random()}`,
      )
      .send({
        restaurantId,
        items: [
          {
            name: 'Biryani',
            quantity: 1,
            unitPrice: 30000,
          },
        ],
        deliveryLatitude: 30.7333,
        deliveryLongitude: 76.7794,
      });

    expect(orderRes.status).toBe(201);

    const orderId = orderRes.body.id as string;

    const paymentBody = {
      id: `evt-disp-${orderId}`,
      type: 'payment.succeeded',
      data: {
        order_id: orderId,
        amount: 30000,
      },
    };

    const paymentRes = await request(app)
      .post('/api/payments/webhook')
      .set('X-Signature', signWebhook(paymentBody))
      .send(paymentBody);

    expect([200, 201]).toContain(paymentRes.status);

    const acceptedRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantToken}`)
      .send({ status: 'ACCEPTED' });

    expect(acceptedRes.status).toBe(200);

    const readyRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restaurantToken}`)
      .send({ status: 'READY' });

    expect(readyRes.status).toBe(200);

    return orderId;
  }

  it(
    'selects nearest eligible rider and dispatches to the next rider after rejection',
    async () => {
      const orderId = await createReadyOrder();

      // First dispatch must select the nearest eligible rider (either via worker or direct call).
      const firstDispatch = await dispatchService.dispatchOrder(
        orderId,
        1,
        10,
      );

      expect(['OFFER_CREATED', 'OFFER_ALREADY_PENDING']).toContain(firstDispatch.status);
      const firstOffer =
        firstDispatch.status === 'OFFER_CREATED'
          ? { id: firstDispatch.offerId!, riderId: firstDispatch.riderId! }
          : await prisma.deliveryOffer.findFirstOrThrow({
              where: { orderId, status: OfferStatus.PENDING },
              select: { id: true, riderId: true },
            });

      expect(firstOffer.riderId).toBe(nearRiderId);

      // Verify rider offers API contract.
      const offersRes = await request(app)
        .get(`/api/riders/${nearRiderId}/offers`)
        .set('Authorization', `Bearer ${nearRiderToken}`);

      expect(offersRes.status).toBe(200);

      expect(offersRes.body.offers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            offer_id: firstOffer.id,
            order_id: orderId,
          }),
        ]),
      );

      // Reject the first offer.
      const rejectRes = await request(app)
        .post(
          `/api/riders/${nearRiderId}/offers/${firstOffer.id}/reject`,
        )
        .set('Authorization', `Bearer ${nearRiderToken}`);

      expect(rejectRes.status).toBe(200);
      expect(rejectRes.body.rejected).toBe(true);

      // Verify the original offer is actually REJECTED.
      const rejectedOffer = await prisma.deliveryOffer.findUniqueOrThrow({
        where: { id: firstOffer.id },
      });

      expect(rejectedOffer.status).toBe(OfferStatus.REJECTED);

      /// Wait briefly for asynchronous redispatch to create the next offer.
let pendingOffers = await prisma.deliveryOffer.findMany({
  where: {
    orderId,
    status: OfferStatus.PENDING,
    expiresAt: { gt: new Date() },
  },
});

for (let i = 0; i < 20 && pendingOffers.length === 0; i++) {
  await new Promise((resolve) => setTimeout(resolve, 100));

  pendingOffers = await prisma.deliveryOffer.findMany({
    where: {
      orderId,
      status: OfferStatus.PENDING,
      expiresAt: { gt: new Date() },
    },
  });
}

// If no worker created the next offer, dispatch directly.
if (pendingOffers.length === 0) {
  const dispatchResult = await dispatchService.dispatchOrder(
    orderId,
    1,
    10,
  );

  expect(dispatchResult.status).toBe('OFFER_CREATED');
}

// Exactly one pending offer should exist, assigned to the far rider.
pendingOffers = await prisma.deliveryOffer.findMany({
  where: {
    orderId,
    status: OfferStatus.PENDING,
    expiresAt: { gt: new Date() },
  },
});

console.log('EXPECTED FAR RIDER:', farRiderId);
console.log('NEAR RIDER:', nearRiderId);
console.log('OFFLINE RIDER:', offlineRiderId);
console.log('FULL RIDER:', fullRiderId);

console.log('ACTUAL PENDING OFFERS:', pendingOffers);

expect(pendingOffers).toHaveLength(1);
expect(pendingOffers[0].riderId).toBe(farRiderId);

// Use the actual offer, whether created by the worker or direct dispatch.
const secondOfferId = pendingOffers[0].id;

      // Far rider accepts.
      const acceptRes = await request(app)
        .post(
          `/api/riders/${farRiderId}/offers/${secondOfferId}/accept`,
        )
        .set('Authorization', `Bearer ${farRiderToken}`);

      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body.accepted).toBe(true);

      // Repeated dispatch must not assign the order again.
      const duplicateDispatch = await dispatchService.dispatchOrder(
        orderId,
        1,
        10,
      );

      expect(duplicateDispatch.status).toBe('ALREADY_HANDLED');

      // Deliver order and verify capacity release.
      const pickupRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${farRiderToken}`)
        .send({ status: OrderStatus.PICKED_UP });

      expect(pickupRes.status).toBe(200);

      const deliveredRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${farRiderToken}`)
        .send({ status: OrderStatus.DELIVERED });

      expect(deliveredRes.status).toBe(200);

      const riderAfter = await prisma.rider.findUniqueOrThrow({
        where: { id: farRiderId },
      });

      expect(riderAfter.activeOrderCount).toBe(0);
    },
  );

  it('expires offer and rejects late acceptance with 409', async () => {
    const orderId = await createReadyOrder();

    const dispatch = await dispatchService.dispatchOrder(
      orderId,
      1,
      10,
    );

    expect(['OFFER_CREATED', 'OFFER_ALREADY_PENDING']).toContain(dispatch.status);
    const offer =
      dispatch.status === 'OFFER_CREATED'
        ? { id: dispatch.offerId!, riderId: dispatch.riderId! }
        : await prisma.deliveryOffer.findFirstOrThrow({
            where: { orderId, status: OfferStatus.PENDING },
            select: { id: true, riderId: true },
          });

    // Force offer expiry in database.
    await prisma.deliveryOffer.update({
      where: { id: offer.id },
      data: {
        expiresAt: new Date(Date.now() - 5000),
      },
    });

    const lateAccept = await request(app)
      .post(
        `/api/riders/${offer.riderId}/offers/${offer.id}/accept`,
      )
      .set('Authorization', `Bearer ${nearRiderToken}`);

    expect(lateAccept.status).toBe(409);

    // Restore pending status with an expired timestamp to test expiration.
    await prisma.deliveryOffer.update({
      where: { id: offer.id },
      data: {
        status: OfferStatus.PENDING,
        expiresAt: new Date(Date.now() - 5000),
      },
    });

    const expirationResult = await dispatchService.expireOffer(
      offer.id,
    );

    expect(expirationResult.expired).toBe(true);

    const expiredOffer = await prisma.deliveryOffer.findUniqueOrThrow({
      where: { id: offer.id },
    });

    expect(expiredOffer.status).toBe(OfferStatus.EXPIRED);
  });

  it('rejects unauthorized SSE tracking subscription with 403', async () => {
    const orderId = await createReadyOrder();

    const res = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${otherCustomerToken}`);

    expect(res.status).toBe(403);
  });
});
