import { Worker } from 'bullmq';
import { logger } from '../config/logger';
import { prisma } from '../config/prisma';
import { closeRedisConnections, createBullMQConnection } from '../config/redis';
import {
  DISPATCH_QUEUE_NAME,
  DispatchOrderJobData,
  ExpireOfferJobData,
  OFFER_TIMEOUT_QUEUE_NAME,
  closeQueues,
} from '../queues/dispatch.queue';
import { dispatchService } from '../services/dispatch.service';
import { locationService } from '../services/location.service';
import { outboxService } from '../services/outbox.service';

export function startWorkers() {
  const dispatchWorker = new Worker<DispatchOrderJobData>(
    DISPATCH_QUEUE_NAME,
    async (job) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing dispatch job');
      return dispatchService.dispatchOrder(
        job.data.orderId,
        job.data.attempt,
        job.data.radiusKm,
      );
    },
    {
      connection: createBullMQConnection(),
      concurrency: 10,
    },
  );

  const timeoutWorker = new Worker<ExpireOfferJobData>(
    OFFER_TIMEOUT_QUEUE_NAME,
    async (job) => {
      logger.info({ jobId: job.id, data: job.data }, 'Processing offer expiration job');
      return dispatchService.expireOffer(job.data.offerId);
    },
    {
      connection: createBullMQConnection(),
      concurrency: 10,
    },
  );

  dispatchWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Dispatch worker job failed');
  });

  timeoutWorker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Offer timeout worker job failed');
  });

  // Periodic outbox poller & stale-rider offline detector
  const outboxTimer = setInterval(() => {
    outboxService.publishPendingEvents().catch((err) => {
      logger.error({ err }, 'Outbox poller error');
    });
  }, 5000);

  const staleRiderTimer = setInterval(() => {
    locationService.markStaleRidersOffline().catch((err) => {
      logger.error({ err }, 'Stale rider sweep error');
    });
  }, 15000);

  return {
    dispatchWorker,
    timeoutWorker,
    stop: async () => {
      clearInterval(outboxTimer);
      clearInterval(staleRiderTimer);
      await Promise.allSettled([dispatchWorker.close(), timeoutWorker.close()]);
    },
  };
}

if (require.main === module) {
  logger.info('Starting Tomato Live background workers...');
  const workers = startWorkers();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down worker process');
    await workers.stop();
    await closeQueues();
    await closeRedisConnections();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
