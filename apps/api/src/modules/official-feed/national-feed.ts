import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { importDrafts } from './import-drafts.js';
import type { PrismaService } from '../../database/prisma.service.js';

const source = z
  .object({
    key: z.string(),
    institutionId: z.number().int(),
    acronym: z.string(),
    state: z.string(),
    url: z.string().url(),
  })
  .passthrough();
const feed = z.object({
  version: z.literal(1),
  checkedAt: z.iso.datetime(),
  sourceCount: z.number().int(),
  sources: z.array(source).min(1),
  items: z
    .array(
      z.object({
        institutionId: z.number().int(),
        institution: z.string(),
        state: z.string(),
        sourceUrl: z.string(),
        sourceKey: z.string(),
        url: z.string().url(),
        title: z.string().min(8),
        checkedAt: z.iso.datetime(),
        discoveredAt: z.iso.datetime(),
        pageKind: z.enum(['edital', 'selection_page']),
        category: z.enum([
          'Reopção',
          'Transferência',
          'Ingresso de graduados',
          'Processo Seletivo Especial',
        ]),
      }),
    )
    .min(1),
});

export function validateNationalFeed(input: unknown, bundled: unknown) {
  const data = feed.parse(input);
  const trusted = new Map(feed.parse(bundled).sources.map((s) => [s.key, s]));
  const sources = new Map(data.sources.map((s) => [s.key, s]));
  if (
    sources.size !== data.sourceCount ||
    sources.size !== data.sources.length ||
    Date.parse(data.checkedAt) > Date.now() + 300000
  )
    throw new Error('Invalid feed metadata');
  for (const s of data.sources) {
    const ref = trusted.get(s.key);
    if (
      !ref ||
      ref.url !== s.url ||
      ref.institutionId !== s.institutionId ||
      ref.acronym !== s.acronym ||
      ref.state !== s.state
    )
      throw new Error('Unknown source');
  }
  const urls = new Set<string>();
  for (const item of data.items) {
    const s = sources.get(item.sourceKey);
    const url = new URL(item.url);
    if (
      !s ||
      item.institutionId !== s.institutionId ||
      item.institution !== s.acronym ||
      item.state !== s.state ||
      item.sourceUrl !== s.url ||
      url.protocol !== 'https:' ||
      url.hostname !== new URL(s.url).hostname ||
      url.username ||
      url.password ||
      url.port ||
      urls.has(item.url)
    )
      throw new Error('Invalid official link');
    urls.add(item.url);
  }
  return data;
}

export async function syncNationalFeed(db: PrismaService) {
  const response = await fetch(
    'https://raw.githubusercontent.com/oeduardodev/PROJETO-Ads-frontend/main/apps/web/public/official-feed.json',
    { redirect: 'error', signal: AbortSignal.timeout(20000) },
  );
  if (!response.ok) throw new Error('National feed unavailable');
  const bundled = JSON.parse(await readFile(process.env.NATIONAL_OFFICIAL_FEED_PATH!, 'utf8'));
  const data = validateNationalFeed(await response.json(), bundled);
  if (Date.parse(data.checkedAt) < Date.parse(bundled.checkedAt))
    throw new Error('Outdated snapshot');
  const changed = await db.$executeRaw`
    INSERT INTO official_feeds(name,checked_at,snapshot)
    VALUES ('national',${new Date(data.checkedAt)},${JSON.stringify(data)}::jsonb)
    ON CONFLICT(name) DO UPDATE SET checked_at=excluded.checked_at,snapshot=excluded.snapshot
    WHERE official_feeds.checked_at < excluded.checked_at`;
  const current = await db.officialFeed.findUniqueOrThrow({ where: { name: 'national' } });
  const imported = await importDrafts(db, validateNationalFeed(current.snapshot, bundled));
  return { changed, imported, items: data.items.length, checkedAt: data.checkedAt };
}
