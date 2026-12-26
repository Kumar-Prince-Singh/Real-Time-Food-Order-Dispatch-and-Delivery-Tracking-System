import { NextFunction, Request, Response } from 'express';
import { supportService } from '../services/support.service';

export class SupportController {
  async ask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await supportService.askSupport(
        req.body.order_id,
        req.body.question,
        req.user!,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const supportController = new SupportController();
