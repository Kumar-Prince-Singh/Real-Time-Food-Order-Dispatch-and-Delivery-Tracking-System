import { Router } from 'express';
import { z } from 'zod';
import { evalController } from '../controllers/eval.controller';
import { validate } from '../middlewares/validate';

const provisionActorsSchema = z.object({
  riders: z.number().int().min(0).max(500),
  restaurants: z.number().int().min(0).max(100),
  customers: z.number().int().min(0).max(500),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(20).optional(),
});

const router = Router();

router.post(
  '/actors',
  validate({ body: provisionActorsSchema }),
  evalController.provisionActors.bind(evalController),
);

export default router;
