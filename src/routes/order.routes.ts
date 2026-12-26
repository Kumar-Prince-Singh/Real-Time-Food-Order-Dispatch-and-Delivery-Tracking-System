import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { orderController } from '../controllers/order.controller';
import { trackingController } from '../controllers/tracking.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { orderRateLimiter } from '../middlewares/rateLimiter';
import { validate } from '../middlewares/validate';
import {
  createOrderSchema,
  orderIdParamsSchema,
  updateOrderStatusSchema,
} from '../validators/order.validator';

const router = Router();

router.get(
  '/',
  authenticate,
  orderController.listOrders.bind(orderController),
);

router.post(
  '/',
  authenticate,
  authorize(UserRole.CUSTOMER),
  orderRateLimiter,
  validate({ body: createOrderSchema }),
  orderController.createOrder.bind(orderController),
);

router.get(
  '/:id',
  authenticate,
  validate({ params: orderIdParamsSchema }),
  orderController.getOrderById.bind(orderController),
);

router.post(
  '/:id/status',
  authenticate,
  authorize(UserRole.RESTAURANT, UserRole.RIDER, UserRole.CUSTOMER, UserRole.ADMIN),
  validate({ params: orderIdParamsSchema, body: updateOrderStatusSchema }),
  orderController.updateOrderStatus.bind(orderController),
);

router.get(
  '/:id/track',
  authenticate,
  authorize(UserRole.CUSTOMER, UserRole.ADMIN),
  validate({ params: orderIdParamsSchema }),
  trackingController.trackOrder.bind(trackingController),
);

export default router;
