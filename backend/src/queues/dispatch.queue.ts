import { Queue } from 'bullmq';
import { createBullMQConnection } from '../config/redis';

export const DISPATCH_QUEUE_NAME = 'dispatch-orders';
export const OFFER_TIMEOUT_QUEUE_NAME = 'offer-timeouts';

export interface DispatchOrderJobData {
  orderId: string;
  attempt: number;
  radiusKm: number;
}

export interface ExpireOfferJobData {
  offerId: string;
  orderId: string;
  riderId: string;
}

let dispatchQueueInstance: Queue<DispatchOrderJobData> | null = null;
let offerTimeoutQueueInstance: Queue<ExpireOfferJobData> | null = null;

export function getDispatchQueue(): Queue<DispatchOrderJobData> {
  if (!dispatchQueueInstance) {
    dispatchQueueInstance = new Queue<DispatchOrderJobData>(DISPATCH_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }
  return dispatchQueueInstance;
}

export function getOfferTimeoutQueue(): Queue<ExpireOfferJobData> {
  if (!offerTimeoutQueueInstance) {
    offerTimeoutQueueInstance = new Queue<ExpireOfferJobData>(OFFER_TIMEOUT_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }
  return offerTimeoutQueueInstance;
}

export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    dispatchQueueInstance?.close(),
    offerTimeoutQueueInstance?.close(),
  ]);
  dispatchQueueInstance = null;
  offerTimeoutQueueInstance = null;
}
