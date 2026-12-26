import { redisPub } from '../config/redis';
import { logger } from '../config/logger';

export type OrderTrackingEventType =
  | 'ORDER_STATUS_CHANGED'
  | 'RIDER_ASSIGNED'
  | 'RIDER_LOCATION_UPDATED'
  | 'ETA_UPDATED'
  | 'ORDER_PICKED_UP'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED';

export interface OrderTrackingEvent {
  type: OrderTrackingEventType;
  orderId: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export function getOrderChannel(orderId: string): string {
  return `order:events:${orderId}`;
}

export async function publishOrderEvent(
  orderId: string,
  type: OrderTrackingEventType,
  data: Record<string, unknown>,
): Promise<void> {
  const event: OrderTrackingEvent = {
    type,
    orderId,
    timestamp: new Date().toISOString(),
    data,
  };

  try {
    if (redisPub.status === 'wait') {
      await redisPub.connect();
    }
    await redisPub.publish(getOrderChannel(orderId), JSON.stringify(event));
  } catch (err) {
    logger.warn({ err, orderId, type }, 'Failed to publish order tracking event to Redis');
  }
}
