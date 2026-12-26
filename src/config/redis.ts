import Redis from 'ioredis';
import { env } from './env';
import { logger } from './logger';

function createRedisClient(name: string): Redis {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on('error', (err) => {
    logger.error({ err, client: name }, 'Redis connection error');
  });

  return client;
}

export const redis = createRedisClient('main');
export const redisPub = createRedisClient('pub');
export const redisSub = createRedisClient('sub');

export function createBullMQConnection(): Redis {
  return createRedisClient('bullmq');
}

export async function closeRedisConnections(): Promise<void> {
  await Promise.allSettled([redis.quit(), redisPub.quit(), redisSub.quit()]);
}
