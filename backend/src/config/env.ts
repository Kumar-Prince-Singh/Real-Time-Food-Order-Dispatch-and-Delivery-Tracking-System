import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  DATABASE_URL: z.string().min(1).default('postgresql://postgres:postgres@localhost:5432/tomato_live'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(8).default('replace_with_secure_secret'),
  JWT_EXPIRES_IN: z.string().default('1d'),
  WEBHOOK_SECRET: z.string().min(1).default('whsec_aiopen_r2_test'),
  WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
  ENABLE_EVAL_ENDPOINTS: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  INITIAL_DISPATCH_RADIUS_KM: z.coerce.number().positive().default(3),
  MAX_DISPATCH_RADIUS_KM: z.coerce.number().positive().default(15),
  DISPATCH_MAX_RETRIES: z.coerce.number().int().positive().default(5),
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  AVERAGE_RIDER_SPEED_KMH: z.coerce.number().positive().default(25),
  AI_PROVIDER_API_KEY: z.string().optional().default(''),
  AI_MODEL: z.string().optional().default('gemini-2.5-flash'),
  LOG_LEVEL: z.string().optional().default('info'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
