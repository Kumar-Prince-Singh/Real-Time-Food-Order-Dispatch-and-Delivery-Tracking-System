import { NextFunction, Request, Response } from 'express';
import { orderService } from '../services/order.service';
import { BadRequestError, ForbiddenError } from '../utils/errors';

export class OrderController {
  async createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const customerId = req.user?.customerId;
      if (!customerId) {
        throw new ForbiddenError('Only customers can create orders');
      }
      const idempotencyKey = req.header('Idempotency-Key') ?? '';
      if (!idempotencyKey.trim()) {
        throw new BadRequestError('Idempotency-Key header is required');
      }

      const result = await orderService.createOrder(customerId, idempotencyKey, req.body);
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      next(err);
    }
  }

  async updateOrderStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await orderService.updateOrderStatus(
        String(req.params.id),
        req.body.status,
        req.user!,
        req.body.reason,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }

  async getOrderById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const order = await orderService.getOrderById(String(req.params.id), req.user!);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  }

  async listOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await orderService.listOrders(req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const orderController = new OrderController();
