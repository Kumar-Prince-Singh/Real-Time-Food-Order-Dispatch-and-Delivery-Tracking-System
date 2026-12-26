import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { riderController } from '../controllers/rider.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { locationRateLimiter } from '../middlewares/rateLimiter';
import { validate } from '../middlewares/validate';
import {
  riderIdParamsSchema,
  riderOfferParamsSchema,
  updateLocationSchema,
} from '../validators/rider.validator';

const router = Router();

router.post(
  '/:id/location',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  locationRateLimiter,
  validate({ params: riderIdParamsSchema, body: updateLocationSchema }),
  riderController.updateLocation.bind(riderController),
);

router.get(
  '/:id/offers',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderIdParamsSchema }),
  riderController.getOffers.bind(riderController),
);

router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderOfferParamsSchema }),
  riderController.acceptOffer.bind(riderController),
);

router.post(
  '/:id/offers/:offerId/reject',
  authenticate,
  authorize(UserRole.RIDER, UserRole.ADMIN),
  validate({ params: riderOfferParamsSchema }),
  riderController.rejectOffer.bind(riderController),
);

export default router;
