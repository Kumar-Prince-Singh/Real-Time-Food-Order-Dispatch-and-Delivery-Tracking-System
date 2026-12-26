import { NextFunction, Request, Response } from 'express';
import { dispatchService } from '../services/dispatch.service';
import { locationService } from '../services/location.service';

export class RiderController {
  async updateLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await locationService.updateRiderLocation(
        String(req.params.id),
        req.body,
        req.user!,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async getOffers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await dispatchService.getRiderOffers(String(req.params.id), req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async acceptOffer(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await dispatchService.acceptOffer(
        String(req.params.id),
        String(req.params.offerId),
        req.user!,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async rejectOffer(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await dispatchService.rejectOffer(
        String(req.params.id),
        String(req.params.offerId),
        req.user!,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const riderController = new RiderController();
