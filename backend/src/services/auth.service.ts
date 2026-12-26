import bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { ConflictError, UnauthorizedError } from '../utils/errors';
import { signJwtToken } from '../middlewares/auth';
import { AuthUser } from '../types/express';

const BCRYPT_ROUNDS = 10;

export class AuthService {
  async registerCustomer(input: {
    name: string;
    email: string;
    password: string;
    phone?: string;
    defaultLatitude?: number;
    defaultLongitude?: number;
  }) {
    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new ConflictError('Email is already registered', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        role: UserRole.CUSTOMER,
        customer: {
          create: {
            phone: input.phone,
            defaultLatitude: input.defaultLatitude,
            defaultLongitude: input.defaultLongitude,
          },
        },
      },
      include: { customer: true },
    });

    const payload: AuthUser = {
      userId: user.id,
      email: user.email,
      role: user.role,
      customerId: user.customer!.id,
    };

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        customerId: user.customer!.id,
      },
      token: signJwtToken(payload),
    };
  }

  async registerRestaurant(input: {
    name: string;
    email: string;
    password: string;
    restaurantName: string;
    address: string;
    latitude: number;
    longitude: number;
    avgPrepTimeMinutes?: number;
  }) {
    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new ConflictError('Email is already registered', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        role: UserRole.RESTAURANT,
        restaurant: {
          create: {
            name: input.restaurantName,
            address: input.address,
            latitude: input.latitude,
            longitude: input.longitude,
            avgPrepTimeMinutes: input.avgPrepTimeMinutes ?? 15,
          },
        },
      },
      include: { restaurant: true },
    });

    const payload: AuthUser = {
      userId: user.id,
      email: user.email,
      role: user.role,
      restaurantId: user.restaurant!.id,
    };

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        restaurantId: user.restaurant!.id,
      },
      token: signJwtToken(payload),
    };
  }

  async registerRider(input: {
    name: string;
    email: string;
    password: string;
    capacity?: number;
  }) {
    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new ConflictError('Email is already registered', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        role: UserRole.RIDER,
        rider: {
          create: {
            capacity: input.capacity ?? 1,
            isOnline: false,
          },
        },
      },
      include: { rider: true },
    });

    const payload: AuthUser = {
      userId: user.id,
      email: user.email,
      role: user.role,
      riderId: user.rider!.id,
    };

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        riderId: user.rider!.id,
      },
      token: signJwtToken(payload),
    };
  }

  async login(input: { email: string; password: string }) {
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      include: {
        customer: true,
        restaurant: true,
        rider: true,
      },
    });

    if (!user) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const valid = await bcrypt.compare(input.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    const payload: AuthUser = {
      userId: user.id,
      email: user.email,
      role: user.role,
      customerId: user.customer?.id,
      restaurantId: user.restaurant?.id,
      riderId: user.rider?.id,
    };

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        customerId: user.customer?.id,
        restaurantId: user.restaurant?.id,
        riderId: user.rider?.id,
      },
      token: signJwtToken(payload),
    };
  }
}

export const authService = new AuthService();
