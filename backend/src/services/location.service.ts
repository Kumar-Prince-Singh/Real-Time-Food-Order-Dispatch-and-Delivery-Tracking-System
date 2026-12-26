import { OrderStatus } from '@prisma/client';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import { publishOrderEvent } from '../events/pubsub';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { AuthUser } from '../types/express';
import { etaService } from './eta.service';

export const RIDERS_GEO_KEY = 'riders:locations';
const RIDER_META_PREFIX = 'rider:meta:';

export class LocationService {
  private async ensureRedisConnected(): Promise<void> {
    if (redis.status === 'wait') {
      await redis.connect();
    }
  }

  async updateRiderLocation(
    riderId: string,
    input: {
      latitude: number;
      longitude: number;
      timestamp?: string | number;
      isOnline?: boolean;
    },
    actor: AuthUser,
  ) {
    if (actor.role !== 'ADMIN' && actor.riderId !== riderId) {
      throw new ForbiddenError('Riders can only update their own location');
    }

    const rider = await prisma.rider.findUnique({ where: { id: riderId } });
    if (!rider) {
      throw new NotFoundError('Rider not found');
    }

    const nowMs = Date.now();
    const updateMs =
      input.timestamp !== undefined
        ? typeof input.timestamp === 'number'
          ? input.timestamp
          : new Date(input.timestamp).getTime()
        : nowMs;

    if (!Number.isFinite(updateMs)) {
      throw new ConflictError('Invalid location timestamp', 'INVALID_TIMESTAMP');
    }

    await this.ensureRedisConnected();

    const metaKey = `${RIDER_META_PREFIX}${riderId}`;
    const existingMeta = await redis.hgetall(metaKey);
    const lastUpdateMs = existingMeta.lastUpdateMs ? Number(existingMeta.lastUpdateMs) : 0;

    if (lastUpdateMs > 0 && updateMs < lastUpdateMs) {
      throw new ConflictError('Outdated location update rejected', 'STALE_LOCATION_UPDATE');
    }

    // Reject updates that are already older than the offline threshold
    if (nowMs - updateMs > env.RIDER_OFFLINE_SECONDS * 1000) {
      throw new ConflictError('Location timestamp is too old', 'STALE_LOCATION_UPDATE');
    }

    const online = input.isOnline ?? true;

    if (online) {
      await redis.geoadd(RIDERS_GEO_KEY, input.longitude, input.latitude, riderId);
    } else {
      await redis.zrem(RIDERS_GEO_KEY, riderId);
    }

    await redis.hset(metaKey, {
      lat: String(input.latitude),
      lng: String(input.longitude),
      lastUpdateMs: String(updateMs),
      isOnline: String(online),
    });
    // Set TTL slightly longer than offline threshold so stale metadata cleans up
    await redis.expire(metaKey, env.RIDER_OFFLINE_SECONDS * 3);

    // Sync to PostgreSQL only on online status change or every 30s to avoid write amplification
    const dbLastMs = rider.lastLocationUpdate ? rider.lastLocationUpdate.getTime() : 0;
    if (rider.isOnline !== online || nowMs - dbLastMs >= 30_000) {
      await prisma.rider.update({
        where: { id: riderId },
        data: {
          currentLatitude: input.latitude,
          currentLongitude: input.longitude,
          isOnline: online,
          lastLocationUpdate: new Date(updateMs),
        },
      });
    }

    // Broadcast live location & updated ETA to active orders assigned to this rider
    const activeOrders = await prisma.order.findMany({
      where: {
        assignedRiderId: riderId,
        status: { in: [OrderStatus.READY, OrderStatus.PICKED_UP] },
      },
      include: {
        restaurant: true,
      },
    });

    for (const order of activeOrders) {
      const eta = etaService.calculateETA({
        orderStatus: order.status,
        riderLat: input.latitude,
        riderLng: input.longitude,
        restaurantLat: order.restaurant.latitude,
        restaurantLng: order.restaurant.longitude,
        deliveryLat: order.deliveryLatitude,
        deliveryLng: order.deliveryLongitude,
        estimatedPrepMinutes: order.estimatedPrepMinutes,
      });

      await publishOrderEvent(order.id, 'RIDER_LOCATION_UPDATED', {
        riderId,
        latitude: input.latitude,
        longitude: input.longitude,
        updatedAt: new Date(updateMs).toISOString(),
        eta,
      });
    }

    return {
      riderId,
      latitude: input.latitude,
      longitude: input.longitude,
      isOnline: online,
      lastLocationUpdate: new Date(updateMs).toISOString(),
    };
  }

  async findNearbyRiderIds(
    latitude: number,
    longitude: number,
    radiusKm: number,
  ): Promise<Array<{ riderId: string; distanceKm: number }>> {
    await this.ensureRedisConnected();

    const results = (await redis.geosearch(
      RIDERS_GEO_KEY,
      'FROMLONLAT',
      longitude,
      latitude,
      'BYRADIUS',
      radiusKm,
      'km',
      'WITHDIST',
      'ASC',
      'COUNT',
      50,
    )) as Array<[string, string]>;

    const nowMs = Date.now();
    const freshnessCutoffMs = nowMs - env.RIDER_OFFLINE_SECONDS * 1000;
    const freshCandidates: Array<{ riderId: string; distanceKm: number }> = [];

    for (const [riderId, distStr] of results) {
      const meta = await redis.hgetall(`${RIDER_META_PREFIX}${riderId}`);
      const lastUpdateMs = meta.lastUpdateMs ? Number(meta.lastUpdateMs) : 0;
      const isOnline = meta.isOnline === 'true';

      if (isOnline && lastUpdateMs >= freshnessCutoffMs) {
        freshCandidates.push({
          riderId,
          distanceKm: Number(distStr),
        });
      }
    }

    return freshCandidates;
  }

  async getRiderLatestLocation(riderId: string): Promise<{
    latitude: number | null;
    longitude: number | null;
    lastLocationUpdate: Date | null;
    isFresh: boolean;
  }> {
    await this.ensureRedisConnected();
    const meta = await redis.hgetall(`${RIDER_META_PREFIX}${riderId}`);
    if (meta.lat && meta.lng && meta.lastUpdateMs) {
      const lastUpdateMs = Number(meta.lastUpdateMs);
      const isFresh = Date.now() - lastUpdateMs <= env.RIDER_OFFLINE_SECONDS * 1000;
      return {
        latitude: Number(meta.lat),
        longitude: Number(meta.lng),
        lastLocationUpdate: new Date(lastUpdateMs),
        isFresh,
      };
    }

    const rider = await prisma.rider.findUnique({ where: { id: riderId } });
    if (!rider) {
      return { latitude: null, longitude: null, lastLocationUpdate: null, isFresh: false };
    }

    const isFresh =
      rider.lastLocationUpdate !== null &&
      Date.now() - rider.lastLocationUpdate.getTime() <= env.RIDER_OFFLINE_SECONDS * 1000;

    return {
      latitude: rider.currentLatitude,
      longitude: rider.currentLongitude,
      lastLocationUpdate: rider.lastLocationUpdate,
      isFresh,
    };
  }

  async markStaleRidersOffline(): Promise<number> {
    const cutoff = new Date(Date.now() - env.RIDER_OFFLINE_SECONDS * 1000);
    const staleRiders = await prisma.rider.findMany({
      where: {
        isOnline: true,
        OR: [{ lastLocationUpdate: null }, { lastLocationUpdate: { lt: cutoff } }],
      },
      select: { id: true },
    });

    if (staleRiders.length === 0) return 0;

    await this.ensureRedisConnected();
    const ids = staleRiders.map((r) => r.id);

    // Also verify Redis metadata before marking offline (since Redis has fresher pings)
    const trulyStaleIds: string[] = [];
    for (const id of ids) {
      const meta = await redis.hgetall(`${RIDER_META_PREFIX}${id}`);
      const lastUpdateMs = meta.lastUpdateMs ? Number(meta.lastUpdateMs) : 0;
      if (!lastUpdateMs || lastUpdateMs < cutoff.getTime()) {
        trulyStaleIds.push(id);
      }
    }

    if (trulyStaleIds.length === 0) return 0;

    await prisma.rider.updateMany({
      where: { id: { in: trulyStaleIds } },
      data: { isOnline: false },
    });

    await redis.zrem(RIDERS_GEO_KEY, ...trulyStaleIds);
    logger.info({ count: trulyStaleIds.length }, 'Marked stale riders offline');
    return trulyStaleIds.length;
  }
}

export const locationService = new LocationService();
