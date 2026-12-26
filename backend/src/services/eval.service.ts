import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import { signJwtToken } from '../middlewares/auth';
import { RIDERS_GEO_KEY } from './location.service';

interface ProvisionActorsInput {
  riders: number;
  restaurants: number;
  customers: number;
  near: {
    lat: number;
    lng: number;
  };
  rider_capacity?: number;
}

function jitterCoord(base: number, maxDeltaDeg = 0.01): number {
  return base + (Math.random() * 2 - 1) * maxDeltaDeg;
}

export class EvalService {
  async provisionActors(input: ProvisionActorsInput) {
    const batchId = crypto.randomBytes(4).toString('hex');
    const passwordHash = await bcrypt.hash('EvalPassword123!', 6);
    const riderCapacity = input.rider_capacity ?? 2;
    const now = new Date();
    const nowMs = now.getTime();

    if (redis.status === 'wait') {
      await redis.connect();
    }

    const riders: Array<{ id: string; token: string; capacity: number }> = [];
    const restaurants: Array<{ id: string; token: string }> = [];
    const customers: Array<{ id: string; token: string }> = [];

    for (let i = 0; i < input.riders; i++) {
      const lat = jitterCoord(input.near.lat, 0.008);
      const lng = jitterCoord(input.near.lng, 0.008);
      const email = `eval-rider-${batchId}-${i}@tomatolive.local`;

      const user = await prisma.user.create({
        data: {
          name: `Eval Rider ${batchId}-${i}`,
          email,
          passwordHash,
          role: UserRole.RIDER,
          rider: {
            create: {
              currentLatitude: lat,
              currentLongitude: lng,
              isOnline: true,
              lastLocationUpdate: now,
              capacity: riderCapacity,
              activeOrderCount: 0,
            },
          },
        },
        include: { rider: true },
      });

      const riderId = user.rider!.id;
      await redis.geoadd(RIDERS_GEO_KEY, lng, lat, riderId);
      await redis.hset(`rider:meta:${riderId}`, {
        lat: String(lat),
        lng: String(lng),
        lastUpdateMs: String(nowMs),
        isOnline: 'true',
      });

      const token = signJwtToken({
        userId: user.id,
        email: user.email,
        role: UserRole.RIDER,
        riderId,
      });

      riders.push({ id: riderId, token, capacity: riderCapacity });
    }

    for (let i = 0; i < input.restaurants; i++) {
      const lat = jitterCoord(input.near.lat, 0.005);
      const lng = jitterCoord(input.near.lng, 0.005);
      const email = `eval-restaurant-${batchId}-${i}@tomatolive.local`;

      const user = await prisma.user.create({
        data: {
          name: `Eval Restaurant ${batchId}-${i}`,
          email,
          passwordHash,
          role: UserRole.RESTAURANT,
          restaurant: {
            create: {
              name: `Eval Kitchen ${batchId}-${i}`,
              address: 'Eval Sector 17',
              latitude: lat,
              longitude: lng,
              isOpen: true,
              avgPrepTimeMinutes: 10,
            },
          },
        },
        include: { restaurant: true },
      });

      const restaurantId = user.restaurant!.id;
      const token = signJwtToken({
        userId: user.id,
        email: user.email,
        role: UserRole.RESTAURANT,
        restaurantId,
      });

      restaurants.push({ id: restaurantId, token });
    }

    for (let i = 0; i < input.customers; i++) {
      const email = `eval-customer-${batchId}-${i}@tomatolive.local`;

      const user = await prisma.user.create({
        data: {
          name: `Eval Customer ${batchId}-${i}`,
          email,
          passwordHash,
          role: UserRole.CUSTOMER,
          customer: {
            create: {
              defaultLatitude: jitterCoord(input.near.lat, 0.01),
              defaultLongitude: jitterCoord(input.near.lng, 0.01),
            },
          },
        },
        include: { customer: true },
      });

      const customerId = user.customer!.id;
      const token = signJwtToken({
        userId: user.id,
        email: user.email,
        role: UserRole.CUSTOMER,
        customerId,
      });

      customers.push({ id: customerId, token });
    }

    return { riders, restaurants, customers };
  }
}

export const evalService = new EvalService();
