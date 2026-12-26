import { OfferStatus, OrderStatus, UserRole } from '@prisma/client';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { prisma } from '../config/prisma';
import { publishOrderEvent } from '../events/pubsub';
import { getDispatchQueue, getOfferTimeoutQueue } from '../queues/dispatch.queue';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { AuthUser } from '../types/express';
import { etaService } from './eta.service';
import { locationService } from './location.service';

export class DispatchService {
  /**
   * Finds the nearest eligible rider for a READY order and creates a 30s DeliveryOffer.
   */
  async dispatchOrder(orderId: string, attempt = 1, radiusKm = env.INITIAL_DISPATCH_RADIUS_KM) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: true,
        offers: {
          select: { riderId: true, status: true, expiresAt: true },
        },
      },
    });

    if (!order) {
      logger.warn({ orderId }, 'Dispatch skipped: order not found');
      return { status: 'ORDER_NOT_FOUND' };
    }

    if (order.status !== OrderStatus.READY || order.assignedRiderId !== null) {
      logger.info(
        { orderId, status: order.status, assignedRiderId: order.assignedRiderId },
        'Dispatch skipped: order is not READY or already assigned',
      );
      return { status: 'ALREADY_HANDLED' };
    }

    const now = new Date();
    const activePendingOffer = order.offers.find(
      (o) => o.status === OfferStatus.PENDING && o.expiresAt > now,
    );
    if (activePendingOffer) {
      logger.info({ orderId }, 'Dispatch skipped: active pending offer already exists');
      return { status: 'OFFER_ALREADY_PENDING' };
    }

    const excludedRiderIds = new Set(
      order.offers
        .filter(
          (o) =>
            o.status === OfferStatus.REJECTED ||
            o.status === OfferStatus.EXPIRED ||
            o.status === OfferStatus.PENDING,
        )
        .map((o) => o.riderId),
    );

    const nearbyCandidates = await locationService.findNearbyRiderIds(
      order.restaurant.latitude,
      order.restaurant.longitude,
      radiusKm,
    );

    const candidateIds = nearbyCandidates
      .map((c) => c.riderId)
      .filter((id) => !excludedRiderIds.has(id));

    let selectedCandidate: { riderId: string; distanceKm: number } | null = null;

    if (candidateIds.length > 0) {
      const dbRiders = await prisma.rider.findMany({
        where: {
          id: { in: candidateIds },
          isOnline: true,
        },
      });

      const eligibleSet = new Set(
        dbRiders
          .filter((r) => r.activeOrderCount < r.capacity)
          .map((r) => r.id),
      );

      for (const candidate of nearbyCandidates) {
        if (eligibleSet.has(candidate.riderId)) {
          selectedCandidate = candidate;
          break;
        }
      }
    }

    if (!selectedCandidate) {
      logger.info({ orderId, attempt, radiusKm }, 'No eligible rider found in radius');

      if (attempt < env.DISPATCH_MAX_RETRIES) {
        const nextRadius = Math.min(radiusKm * 1.5, env.MAX_DISPATCH_RADIUS_KM);
        const delayMs = Math.min(attempt * 2000, 10000);

        await prisma.order.update({
          where: { id: orderId },
          data: { dispatchAttempts: { increment: 1 } },
        });

        const queue = getDispatchQueue();
        await queue.add(
          'dispatch-order',
          {
            orderId,
            attempt: attempt + 1,
            radiusKm: nextRadius,
          },
          {
            delay: delayMs,
            jobId: `dispatch-${orderId}-attempt-${attempt + 1}-${Date.now()}`,
          },
        );
        return { status: 'RETRY_SCHEDULED', nextAttempt: attempt + 1, nextRadius };
      }

      await prisma.order.update({
        where: { id: orderId },
        data: {
          dispatchAttempts: { increment: 1 },
          dispatchFailureReason: `No eligible rider found within ${radiusKm} km after ${attempt} attempts`,
        },
      });

      await prisma.orderTimeline.create({
        data: {
          orderId,
          eventType: 'DISPATCH_FAILED',
          message: `Dispatch exhausted ${attempt} attempts without finding an available rider`,
        },
      });

      logger.error({ orderId, attempt, radiusKm }, 'Dispatch failed: no riders available');
      return { status: 'DISPATCH_FAILED' };
    }

    const expiresAt = new Date(Date.now() + env.OFFER_TIMEOUT_SECONDS * 1000);

    const txResult = await prisma.$transaction(async (tx) => {
      // Lock Order row so concurrent/duplicate dispatch jobs cannot create duplicate PENDING offers
      const lockedOrders = await tx.$queryRaw<
        Array<{ id: string; status: OrderStatus; assignedRiderId: string | null }>
      >`
        SELECT id, status, "assignedRiderId"
        FROM "Order"
        WHERE id = ${orderId}
        FOR UPDATE
      `;
      const lockedOrder = lockedOrders[0];
      if (!lockedOrder || lockedOrder.status !== OrderStatus.READY || lockedOrder.assignedRiderId !== null) {
        return { kind: 'ALREADY_HANDLED' as const };
      }

      const existingPending = await tx.deliveryOffer.findFirst({
        where: {
          orderId,
          status: OfferStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
      });
      if (existingPending) {
        return { kind: 'OFFER_ALREADY_PENDING' as const };
      }

      const alreadyRejectedOrExpired = await tx.deliveryOffer.findFirst({
        where: {
          orderId,
          riderId: selectedCandidate!.riderId,
          status: { in: [OfferStatus.REJECTED, OfferStatus.EXPIRED] },
        },
      });
      if (alreadyRejectedOrExpired) {
        return { kind: 'ALREADY_HANDLED' as const };
      }

      const created = await tx.deliveryOffer.create({
        data: {
          orderId,
          riderId: selectedCandidate!.riderId,
          status: OfferStatus.PENDING,
          distanceKm: selectedCandidate!.distanceKm,
          expiresAt,
        },
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          dispatchAttempts: { increment: 1 },
          dispatchFailureReason: null,
        },
      });

      await tx.orderTimeline.create({
        data: {
          orderId,
          eventType: 'DISPATCH_OFFER_SENT',
          message: `Delivery offer sent to rider ${selectedCandidate!.riderId} (${selectedCandidate!.distanceKm.toFixed(2)} km away)`,
          metadata: {
            offerId: created.id,
            riderId: selectedCandidate!.riderId,
            distanceKm: selectedCandidate!.distanceKm,
            expiresAt: expiresAt.toISOString(),
          },
        },
      });

      return { kind: 'CREATED' as const, offer: created };
    });

    if (txResult.kind !== 'CREATED') {
      return { status: txResult.kind };
    }
    const offer = txResult.offer;

    // Schedule 30s expiration job
    const timeoutQueue = getOfferTimeoutQueue();
    await timeoutQueue.add(
      'expire-offer',
      {
        offerId: offer.id,
        orderId,
        riderId: offer.riderId,
      },
      {
        delay: env.OFFER_TIMEOUT_SECONDS * 1000,
        jobId: `expire-offer-${offer.id}`,
      },
    );

    logger.info(
      { orderId, offerId: offer.id, riderId: offer.riderId, distanceKm: offer.distanceKm },
      'Delivery offer created',
    );

    return { status: 'OFFER_CREATED', offerId: offer.id, riderId: offer.riderId };
  }

  /**
   * Expires a PENDING offer after timeout and triggers dispatch for the next rider.
   */
  async expireOffer(offerId: string): Promise<{ expired: boolean }> {
    const result = await prisma.$transaction(async (tx) => {
      const lockedOffers = await tx.$queryRaw<
        Array<{ id: string; orderId: string; riderId: string; status: OfferStatus }>
      >`
        SELECT id, "orderId", "riderId", status
        FROM "DeliveryOffer"
        WHERE id = ${offerId}
        FOR UPDATE
      `;

      const offer = lockedOffers[0];
      if (!offer || offer.status !== OfferStatus.PENDING) {
        return { expired: false, orderId: offer?.orderId };
      }

      await tx.deliveryOffer.update({
        where: { id: offerId },
        data: { status: OfferStatus.EXPIRED },
      });

      await tx.orderTimeline.create({
        data: {
          orderId: offer.orderId,
          eventType: 'DISPATCH_OFFER_EXPIRED',
          message: `Delivery offer ${offerId} for rider ${offer.riderId} expired`,
        },
      });

      return { expired: true, orderId: offer.orderId };
    });

    if (result.expired && result.orderId) {
      logger.info({ offerId, orderId: result.orderId }, 'Delivery offer expired; re-dispatching');
      const queue = getDispatchQueue();
      await queue.add(
        'dispatch-order',
        {
          orderId: result.orderId,
          attempt: 1,
          radiusKm: env.INITIAL_DISPATCH_RADIUS_KM,
        },
        {
          jobId: `redispatch-expired-${offerId}-${Date.now()}`,
        },
      );
    }

    return { expired: result.expired };
  }

  /**
   * Atomically accepts a delivery offer using PostgreSQL row-level locks.
   * Lock ordering: Order -> Rider -> DeliveryOffer.
   */
  async acceptOffer(riderId: string, offerId: string, actor: AuthUser) {
    if (actor.role !== UserRole.ADMIN && actor.riderId !== riderId) {
      throw new ForbiddenError('Riders can only accept their own offers');
    }

    const offerLookup = await prisma.deliveryOffer.findUnique({
      where: { id: offerId },
      select: { id: true, orderId: true, riderId: true },
    });

    if (!offerLookup) {
      throw new NotFoundError('Delivery offer not found');
    }

    if (offerLookup.riderId !== riderId) {
      throw new ForbiddenError('This offer does not belong to you');
    }

    const assignment = await prisma.$transaction(async (tx) => {
      // 1. Lock Order first
      const lockedOrders = await tx.$queryRaw<
        Array<{
          id: string;
          status: OrderStatus;
          assignedRiderId: string | null;
          restaurantId: string;
          deliveryLatitude: number;
          deliveryLongitude: number;
          estimatedPrepMinutes: number;
        }>
      >`
        SELECT id, status, "assignedRiderId", "restaurantId", "deliveryLatitude", "deliveryLongitude", "estimatedPrepMinutes"
        FROM "Order"
        WHERE id = ${offerLookup.orderId}
        FOR UPDATE
      `;
      const order = lockedOrders[0];
      if (!order) {
        throw new NotFoundError('Order not found');
      }

      // 2. Lock Rider second
      const lockedRiders = await tx.$queryRaw<
        Array<{
          id: string;
          isOnline: boolean;
          capacity: number;
          activeOrderCount: number;
          currentLatitude: number | null;
          currentLongitude: number | null;
        }>
      >`
        SELECT id, "isOnline", capacity, "activeOrderCount", "currentLatitude", "currentLongitude"
        FROM "Rider"
        WHERE id = ${riderId}
        FOR UPDATE
      `;
      const rider = lockedRiders[0];
      if (!rider) {
        throw new NotFoundError('Rider not found');
      }

      // 3. Lock DeliveryOffer third
      const lockedOffers = await tx.$queryRaw<
        Array<{ id: string; status: OfferStatus; expiresAt: Date }>
      >`
        SELECT id, status, "expiresAt"
        FROM "DeliveryOffer"
        WHERE id = ${offerId}
        FOR UPDATE
      `;
      const offer = lockedOffers[0];
      if (!offer) {
        throw new NotFoundError('Delivery offer not found');
      }

      // Verify order state
      if (order.status !== OrderStatus.READY || order.assignedRiderId !== null) {
        throw new ConflictError(
          'Order is no longer available for assignment',
          'ORDER_ALREADY_ASSIGNED',
        );
      }

      // Verify offer state and database-time expiry
      const now = new Date();
      if (offer.status !== OfferStatus.PENDING) {
        throw new ConflictError(
          `Offer cannot be accepted in status ${offer.status}`,
          'OFFER_NOT_PENDING',
        );
      }
      if (offer.expiresAt <= now) {
        await tx.deliveryOffer.update({
          where: { id: offerId },
          data: { status: OfferStatus.EXPIRED },
        });
        throw new ConflictError('Delivery offer has expired', 'OFFER_EXPIRED');
      }

      // Verify rider online and capacity
      if (!rider.isOnline) {
        throw new ConflictError('Rider must be online to accept offers', 'RIDER_OFFLINE');
      }
      if (rider.activeOrderCount >= rider.capacity) {
        throw new ConflictError(
          'Rider has reached maximum active order capacity',
          'RIDER_CAPACITY_EXCEEDED',
        );
      }

      // Perform atomic assignment
      await tx.order.update({
        where: { id: order.id },
        data: { assignedRiderId: riderId },
      });

      await tx.rider.update({
        where: { id: riderId },
        data: { activeOrderCount: { increment: 1 } },
      });

      await tx.deliveryOffer.update({
        where: { id: offerId },
        data: { status: OfferStatus.ACCEPTED },
      });

      // Cancel other pending offers for this order
      await tx.deliveryOffer.updateMany({
        where: {
          orderId: order.id,
          id: { not: offerId },
          status: OfferStatus.PENDING,
        },
        data: { status: OfferStatus.CANCELLED },
      });

      await tx.orderTimeline.create({
        data: {
          orderId: order.id,
          eventType: 'RIDER_ASSIGNED',
          actorId: actor.userId,
          actorRole: actor.role,
          message: `Rider ${riderId} accepted offer ${offerId} and was assigned to order`,
          metadata: { offerId, riderId },
        },
      });

      const restaurant = await tx.restaurant.findUnique({
        where: { id: order.restaurantId },
      });

      return {
        orderId: order.id,
        riderId,
        offerId,
        order,
        rider,
        restaurant,
      };
    });

    const eta = assignment.restaurant
      ? etaService.calculateETA({
          orderStatus: assignment.order.status,
          riderLat: assignment.rider.currentLatitude,
          riderLng: assignment.rider.currentLongitude,
          restaurantLat: assignment.restaurant.latitude,
          restaurantLng: assignment.restaurant.longitude,
          deliveryLat: assignment.order.deliveryLatitude,
          deliveryLng: assignment.order.deliveryLongitude,
          estimatedPrepMinutes: assignment.order.estimatedPrepMinutes,
        })
      : null;

    await publishOrderEvent(assignment.orderId, 'RIDER_ASSIGNED', {
      riderId: assignment.riderId,
      latitude: assignment.rider.currentLatitude,
      longitude: assignment.rider.currentLongitude,
      eta,
    });

    logger.info(
      { orderId: assignment.orderId, riderId: assignment.riderId, offerId },
      'Delivery offer accepted',
    );

    return {
      accepted: true,
      offerId,
      orderId: assignment.orderId,
      riderId: assignment.riderId,
    };
  }

  async rejectOffer(riderId: string, offerId: string, actor: AuthUser) {
    if (actor.role !== UserRole.ADMIN && actor.riderId !== riderId) {
      throw new ForbiddenError('Riders can only reject their own offers');
    }

    const offer = await prisma.deliveryOffer.findUnique({ where: { id: offerId } });
    if (!offer) {
      throw new NotFoundError('Delivery offer not found');
    }
    if (offer.riderId !== riderId) {
      throw new ForbiddenError('This offer does not belong to you');
    }
    if (offer.status !== OfferStatus.PENDING) {
      throw new ConflictError(
        `Offer cannot be rejected in status ${offer.status}`,
        'OFFER_NOT_PENDING',
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.deliveryOffer.update({
        where: { id: offerId },
        data: { status: OfferStatus.REJECTED },
      });
      await tx.orderTimeline.create({
        data: {
          orderId: offer.orderId,
          eventType: 'DISPATCH_OFFER_REJECTED',
          actorId: actor.userId,
          actorRole: actor.role,
          message: `Rider ${riderId} rejected delivery offer ${offerId}`,
        },
      });
    });

    // Trigger next rider search asynchronously
    const queue = getDispatchQueue();
    await queue.add(
      'dispatch-order',
      {
        orderId: offer.orderId,
        attempt: 1,
        radiusKm: env.INITIAL_DISPATCH_RADIUS_KM,
      },
      {
        jobId: `redispatch-rejected-${offerId}-${Date.now()}`,
      },
    );

    logger.info({ offerId, riderId, orderId: offer.orderId }, 'Delivery offer rejected');
    return { rejected: true, offerId, orderId: offer.orderId };
  }

  async getRiderOffers(riderId: string, actor: AuthUser) {
    if (actor.role !== UserRole.ADMIN && actor.riderId !== riderId) {
      throw new ForbiddenError('Riders can only view their own offers');
    }

    const now = new Date();
    const pendingOffers = await prisma.deliveryOffer.findMany({
      where: {
        riderId,
        status: OfferStatus.PENDING,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        orderId: true,
      },
    });

    return {
      offers: pendingOffers.map((o) => ({
        offer_id: o.id,
        order_id: o.orderId,
      })),
    };
  }
}

export const dispatchService = new DispatchService();
