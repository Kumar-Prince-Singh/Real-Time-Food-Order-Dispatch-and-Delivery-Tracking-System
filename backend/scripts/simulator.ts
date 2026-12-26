import crypto from 'crypto';
import dotenv from 'dotenv';
import { OfferStatus, OrderStatus } from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { closeRedisConnections, redis } from '../src/config/redis';
import { closeQueues } from '../src/queues/dispatch.queue';
import { dispatchService } from '../src/services/dispatch.service';
import { evalService } from '../src/services/eval.service';
import { locationService } from '../src/services/location.service';
import { orderService } from '../src/services/order.service';
import { paymentService } from '../src/services/payment.service';
import { startWorkers } from '../src/workers/dispatch.worker';

dotenv.config();

const CITY_CENTER = { lat: 30.7333, lng: 76.7794 };

function signWebhook(bodyString: string, secret: string): string {
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${bodyString}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runSimulation(): Promise<void> {
  console.log('Starting Tomato Live Load Simulation (100 riders, 200 orders)...');
  const workers = startWorkers();

  try {
    if (redis.status === 'wait') {
      await redis.connect();
    }

    const actors = await evalService.provisionActors({
      riders: 100,
      restaurants: 10,
      customers: 50,
      near: CITY_CENTER,
      rider_capacity: 2,
    });

    const restaurantRecords = await prisma.restaurant.findMany({
      where: { id: { in: actors.restaurants.map((r) => r.id) } },
    });

    const riderLocations = new Map<string, { lat: number; lng: number }>();
    for (const r of actors.riders) {
      riderLocations.set(r.id, {
        lat: CITY_CENTER.lat + (Math.random() * 2 - 1) * 0.02,
        lng: CITY_CENTER.lng + (Math.random() * 2 - 1) * 0.02,
      });
    }

    // Periodic 5s rider GPS movement & updates
    const gpsInterval = setInterval(async () => {
      await Promise.allSettled(
        actors.riders.map(async (r) => {
          const pos = riderLocations.get(r.id)!;
          pos.lat += (Math.random() * 2 - 1) * 0.0005;
          pos.lng += (Math.random() * 2 - 1) * 0.0005;
          await locationService.updateRiderLocation(
            r.id,
            { latitude: pos.lat, longitude: pos.lng, isOnline: true },
            { userId: r.id, email: '', role: 'RIDER', riderId: r.id },
          );
        }),
      );
    }, 5000);

    const totalOrdersToCreate = 200;
    const createdOrderIds: string[] = [];
    const readyTimestamps = new Map<string, number>();
    const dispatchLatenciesMs: number[] = [];

    for (let i = 0; i < totalOrdersToCreate; i++) {
      const customer = actors.customers[i % actors.customers.length];
      const restaurant = restaurantRecords[i % restaurantRecords.length];

      const created = await orderService.createOrder(customer.id, `sim-order-${Date.now()}-${i}`, {
        restaurantId: restaurant.id,
        items: [{ name: 'Sim Meal', quantity: 1, unitPrice: 25000 }],
        deliveryLatitude: CITY_CENTER.lat + (Math.random() * 2 - 1) * 0.02,
        deliveryLongitude: CITY_CENTER.lng + (Math.random() * 2 - 1) * 0.02,
      });

      const orderId = created.body.id as string;
      createdOrderIds.push(orderId);

      // Verify payment via webhook
      const webhookPayload = {
        id: `sim-pay-${orderId}`,
        type: 'payment.succeeded',
        data: { order_id: orderId, amount: 25000 },
      };
      const rawBody = Buffer.from(JSON.stringify(webhookPayload));
      const sig = signWebhook(rawBody.toString('utf8'), process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test');
      await paymentService.handleWebhook(sig, rawBody, webhookPayload);

      // Restaurant accepts and marks READY -> triggers BullMQ dispatch
      await orderService.updateOrderStatus(orderId, OrderStatus.ACCEPTED, {
        userId: restaurant.userId,
        email: '',
        role: 'RESTAURANT',
        restaurantId: restaurant.id,
      });

      readyTimestamps.set(orderId, Date.now());
      await orderService.updateOrderStatus(orderId, OrderStatus.READY, {
        userId: restaurant.userId,
        email: '',
        role: 'RESTAURANT',
        restaurantId: restaurant.id,
      });
    }

    // Simulate riders polling for offers, accepting/rejecting, picking up, and delivering
    const simulationDeadline = Date.now() + 45_000;
    while (Date.now() < simulationDeadline) {
      const pendingOffers = await prisma.deliveryOffer.findMany({
        where: {
          orderId: { in: createdOrderIds },
          status: OfferStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
        take: 50,
      });

      for (const offer of pendingOffers) {
        const roll = Math.random();
        if (roll < 0.15) {
          // 15% reject
          await dispatchService
            .rejectOffer(offer.riderId, offer.id, {
              userId: offer.riderId,
              email: '',
              role: 'RIDER',
              riderId: offer.riderId,
            })
            .catch(() => undefined);
        } else if (roll < 0.9) {
          // 75% accept, 10% let expire
          const accepted = await dispatchService
            .acceptOffer(offer.riderId, offer.id, {
              userId: offer.riderId,
              email: '',
              role: 'RIDER',
              riderId: offer.riderId,
            })
            .catch(() => null);

          if (accepted) {
            const readyAt = readyTimestamps.get(offer.orderId);
            if (readyAt) {
              dispatchLatenciesMs.push(Date.now() - readyAt);
            }
          }
        }
      }

      // Progress assigned orders to PICKED_UP and DELIVERED
      const assignedOrders = await prisma.order.findMany({
        where: {
          id: { in: createdOrderIds },
          status: { in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
          assignedRiderId: { not: null },
        },
      });

      for (const ord of assignedOrders) {
        if (ord.status === OrderStatus.READY) {
          await orderService
            .updateOrderStatus(ord.id, OrderStatus.PICKED_UP, {
              userId: ord.assignedRiderId!,
              email: '',
              role: 'RIDER',
              riderId: ord.assignedRiderId!,
            })
            .catch(() => undefined);
        } else if (ord.status === OrderStatus.PICKED_UP) {
          await orderService
            .updateOrderStatus(ord.id, OrderStatus.DELIVERED, {
              userId: ord.assignedRiderId!,
              email: '',
              role: 'RIDER',
              riderId: ord.assignedRiderId!,
            })
            .catch(() => undefined);
        }
      }

      const deliveredCount = await prisma.order.count({
        where: { id: { in: createdOrderIds }, status: OrderStatus.DELIVERED },
      });
      if (deliveredCount >= totalOrdersToCreate) {
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    clearInterval(gpsInterval);

    // Collect actual metrics from PostgreSQL
    const [
      assignedCount,
      deliveredCount,
      unassignedCount,
      expiredOffers,
      rejectedOffers,
      acceptedOffersWithDist,
      capacityViolations,
      duplicateAssignments,
    ] = await Promise.all([
      prisma.order.count({
        where: { id: { in: createdOrderIds }, assignedRiderId: { not: null } },
      }),
      prisma.order.count({
        where: { id: { in: createdOrderIds }, status: OrderStatus.DELIVERED },
      }),
      prisma.order.count({
        where: { id: { in: createdOrderIds }, assignedRiderId: null },
      }),
      prisma.deliveryOffer.count({
        where: { orderId: { in: createdOrderIds }, status: OfferStatus.EXPIRED },
      }),
      prisma.deliveryOffer.count({
        where: { orderId: { in: createdOrderIds }, status: OfferStatus.REJECTED },
      }),
      prisma.deliveryOffer.findMany({
        where: { orderId: { in: createdOrderIds }, status: OfferStatus.ACCEPTED },
        select: { distanceKm: true },
      }),
      prisma.rider.count({
        where: {
          id: { in: actors.riders.map((r) => r.id) },
          activeOrderCount: { gt: 2 },
        },
      }),
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) as count FROM (
          SELECT "orderId"
          FROM "DeliveryOffer"
          WHERE "orderId" = ANY(${createdOrderIds}) AND status = 'ACCEPTED'
          GROUP BY "orderId"
          HAVING COUNT(*) > 1
        ) t
      `,
    ]);

    const avgLatency =
      dispatchLatenciesMs.length > 0
        ? Math.round(dispatchLatenciesMs.reduce((a, b) => a + b, 0) / dispatchLatenciesMs.length)
        : 0;
    const p95Latency = percentile(dispatchLatenciesMs, 95);
    const distances = acceptedOffersWithDist
      .map((o) => o.distanceKm)
      .filter((d): d is number => d !== null);
    const avgDistanceKm =
      distances.length > 0
        ? Number((distances.reduce((a, b) => a + b, 0) / distances.length).toFixed(3))
        : 0;

    console.log('\n=== Tomato Live Simulation Report ===');
    console.log({
      totalOrdersCreated: createdOrderIds.length,
      totalOrdersAssigned: assignedCount,
      totalOrdersDelivered: deliveredCount,
      averageDispatchLatencyMs: avgLatency,
      p95DispatchLatencyMs: p95Latency,
      averageAssignmentDistanceKm: avgDistanceKm,
      expiredOffers,
      rejectedOffers,
      unassignedOrders: unassignedCount,
      duplicateAssignmentViolations: Number(duplicateAssignments[0]?.count ?? 0),
      riderCapacityViolations: capacityViolations,
    });
  } finally {
    await workers.stop();
    await closeQueues();
    await closeRedisConnections();
    await prisma.$disconnect();
  }
}

runSimulation().catch((err) => {
  console.error('Simulation failed:', err);
  process.exit(1);
});
