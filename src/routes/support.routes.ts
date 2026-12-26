import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { supportController } from '../controllers/support.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { supportRateLimiter } from '../middlewares/rateLimiter';
import { validate } from '../middlewares/validate';

const askSupportSchema = z.object({
  order_id: z.string().uuid('Invalid order_id format'),
  question: z.string().min(2).max(500),
});

const router = Router();

router.post(
  '/ask',
  authenticate,
  authorize(UserRole.CUSTOMER, UserRole.ADMIN),
  supportRateLimiter,
  validate({ body: askSupportSchema }),
  supportController.ask.bind(supportController),
);

export default router;
