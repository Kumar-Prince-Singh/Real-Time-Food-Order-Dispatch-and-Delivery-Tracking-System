import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './config/prisma';
import { redis } from './config/redis';
import { openApiSpec } from './docs/swagger';
import { errorHandler } from './middlewares/errorHandler';
import authRoutes from './routes/auth.routes';
import evalRoutes from './routes/eval.routes';
import orderRoutes from './routes/order.routes';
import paymentRoutes from './routes/payment.routes';
import restaurantRoutes from './routes/restaurant.routes';
import riderRoutes from './routes/rider.routes';
import supportRoutes from './routes/support.routes';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());

  if (env.NODE_ENV !== 'test') {
    app.use(pinoHttp({ logger }));
  }

  // Capture rawBody for HMAC webhook signature verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  app.get('/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      if (redis.status === 'wait') {
        await redis.connect();
      }
      await redis.ping();
      res.status(200).json({ status: 'ok', database: 'up', redis: 'up' });
    } catch (err) {
      res.status(503).json({
        status: 'degraded',
        error: err instanceof Error ? err.message : 'Health check failed',
      });
    }
  });

  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use('/api/auth', authRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/restaurants', restaurantRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/eval', evalRoutes);

  app.use((_req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Endpoint not found',
      },
    });
  });

  app.use(errorHandler);

  return app;
}
