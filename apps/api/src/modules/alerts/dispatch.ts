import type { PrismaService } from '../../database/prisma.service.js';
import { publishedProcessWhere } from '../processes/filters/published-query.js';
import {
  officialHostSources,
  verifiedOfficialUrl,
} from '../processes/public-detail/official-url.js';
import { sendAlert } from './channels.js';

type Claim = { subscriptionId: string; processId: string; attempts: number };

// Use the first editorial approval, never feed timestamps or later corrections.
export async function enqueue(db: PrismaService) {
  await db.alertConfirmation.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - 86400000) } },
  });
  return db.$executeRaw`
    INSERT INTO alert_deliveries(subscription_id,process_id)
    SELECT i.subscription_id,p.id
    FROM alert_interests i
    JOIN selection_processes p ON p.institution_id=i.institution_id
    JOIN LATERAL (
      SELECT min(reviewed_at) AS approved FROM review_decisions
      WHERE process_id=p.id AND decision IN ('APPROVE','APPROVED_AND_PUBLISHED')
    ) r ON r.approved > i.since
    WHERE p.publication_status='PUBLICADO' AND p.ingestion_state='VERIFIED'
      AND p.demo_historical=false AND p.tuition_free=true AND p.regular_sisu_flow=false
    ON CONFLICT DO NOTHING`;
}

export async function deliver(db: PrismaService, job: Claim, send = sendAlert) {
  const { processId, subscriptionId, attempts } = job;
  const where = { processId, subscriptionId, attempts, status: 'pending' };
  const finish = async (status: string, nextAttempt: Date | null = null) => {
    await db.alertDelivery.updateMany({ where, data: { status, nextAttempt } });
    return status;
  };
  const process = await db.selectionProcess.findFirst({
    where: { ...publishedProcessWhere({}), id: processId, ingestionState: 'VERIFIED' },
    select: {
      institutionId: true,
      noticeCode: true,
      referenceUrl: true,
      selectionType: true,
      institution: { select: { acronym: true, sources: officialHostSources } },
      reviewDecisions: {
        where: { decision: { in: ['APPROVE', 'APPROVED_AND_PUBLISHED'] } },
        orderBy: { reviewedAt: 'asc' },
        take: 1,
        select: { reviewedAt: true },
      },
    },
  });
  const approval = process?.reviewDecisions[0]?.reviewedAt;
  if (
    !process ||
    !approval ||
    !verifiedOfficialUrl(process.referenceUrl, process.institution.sources)
  )
    return finish('skipped');
  const sub = await db.alertSubscription.findFirst({
    where: {
      id: subscriptionId,
      interests: { some: { institutionId: process.institutionId, since: { lt: approval } } },
    },
  });
  if (!sub) return finish('skipped');
  try {
    await send(
      sub,
      processId,
      process.institution.acronym,
      process.noticeCode || process.selectionType?.replaceAll('_', ' ') || 'Novo processo seletivo',
    );
  } catch (error) {
    if (
      sub.channel === 'push' &&
      [404, 410].includes(Number((error as { statusCode?: number })?.statusCode))
    ) {
      await db.alertSubscription.deleteMany({ where: { id: sub.id } });
      return 'expired';
    }
    return attempts >= 4 ? finish('failed') : finish('pending', new Date(Date.now() + 900000));
  }
  return finish('sent');
}

async function claim(db: PrismaService) {
  return db.$queryRaw<Claim[]>`
    WITH due AS (
      SELECT subscription_id,process_id FROM alert_deliveries
      WHERE next_attempt<=now() AND status='pending'
      ORDER BY next_attempt LIMIT 12 FOR UPDATE SKIP LOCKED
    )
    UPDATE alert_deliveries d SET attempts=d.attempts+1,next_attempt=now()+interval '10 minutes'
    FROM due WHERE d.subscription_id=due.subscription_id AND d.process_id=due.process_id
    RETURNING d.subscription_id AS "subscriptionId",d.process_id AS "processId",d.attempts`;
}

export async function dispatchAlerts(db: PrismaService) {
  const queued = await enqueue(db);
  const deadline = Date.now() + 60000;
  const results: string[] = [];
  while (Date.now() < deadline) {
    const jobs = await claim(db);
    if (!jobs.length) break;
    for (let i = 0; i < jobs.length; i += 2) {
      results.push(...(await Promise.all(jobs.slice(i, i + 2).map((job) => deliver(db, job)))));
    }
    if (jobs.length < 12) break;
  }
  return { queued, processed: results.length, sent: results.filter((r) => r === 'sent').length };
}
