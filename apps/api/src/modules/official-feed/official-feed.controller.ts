import {
  Controller,
  Get,
  Headers,
  Optional,
  UnauthorizedException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { PrismaService } from '../../database/prisma.service.js';
import { syncNationalFeed } from './national-feed.js';
import { OfficialFeedService } from './official-feed.service.js';

const issuer = 'https://token.actions.githubusercontent.com';
const githubKeys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const repo = 'oeduardodev/PROJETO-Ads-frontend';

async function authorizeWorkflow(header?: string) {
  if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
  try {
    const { payload } = await jwtVerify(header.slice(7), githubKeys, {
      issuer,
      audience: 'alem-do-sisu-feed',
      algorithms: ['RS256'],
      maxTokenAge: '5m',
      subject: 'repo:' + repo + ':ref:refs/heads/main',
    });
    if (
      payload.workflow_ref !== repo + '/.github/workflows/official-feed.yml@refs/heads/main' ||
      !['schedule', 'workflow_dispatch'].includes(String(payload.event_name))
    )
      throw new UnauthorizedException();
  } catch {
    throw new UnauthorizedException();
  }
}

@Controller('official-feed')
export class OfficialFeedController {
  constructor(
    private readonly feed: OfficialFeedService,
    @Optional() private readonly db?: PrismaService,
  ) {}

  @Get()
  async list() {
    const fallback = this.feed.snapshot();
    if (this.db && process.env.VERCEL) {
      try {
        const row = await this.db.officialFeed.findUnique({ where: { name: 'national' } });
        if (
          row &&
          (!fallback.checkedAt || row.checkedAt.getTime() >= Date.parse(fallback.checkedAt))
        )
          return row.snapshot;
      } catch {
        Logger.warn('Using bundled national feed', 'OfficialFeedController');
      }
    }
    return fallback;
  }

  @Get('sync')
  async sync(@Headers('authorization') header?: string) {
    const cron = process.env.CRON_SECRET && header === 'Bearer ' + process.env.CRON_SECRET;
    if (!cron) await authorizeWorkflow(header);
    if (!this.db) throw new ServiceUnavailableException();
    const result = await syncNationalFeed(this.db);
    if (!cron) return result;
    const { runWorkerBatch } = await import('../../worker-batch.js');
    return { ...result, worker: await runWorkerBatch() };
  }
}
