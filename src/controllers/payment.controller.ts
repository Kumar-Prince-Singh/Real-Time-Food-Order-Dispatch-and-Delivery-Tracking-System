import { NextFunction, Request, Response } from 'express';
import { paymentService } from '../services/payment.service';

export class PaymentController {
  async handleWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const signatureHeader = req.header('X-Signature');
      const result = await paymentService.handleWebhook(signatureHeader, req.rawBody, req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const paymentController = new PaymentController();
