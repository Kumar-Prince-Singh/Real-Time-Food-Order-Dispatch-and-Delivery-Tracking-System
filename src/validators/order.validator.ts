import { OrderStatus } from '@prisma/client';
import { z } from 'zod';

export const orderIdParamsSchema = z.object({
  id: z.string().uuid('Invalid order ID format'),
});

export const createOrderSchema = z.object({
  restaurantId: z.string().uuid('Invalid restaurant ID'),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(150),
        quantity: z.number().int().positive().max(100),
        unitPrice: z.number().int().positive(),
      }),
    )
    .min(1, 'Order must contain at least one item'),
  deliveryLatitude: z.number().min(-90).max(90),
  deliveryLongitude: z.number().min(-180).max(180),
});

export const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  reason: z.string().max(300).optional(),
});
