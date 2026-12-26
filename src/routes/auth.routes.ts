import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authController } from '../controllers/auth.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { authRateLimiter } from '../middlewares/rateLimiter';
import { validate } from '../middlewares/validate';
import {
  loginSchema,
  registerCustomerSchema,
  registerRestaurantSchema,
  registerRiderSchema,
} from '../validators/auth.validator';

const router = Router();

router.post(
  '/register/customer',
  authRateLimiter,
  validate({ body: registerCustomerSchema }),
  authController.registerCustomer.bind(authController),
);

router.post(
  '/register/restaurant',
  authRateLimiter,
  validate({ body: registerRestaurantSchema }),
  authController.registerRestaurant.bind(authController),
);

router.post(
  '/register/rider',
  authRateLimiter,
  validate({ body: registerRiderSchema }),
  authController.registerRider.bind(authController),
);

// Admin-managed account creation endpoints
router.post(
  '/admin/restaurants',
  authenticate,
  authorize(UserRole.ADMIN),
  validate({ body: registerRestaurantSchema }),
  authController.registerRestaurant.bind(authController),
);

router.post(
  '/admin/riders',
  authenticate,
  authorize(UserRole.ADMIN),
  validate({ body: registerRiderSchema }),
  authController.registerRider.bind(authController),
);

router.post(
  '/login',
  authRateLimiter,
  validate({ body: loginSchema }),
  authController.login.bind(authController),
);

export default router;
