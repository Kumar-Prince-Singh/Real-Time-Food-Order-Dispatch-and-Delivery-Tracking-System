import { NextFunction, Request, Response } from 'express';
import { authService } from '../services/auth.service';

export class AuthController {
  async registerCustomer(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.registerCustomer(req.body);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async registerRestaurant(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.registerRestaurant(req.body);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async registerRider(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.registerRider(req.body);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await authService.login(req.body);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
}

export const authController = new AuthController();
