import { OutboxStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { getDispatchQueue } from '../queues/dispatch.queue';

export class OutboxService {
  async publishPendingEvents(limit = 50): Promise<number> {
    const events = await prisma.outboxEvent.findMany({
      where: { status: OutboxStatus.PENDING },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    let publishedCount = 0;

    for (const event of events) {
      try {
        if (event.eventType === 'ORDER_READY_FOR_DISPATCH') {
          const payload = event.payload as { orderId: string };
          const queue = getDispatchQueue();
          await queue.add(
            'dispatch-order',
            {
              orderId: payload.orderId,
              attempt: 1,
              radiusKm: env.INITIAL_DISPATCH_RADIUS_KM,
            },
            {
              // Deterministic jobId per outbox event prevents duplicate enqueueing
              jobId: `dispatch-${payload.orderId}-${event.id}`,
            },
          );
        }

        await prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: OutboxStatus.PUBLISHED,
            publishedAt: new Date(),
          },
        });
        publishedCount += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown outbox publish error';
        logger.error({ err, outboxEventId: event.id }, 'Failed to publish outbox event');
        await prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            retryCount: { increment: 1 },
            lastError: message,
            ...(event.retryCount + 1 >= 10 ? { status: OutboxStatus.FAILED } : {}),
          },
        });
      }
    }

    return publishedCount;
  }
}

export const outboxService = new OutboxService();
