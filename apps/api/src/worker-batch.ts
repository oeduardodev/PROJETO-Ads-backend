import { NestFactory } from '@nestjs/core';
import { setTimeout as wait } from 'node:timers/promises';
import { WorkerModule } from './worker.module.js';
import { SourceScheduler } from './modules/discovery/scheduler/source-scheduler.js';
import { JOB_QUEUE_SET } from './modules/jobs/jobs.service.js';
import type { JobQueueSet } from './modules/jobs/job-queues.js';

export async function runWorkerBatch() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { abortOnError: false });
  try {
    const scheduled = await app.get(SourceScheduler).runOnce();
    const queues = app.get<JobQueueSet>(JOB_QUEUE_SET);
    const consumed = [
      queues['source.refresh'],
      queues['url.fetch'],
      queues['document.classify'],
      queues['document.extract'],
    ];
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const counts = await Promise.all(
        consumed.map((q) => q.getJobCountByTypes('waiting', 'active', 'prioritized')),
      );
      if (counts.every((n) => n === 0)) return { scheduled, drained: true };
      await wait(2000);
    }
    return { scheduled, drained: false };
  } finally {
    await app.close();
  }
}
