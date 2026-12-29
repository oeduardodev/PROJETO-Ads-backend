import {
  Controller,
  Post,
  Body,
  Get,
  Headers,
  Optional,
  UnauthorizedException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { PrismaService } from '../../database/prisma.service.js';
import { dispatchAlerts } from '../alerts/dispatch.js';
import { publishedProcessWhere } from '../processes/filters/published-query.js';
import {
  officialHostSources,
  verifiedOfficialUrl,
} from '../processes/public-detail/official-url.js';
import { syncNationalFeed } from './national-feed.js';
import { OfficialFeedService } from './official-feed.service.js';

import { classifyLinks } from './classify-links.js';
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
    });
    if (
      payload.repository_id !== '1443587889' ||
      payload.repository_owner_id !== '94940400' ||
      payload.ref !== 'refs/heads/main' ||
      payload.workflow_ref !== repo + '/.github/workflows/official-feed.yml@refs/heads/main' ||
      !['schedule', 'workflow_dispatch', 'push'].includes(String(payload.event_name))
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
        ) {
          const published = await this.db.selectionProcess.findMany({
            where: { ...publishedProcessWhere({}), feedUrl: { not: null } },
            select: {
              id: true,
              feedUrl: true,
              referenceUrl: true,
              institution: { select: { sources: officialHostSources } },
            },
          });
          const reviewed = published
            .filter(
              (p) => p.referenceUrl && verifiedOfficialUrl(p.referenceUrl, p.institution.sources),
            )
            .map((p) => ({ id: p.id, url: p.feedUrl }));
          const removed = await this.db.selectionProcess.findMany({
            where: {
              feedUrl: { not: null },
              OR: [
                { ingestionState: 'REJECTED' },
                { publicationStatus: { in: ['OCULTO', 'ARQUIVADO'] } },
              ],
            },
            select: { feedUrl: true },
          });
          const excluded = new Set(removed.map((p) => p.feedUrl));
          const snapshot = row.snapshot as { items: { url: string }[] };
          return {
            ...snapshot,
            items: snapshot.items.filter((item) => !excluded.has(item.url)),
            reviewed,
          };
        }
      } catch {
        Logger.warn('Using bundled national feed', 'OfficialFeedController');
      }
    }
    return fallback;
  }

  @Post('classify')
  async classify(@Body() body: unknown, @Headers('authorization') header?: string) {
    await authorizeWorkflow(header);
    return classifyLinks(body);
  }

  @Get('sync')
  async sync(@Headers('authorization') header?: string) {
    const cron = process.env.CRON_SECRET && header === 'Bearer ' + process.env.CRON_SECRET;
    if (!cron) await authorizeWorkflow(header);
    if (!this.db) throw new ServiceUnavailableException();
    const alerts = dispatchAlerts(this.db).catch(() => {
      Logger.warn('Alert dispatch failed', 'OfficialFeedController');
      return { failed: true };
    });
    if (!cron) {
      const [result, deliveries] = await Promise.all([syncNationalFeed(this.db), alerts]);
      return { ...result, alerts: deliveries };
    }
    const { runWorkerBatch } = await import('../../worker-batch.js');
    const [result, worker, deliveries] = await Promise.allSettled([
      syncNationalFeed(this.db),
      runWorkerBatch(),
      alerts,
    ]);
    if (result.status === 'rejected') throw result.reason;
    if (worker.status === 'rejected') throw worker.reason;
    return {
      ...result.value,
      worker: worker.value,
      alerts: deliveries.status === 'fulfilled' ? deliveries.value : { failed: true },
    };
  }
}
