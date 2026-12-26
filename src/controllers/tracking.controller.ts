import { NextFunction, Request, Response } from 'express';
import { trackingService } from '../services/tracking.service';

export class TrackingController {
  async trackOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      await trackingService.streamOrderTracking(String(req.params.id), req.user!, req, res);
    } catch (err) {
      next(err);
    }
  }
}

export const trackingController = new TrackingController();
