import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { join } from 'node:path';
import { OfficialFeedModule } from './modules/official-feed/official-feed.module.js';
import { apiSecurityHeadersMiddleware } from './common/security/api-security-headers.js';

export async function createServerApp() {
  process.env.NATIONAL_OFFICIAL_FEED_PATH ??= join(process.cwd(), 'apps/api/official-feed.json');
  if (process.env.DATABASE_URL && process.env.REDIS_URL) {
    const { createApp } = await import('./bootstrap.js');
    const { app } = await createApp();
    await app.init();
    return app.getHttpAdapter().getInstance();
  }

  const app = await NestFactory.create(OfficialFeedModule, { abortOnError: false });
  app.use(apiSecurityHeadersMiddleware);
  app.setGlobalPrefix('api/v1');
  const server = app.getHttpAdapter().getInstance();
  server.get('/health', (_req: unknown, res: { json(value: object): void }) =>
    res.json({ status: 'ok', mode: 'feed-only' }),
  );
  server.get(
    '/ready',
    (_req: unknown, res: { status(code: number): { json(value: object): void } }) =>
      res.status(503).json({ status: 'feed-only' }),
  );
  await app.init();
  return server;
}
