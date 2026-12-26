import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

function createLimiter(windowMs: number, max: number) {
  return rateLimit({
    windowMs,
    max: env.NODE_ENV === 'test' ? 10000 : max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests, please try again later',
        },
      });
    },
  });
}

export const authRateLimiter = createLimiter(15 * 60 * 1000, 100);
export const orderRateLimiter = createLimiter(60 * 1000, 120);
export const locationRateLimiter = createLimiter(60 * 1000, 300);
export const supportRateLimiter = createLimiter(60 * 1000, 60);
