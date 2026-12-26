import { z } from 'zod';

export const registerCustomerSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  phone: z.string().min(7).max(20).optional(),
  defaultLatitude: z.number().min(-90).max(90).optional(),
  defaultLongitude: z.number().min(-180).max(180).optional(),
});

export const registerRestaurantSchema = z.object({
  name: z.string().min(2).max(150),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  restaurantName: z.string().min(2).max(150),
  address: z.string().min(3).max(255),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  avgPrepTimeMinutes: z.number().int().min(1).max(120).optional(),
});

export const registerRiderSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  capacity: z.number().int().min(1).max(10).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
