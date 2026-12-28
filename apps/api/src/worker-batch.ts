import { NestFactory } from '@nestjs/core';
import { setTimeout as wait } from 'node:timers/promises';
import { WorkerModule } from './worker.module.js';
import { PrismaService } from './database/prisma.service.js';
import { SourceScheduler } from './modules/discovery/scheduler/source-scheduler.js';
import { JOB_QUEUE_SET } from './modules/jobs/jobs.service.js';
import type { JobQueueSet } from './modules/jobs/job-queues.js';

export async function runWorkerBatch() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { abortOnError: false });
  try {
    const scheduled = await app.get(SourceScheduler).runOnce();
    const queues = app.get<JobQueueSet>(JOB_QUEUE_SET);
    const db = app.get(PrismaService);
    const approved = await db.source.findMany({
      where: {
        status: 'ACTIVE',
        health: { not: 'BLOCKED' },
        allowedDomain: { is: { collectionAllowed: true, reviewedAt: { not: null } } },
      },
      select: { url: true },
    });
    const pending = await db.selectionProcess.findMany({
      where: {
        feedSource: { in: approved.map((s) => s.url) },
        inspectedAt: null,
        ingestionState: 'NEEDS_REVIEW',
      },
      select: { id: true },
      take: 10,
      orderBy: { createdAt: 'asc' },
    });
    if (pending.length)
      await queues['url.fetch'].addBulk(
        pending.map((p) => ({
          name: 'feed.inspect',
          data: { candidateUrlId: p.id },
          opts: {
            jobId: 'inspect-' + p.id + '-' + new Date().toISOString().slice(0, 10),
            priority: 1,
          },
        })),
      );
    const consumed = [
      queues['source.refresh'],
      queues['url.fetch'],
      queues['document.classify'],
      queues['document.extract'],
    ];
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const counts = await Promise.all(
        consumed.map((q) => q.getJobCountByTypes('waiting', 'active', 'prioritized', 'delayed')),
      );
      if (counts.every((n) => n === 0))
        return { scheduled, inspections: pending.length, drained: true };
      await wait(2000);
    }
    return { scheduled, inspections: pending.length, drained: false };
  } finally {
    await app.close();
  }
}
