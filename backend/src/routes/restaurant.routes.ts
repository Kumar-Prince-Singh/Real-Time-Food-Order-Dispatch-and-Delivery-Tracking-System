import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';

const router = Router();

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const restaurants = await prisma.restaurant.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        name: true,
        address: true,
        latitude: true,
        longitude: true,
        isOpen: true,
        avgPrepTimeMinutes: true,
      },
    });
    res.status(200).json({ restaurants });
  } catch (err) {
    next(err);
  }
});

export default router;
