import { Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { redisSub } from '../config/redis';
import { logger } from '../config/logger';
import { getOrderChannel } from '../events/pubsub';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { AuthUser } from '../types/express';
import { etaService } from './eta.service';
import { locationService } from './location.service';

type Listener = (message: string) => void;

export class TrackingService {
  private listeners = new Map<string, Set<Listener>>();
  private initialized = false;

  private async ensureSubscribed(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    if (redisSub.status === 'wait') {
      await redisSub.connect();
    }

    redisSub.on('message', (channel: string, message: string) => {
      const channelListeners = this.listeners.get(channel);
      if (!channelListeners) return;
      for (const listener of channelListeners) {
        listener(message);
      }
    });
  }

  private async addChannelListener(channel: string, listener: Listener): Promise<void> {
    await this.ensureSubscribed();
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await redisSub.subscribe(channel);
    }
    set.add(listener);
  }

  private async removeChannelListener(channel: string, listener: Listener): Promise<void> {
    const set = this.listeners.get(channel);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      this.listeners.delete(channel);
      if (redisSub.status === 'ready') {
        await redisSub.unsubscribe(channel);
      }
    }
  }

  async streamOrderTracking(
    orderId: string,
    actor: AuthUser,
    req: Request,
    res: Response,
  ): Promise<void> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: {
          select: { id: true, name: true, latitude: true, longitude: true },
        },
      },
    });

    if (!order) {
      throw new NotFoundError('Order not found');
    }

    if (actor.role !== UserRole.ADMIN && actor.customerId !== order.customerId) {
      throw new ForbiddenError('You can only track your own orders');
    }

    let riderLocation: { latitude: number | null; longitude: number | null } | null = null;
    if (order.assignedRiderId) {
      const loc = await locationService.getRiderLatestLocation(order.assignedRiderId);
      riderLocation = { latitude: loc.latitude, longitude: loc.longitude };
    }

    const eta = etaService.calculateETA({
      orderStatus: order.status,
      riderLat: riderLocation?.latitude,
      riderLng: riderLocation?.longitude,
      restaurantLat: order.restaurant.latitude,
      restaurantLng: order.restaurant.longitude,
      deliveryLat: order.deliveryLatitude,
      deliveryLng: order.deliveryLongitude,
      estimatedPrepMinutes: order.estimatedPrepMinutes,
    });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (eventName: string, payload: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    // Initial state snapshot (no private customer or rider PII)
    writeEvent('snapshot', {
      orderId: order.id,
      status: order.status,
      assignedRiderId: order.assignedRiderId,
      riderLocation,
      eta,
      timestamp: new Date().toISOString(),
    });

    const channel = getOrderChannel(orderId);
    const onMessage: Listener = (rawMessage: string) => {
      try {
        const parsed = JSON.parse(rawMessage);
        writeEvent(parsed.type ?? 'update', parsed);
      } catch (err) {
        logger.warn({ err, orderId }, 'Failed to parse tracking pubsub message');
      }
    };

    await this.addChannelListener(channel, onMessage);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      }
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      this.removeChannelListener(channel, onMessage).catch((err) => {
        logger.warn({ err, orderId }, 'Error cleaning up tracking subscription');
      });
      if (!res.writableEnded) {
        res.end();
      }
    };

    req.on('close', cleanup);
  }
}

export const trackingService = new TrackingService();
