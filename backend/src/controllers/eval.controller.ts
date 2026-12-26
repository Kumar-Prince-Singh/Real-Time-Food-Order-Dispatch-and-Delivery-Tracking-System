import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { evalService } from '../services/eval.service';
import { ForbiddenError } from '../utils/errors';

export class EvalController {
  async provisionActors(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!env.ENABLE_EVAL_ENDPOINTS) {
        throw new ForbiddenError('Evaluation endpoints are disabled');
      }
      const result = await evalService.provisionActors(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
}

export const evalController = new EvalController();
