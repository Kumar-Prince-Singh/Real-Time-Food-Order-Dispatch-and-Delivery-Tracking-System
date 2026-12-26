import crypto from 'crypto';
import { OfferStatus, OrderStatus, OutboxStatus, Prisma, UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { logger } from '../config/logger';
import { publishOrderEvent } from '../events/pubsub';
import { etaService } from './eta.service';
import { outboxService } from './outbox.service';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../utils/errors';
import { AuthUser } from '../types/express';

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PAYMENT_PENDING]: [OrderStatus.CANCELLED],
  [OrderStatus.PLACED]: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  [OrderStatus.ACCEPTED]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.PICKED_UP, OrderStatus.CANCELLED],
  [OrderStatus.PICKED_UP]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

interface CreateOrderInput {
  restaurantId: string;
  items: Array<{
    name: string;
    quantity: number;
    unitPrice: number;
  }>;
  deliveryLatitude: number;
  deliveryLongitude: number;
}

function hashOrderRequest(input: CreateOrderInput): string {
  const canonical = JSON.stringify({
    restaurantId: input.restaurantId,
    items: input.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
    deliveryLatitude: input.deliveryLatitude,
    deliveryLongitude: input.deliveryLongitude,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OrderService {
  async createOrder(
    customerId: string,
    idempotencyKey: string,
    input: CreateOrderInput,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new BadRequestError('Idempotency-Key header is required');
    }

    const requestHash = hashOrderRequest(input);

    // Fast-path check for existing idempotency record
    const existing = await prisma.idempotencyRecord.findUnique({
      where: { customerId_key: { customerId, key: idempotencyKey } },
    });

    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new ConflictError(
          'Idempotency-Key already used with a different request payload',
          'IDEMPOTENCY_CONFLICT',
        );
      }
      if (existing.responseBody && existing.responseStatus) {
        return {
          statusCode: existing.responseStatus,
          body: existing.responseBody as Record<string, unknown>,
        };
      }
    }

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: input.restaurantId },
    });
    if (!restaurant) {
      throw new NotFoundError('Restaurant not found');
    }

    const total = input.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    );

    try {
      const result = await prisma.$transaction(async (tx) => {
        // Reserve idempotency slot first; unique constraint prevents concurrent duplicates
        const idemRecord = await tx.idempotencyRecord.create({
          data: {
            customerId,
            key: idempotencyKey,
            requestHash,
          },
        });

        const order = await tx.order.create({
          data: {
            customerId,
            restaurantId: input.restaurantId,
            status: OrderStatus.PAYMENT_PENDING,
            total,
            deliveryLatitude: input.deliveryLatitude,
            deliveryLongitude: input.deliveryLongitude,
            estimatedPrepMinutes: restaurant.avgPrepTimeMinutes,
            items: {
              create: input.items.map((item) => ({
                name: item.name,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                totalPrice: item.quantity * item.unitPrice,
              })),
            },
            payment: {
              create: {
                amount: total,
                status: 'PENDING',
              },
            },
            timeline: {
              create: {
                eventType: 'ORDER_CREATED',
                toStatus: OrderStatus.PAYMENT_PENDING,
                actorId: customerId,
                actorRole: UserRole.CUSTOMER,
                message: 'Order created and awaiting payment verification',
              },
            },
          },
          include: {
            items: true,
            payment: true,
          },
        });

        const responseBody = {
          id: order.id,
          status: order.status,
          total: order.total,
          customerId: order.customerId,
          restaurantId: order.restaurantId,
          deliveryLatitude: order.deliveryLatitude,
          deliveryLongitude: order.deliveryLongitude,
          items: order.items,
          paymentStatus: order.payment?.status ?? 'PENDING',
          createdAt: order.createdAt.toISOString(),
        };

        await tx.idempotencyRecord.update({
          where: { id: idemRecord.id },
          data: {
            orderId: order.id,
            responseStatus: 201,
            responseBody: responseBody as Prisma.InputJsonValue,
          },
        });

        return { statusCode: 201, body: responseBody };
      });

      return result;
    } catch (err) {
      // Handle race condition where two concurrent requests hit the unique constraint
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        for (let attempt = 0; attempt < 15; attempt++) {
          const record = await prisma.idempotencyRecord.findUnique({
            where: { customerId_key: { customerId, key: idempotencyKey } },
          });
          if (record) {
            if (record.requestHash !== requestHash) {
              throw new ConflictError(
                'Idempotency-Key already used with a different request payload',
                'IDEMPOTENCY_CONFLICT',
              );
            }
            if (record.responseBody && record.responseStatus) {
              return {
                statusCode: record.responseStatus,
                body: record.responseBody as Record<string, unknown>,
              };
            }
          }
          await sleep(50);
        }
      }
      throw err;
    }
  }

  async updateOrderStatus(
    orderId: string,
    targetStatus: OrderStatus,
    actor: AuthUser,
    reason?: string,
  ) {
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: OrderStatus;
          customerId: string;
          restaurantId: string;
          assignedRiderId: string | null;
          capacityReleased: boolean;
        }>
      >`
        SELECT id, status, "customerId", "restaurantId", "assignedRiderId", "capacityReleased"
        FROM "Order"
        WHERE id = ${orderId}
        FOR UPDATE
      `;

      const current = lockedRows[0];
      if (!current) {
        throw new NotFoundError('Order not found');
      }

      // Verify actor permissions before state transition check
      this.assertStatusActorPermission(current, targetStatus, actor);

      const allowedNext = ALLOWED_TRANSITIONS[current.status] ?? [];
      if (!allowedNext.includes(targetStatus)) {
        throw new ConflictError(
          `Invalid state transition from ${current.status} to ${targetStatus}`,
          'INVALID_STATE_TRANSITION',
        );
      }

      const updateData: Prisma.OrderUpdateInput = {
        status: targetStatus,
      };

      // Release rider capacity exactly once on terminal states (DELIVERED / CANCELLED)
      if (
        (targetStatus === OrderStatus.DELIVERED || targetStatus === OrderStatus.CANCELLED) &&
        current.assignedRiderId &&
        !current.capacityReleased
      ) {
        await tx.$executeRaw`
          UPDATE "Rider"
          SET "activeOrderCount" = GREATEST("activeOrderCount" - 1, 0),
              "updatedAt" = NOW()
          WHERE id = ${current.assignedRiderId}
        `;
        updateData.capacityReleased = true;
      }

      if (targetStatus === OrderStatus.CANCELLED) {
        await tx.deliveryOffer.updateMany({
          where: {
            orderId,
            status: OfferStatus.PENDING,
          },
          data: { status: OfferStatus.CANCELLED },
        });
      }

      const order = await tx.order.update({
        where: { id: orderId },
        data: updateData,
        include: {
          restaurant: true,
          assignedRider: {
            include: { user: { select: { name: true } } },
          },
        },
      });

      await tx.orderTimeline.create({
        data: {
          orderId,
          eventType: `ORDER_${targetStatus}`,
          fromStatus: current.status,
          toStatus: targetStatus,
          actorId: actor.userId,
          actorRole: actor.role,
          message: reason
            ? `Order transitioned from ${current.status} to ${targetStatus}: ${reason}`
            : `Order transitioned from ${current.status} to ${targetStatus}`,
        },
      });

      // Transactional outbox: guarantee dispatch job creation when order becomes READY
      if (targetStatus === OrderStatus.READY) {
        await tx.outboxEvent.create({
          data: {
            aggregateType: 'Order',
            aggregateId: orderId,
            eventType: 'ORDER_READY_FOR_DISPATCH',
            payload: { orderId },
            status: OutboxStatus.PENDING,
          },
        });
      }

      return order;
    });

    // Trigger asynchronous outbox publishing outside the HTTP transaction
    if (targetStatus === OrderStatus.READY) {
      setImmediate(() => {
        outboxService.publishPendingEvents().catch((err) => {
          logger.error({ err, orderId }, 'Async outbox publish error');
        });
      });
    }

    const eta = etaService.calculateETA({
      orderStatus: updatedOrder.status,
      riderLat: updatedOrder.assignedRider?.currentLatitude,
      riderLng: updatedOrder.assignedRider?.currentLongitude,
      restaurantLat: updatedOrder.restaurant.latitude,
      restaurantLng: updatedOrder.restaurant.longitude,
      deliveryLat: updatedOrder.deliveryLatitude,
      deliveryLng: updatedOrder.deliveryLongitude,
      estimatedPrepMinutes: updatedOrder.estimatedPrepMinutes,
    });

    const eventType =
      targetStatus === OrderStatus.PICKED_UP
        ? 'ORDER_PICKED_UP'
        : targetStatus === OrderStatus.DELIVERED
          ? 'ORDER_DELIVERED'
          : targetStatus === OrderStatus.CANCELLED
            ? 'ORDER_CANCELLED'
            : 'ORDER_STATUS_CHANGED';

    await publishOrderEvent(orderId, eventType, {
      status: updatedOrder.status,
      assignedRiderId: updatedOrder.assignedRiderId,
      eta,
    });

    return {
      id: updatedOrder.id,
      status: updatedOrder.status,
      total: updatedOrder.total,
      assignedRiderId: updatedOrder.assignedRiderId,
      updatedAt: updatedOrder.updatedAt,
    };
  }

  private assertStatusActorPermission(
    order: {
      status: OrderStatus;
      customerId: string;
      restaurantId: string;
      assignedRiderId: string | null;
    },
    targetStatus: OrderStatus,
    actor: AuthUser,
  ): void {
    if (actor.role === UserRole.ADMIN) {
      return;
    }

    if (targetStatus === OrderStatus.ACCEPTED || targetStatus === OrderStatus.READY) {
      if (actor.role !== UserRole.RESTAURANT || actor.restaurantId !== order.restaurantId) {
        throw new ForbiddenError('Only the owning restaurant can accept or mark this order ready');
      }
      return;
    }

    if (targetStatus === OrderStatus.PICKED_UP || targetStatus === OrderStatus.DELIVERED) {
      if (actor.role !== UserRole.RIDER || actor.riderId !== order.assignedRiderId) {
        throw new ForbiddenError('Only the assigned rider can update pickup or delivery status');
      }
      return;
    }

    if (targetStatus === OrderStatus.CANCELLED) {
      if (actor.role === UserRole.CUSTOMER && actor.customerId === order.customerId) {
        if (
          order.status !== OrderStatus.PAYMENT_PENDING &&
          order.status !== OrderStatus.PLACED
        ) {
          throw new ConflictError(
            'Customers can only cancel orders before restaurant acceptance',
            'INVALID_STATE_TRANSITION',
          );
        }
        return;
      }
      if (actor.role === UserRole.RESTAURANT && actor.restaurantId === order.restaurantId) {
        if (
          order.status !== OrderStatus.PLACED &&
          order.status !== OrderStatus.ACCEPTED &&
          !(order.status === OrderStatus.READY && !order.assignedRiderId)
        ) {
          throw new ConflictError(
            'Restaurant cannot cancel an order after rider assignment or pickup',
            'INVALID_STATE_TRANSITION',
          );
        }
        return;
      }
      throw new ForbiddenError('You do not have permission to cancel this order');
    }

    throw new ForbiddenError('You do not have permission to perform this status transition');
  }

  async getOrderById(orderId: string, actor: AuthUser) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        payment: true,
        restaurant: {
          select: {
            id: true,
            name: true,
            address: true,
            latitude: true,
            longitude: true,
          },
        },
        assignedRider: {
          select: {
            id: true,
            currentLatitude: true,
            currentLongitude: true,
            lastLocationUpdate: true,
            user: { select: { name: true } },
          },
        },
        timeline: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) {
      throw new NotFoundError('Order not found');
    }

    if (actor.role === UserRole.CUSTOMER && actor.customerId !== order.customerId) {
      throw new ForbiddenError('You can only access your own orders');
    }
    if (actor.role === UserRole.RESTAURANT && actor.restaurantId !== order.restaurantId) {
      throw new ForbiddenError('You can only access your own restaurant orders');
    }
    if (actor.role === UserRole.RIDER && actor.riderId !== order.assignedRiderId) {
      const hasOffer = await prisma.deliveryOffer.findFirst({
        where: { orderId, riderId: actor.riderId },
      });
      if (!hasOffer) {
        throw new ForbiddenError('You can only access assigned or offered orders');
      }
    }

    const eta = etaService.calculateETA({
      orderStatus: order.status,
      riderLat: order.assignedRider?.currentLatitude,
      riderLng: order.assignedRider?.currentLongitude,
      restaurantLat: order.restaurant.latitude,
      restaurantLng: order.restaurant.longitude,
      deliveryLat: order.deliveryLatitude,
      deliveryLng: order.deliveryLongitude,
      estimatedPrepMinutes: order.estimatedPrepMinutes,
    });

    return {
      id: order.id,
      status: order.status,
      total: order.total,
      customerId: order.customerId,
      restaurantId: order.restaurantId,
      assignedRiderId: order.assignedRiderId,
      deliveryLatitude: order.deliveryLatitude,
      deliveryLongitude: order.deliveryLongitude,
      items: order.items,
      payment: order.payment,
      restaurant: order.restaurant,
      rider: order.assignedRider
        ? {
            id: order.assignedRider.id,
            name: order.assignedRider.user.name,
            latitude: order.assignedRider.currentLatitude,
            longitude: order.assignedRider.currentLongitude,
            lastLocationUpdate: order.assignedRider.lastLocationUpdate,
          }
        : null,
      eta,
      timeline: order.timeline,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }

  async listOrders(actor: AuthUser) {
    const where: Prisma.OrderWhereInput =
      actor.role === UserRole.CUSTOMER
        ? { customerId: actor.customerId }
        : actor.role === UserRole.RESTAURANT
          ? { restaurantId: actor.restaurantId }
          : actor.role === UserRole.RIDER
            ? { assignedRiderId: actor.riderId }
            : {};

    const orders = await prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        items: true,
        restaurant: { select: { id: true, name: true, latitude: true, longitude: true } },
      },
    });

    return { orders };
  }
}

export const orderService = new OrderService();
