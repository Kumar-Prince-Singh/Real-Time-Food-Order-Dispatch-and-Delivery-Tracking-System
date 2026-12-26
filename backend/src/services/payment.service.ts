import crypto from 'crypto';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { logger } from '../config/logger';
import { publishOrderEvent } from '../events/pubsub';
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors';

export const webhookPayloadSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({
    order_id: z.string().min(1),
    amount: z.number().int().nonnegative(),
  }),
});

export class PaymentService {
  verifySignature(signatureHeader: string | undefined, rawBody: Buffer | undefined): void {
    if (!signatureHeader) {
      throw new UnauthorizedError('Missing X-Signature header');
    }
    if (!rawBody) {
      throw new BadRequestError('Missing raw request body');
    }

    const parts = signatureHeader.split(',').reduce<Record<string, string>>((acc, part) => {
      const [k, v] = part.trim().split('=');
      if (k && v) acc[k] = v;
      return acc;
    }, {});

    const timestampStr = parts.t;
    const signatureHex = parts.v1;

    if (!timestampStr || !signatureHex) {
      throw new UnauthorizedError('Invalid X-Signature format');
    }

    const timestampSec = Number(timestampStr);
    if (!Number.isFinite(timestampSec)) {
      throw new UnauthorizedError('Invalid signature timestamp');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - timestampSec) > env.WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
      logger.warn({ timestampSec, nowSec }, 'Webhook rejected: timestamp outside tolerance');
      throw new UnauthorizedError('Webhook timestamp expired or outside tolerance');
    }

    const signedPayload = `${timestampStr}.${rawBody.toString('utf8')}`;
    const expectedHex = crypto
      .createHmac('sha256', env.WEBHOOK_SECRET)
      .update(signedPayload)
      .digest('hex');

    const providedBuf = Buffer.from(signatureHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');

    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      logger.warn('Webhook rejected: HMAC signature mismatch');
      throw new UnauthorizedError('Invalid webhook signature');
    }
  }

  async handleWebhook(
    signatureHeader: string | undefined,
    rawBody: Buffer | undefined,
    body: unknown,
  ) {
    this.verifySignature(signatureHeader, rawBody);

    const parsed = webhookPayloadSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestError('Invalid webhook payload', parsed.error.flatten());
    }

    const event = parsed.data;
    const orderId = event.data.order_id;

    // Fast-path idempotency check
    const existingEvent = await prisma.webhookEvent.findUnique({
      where: { eventId: event.id },
    });
    if (existingEvent) {
      return { received: true, deduplicated: true, eventId: event.id };
    }

    try {
      const outcome = await prisma.$transaction(async (tx) => {
        await tx.webhookEvent.create({
          data: {
            eventId: event.id,
            eventType: event.type,
            payload: event as unknown as Prisma.InputJsonValue,
          },
        });

        const lockedOrders = await tx.$queryRaw<
          Array<{ id: string; status: OrderStatus; total: number }>
        >`
          SELECT id, status, total
          FROM "Order"
          WHERE id = ${orderId}
          FOR UPDATE
        `;

        const order = lockedOrders[0];
        if (!order) {
          throw new NotFoundError('Order not found for payment webhook');
        }

        if (event.data.amount !== order.total) {
          throw new ConflictError(
            `Payment amount (${event.data.amount}) does not match order total (${order.total})`,
            'PAYMENT_AMOUNT_MISMATCH',
          );
        }

        if (event.type === 'payment.succeeded') {
          if (order.status !== OrderStatus.PAYMENT_PENDING) {
            // Order already moved past payment pending
            return { updated: false, status: order.status };
          }

          await tx.payment.update({
            where: { orderId },
            data: {
              status: PaymentStatus.SUCCEEDED,
              providerReference: event.id,
            },
          });

          await tx.order.update({
            where: { id: orderId },
            data: { status: OrderStatus.PLACED },
          });

          await tx.orderTimeline.createMany({
            data: [
              {
                orderId,
                eventType: 'PAYMENT_SUCCEEDED',
                fromStatus: OrderStatus.PAYMENT_PENDING,
                toStatus: OrderStatus.PAYMENT_PENDING,
                message: `Payment verified via webhook (${event.id})`,
              },
              {
                orderId,
                eventType: 'ORDER_PLACED',
                fromStatus: OrderStatus.PAYMENT_PENDING,
                toStatus: OrderStatus.PLACED,
                message: 'Order placed after successful payment verification',
              },
            ],
          });

          return { updated: true, status: OrderStatus.PLACED };
        } else {
          await tx.payment.update({
            where: { orderId },
            data: {
              status: PaymentStatus.FAILED,
              providerReference: event.id,
            },
          });

          await tx.orderTimeline.create({
            data: {
              orderId,
              eventType: 'PAYMENT_FAILED',
              fromStatus: order.status,
              toStatus: order.status,
              message: `Payment failed via webhook (${event.id})`,
            },
          });

          return { updated: false, status: order.status };
        }
      });

      if (outcome.updated) {
        await publishOrderEvent(orderId, 'ORDER_STATUS_CHANGED', {
          status: outcome.status,
        });
      }

      return { received: true, deduplicated: false, eventId: event.id, status: outcome.status };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { received: true, deduplicated: true, eventId: event.id };
      }
      logger.error({ err, eventId: event.id, orderId }, 'Payment webhook processing failed');
      throw err;
    }
  }
}

export const paymentService = new PaymentService();
