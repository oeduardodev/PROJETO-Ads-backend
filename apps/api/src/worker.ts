import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';
import { loadWorkerConfig } from './config/environment.js';
import { logStructured } from './observability/structured-log.js';

loadWorkerConfig();
const worker = await NestFactory.createApplicationContext(WorkerModule);
// Use the same graceful shutdown for Linux signals and Windows IPC.
// Nest's default signal handler re-emits SIGTERM after closing the context.
let closing: Promise<void> | undefined;
function shutdown() {
  closing ??= worker
    .close()
    .then(() => {
      if (process.connected) process.disconnect();
    })
    .catch(() => {
      process.exitCode = 1;
      if (process.connected) process.disconnect();
      logStructured('error', 'worker.shutdown.failed');
    });
  return closing;
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', async (message) => {
  if (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'shutdown'
  ) {
    await shutdown();
  }
});
logStructured('info', 'worker.initialized');
