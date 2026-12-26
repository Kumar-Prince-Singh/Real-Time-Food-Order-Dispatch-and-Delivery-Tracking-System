import { z } from 'zod';

export const riderIdParamsSchema = z.object({
  id: z.string().uuid('Invalid rider ID format'),
});

export const riderOfferParamsSchema = z.object({
  id: z.string().uuid('Invalid rider ID format'),
  offerId: z.string().uuid('Invalid offer ID format'),
});

export const updateLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timestamp: z.union([z.string().datetime(), z.number().int().positive()]).optional(),
  isOnline: z.boolean().optional(),
});
