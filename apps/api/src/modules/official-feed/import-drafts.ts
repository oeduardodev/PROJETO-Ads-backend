import { directory } from './directory.js';
import type { validateNationalFeed } from './national-feed.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { normalizeKey } from '../institutions/normalization.js';

const categories = {
  Transferência: 'TRANSFERENCIA',
  Reopção: 'REOPCAO',
  'Ingresso de graduados': 'INGRESSO_GRADUADOS',
  'Processo Seletivo Especial': 'PROCESSO_SELETIVO_ESPECIAL',
} as const;

export async function importDrafts(
  db: PrismaService,
  snapshot: ReturnType<typeof validateNationalFeed>,
) {
  // Keep prior reviews and edits intact when the same URL reappears.
  return db.$transaction(
    async (tx) => {
      await tx.institution.createMany({
        skipDuplicates: true,
        data: directory.map(({ name, acronym, jurisdiction }) => ({
          name,
          normalizedName: normalizeKey(name),
          acronym,
          jurisdiction,
        })),
      });
      const institutions = await tx.institution.findMany({
        select: { id: true, acronym: true, normalizedName: true },
      });
      const ids = new Map(institutions.map((i) => [i.acronym, i]));
      const sources = snapshot.sources.map((s) => {
        const institution = ids.get(s.acronym);
        const expected = directory.find((i) => i.id === s.institutionId);
        if (
          !institution ||
          !expected ||
          expected.acronym !== s.acronym ||
          normalizeKey(expected.name) !== institution.normalizedName
        )
          throw new Error('Institution mismatch: ' + s.key);
        return { institutionId: institution.id, host: new URL(s.url).hostname, url: s.url };
      });
      await tx.allowedDomain.createMany({
        skipDuplicates: true,
        data: sources.map(({ institutionId, host, url }) => ({
          institutionId,
          host,
          evidenceUrl: url,
        })),
      });
      const domains = await tx.allowedDomain.findMany({
        select: { id: true, institutionId: true, host: true },
      });
      await tx.source.createMany({
        skipDuplicates: true,
        data: sources.map(({ institutionId, host, url }) => ({
          institutionId,
          url,
          kind: 'HTML_INDEX' as const,
          allowedDomainId: domains.find(
            (d) => d.host === host && d.institutionId === institutionId,
          )!.id,
        })),
      });
      const created = await tx.selectionProcess.createMany({
        skipDuplicates: true,
        data: snapshot.items
          .filter((item) => item.pageKind === 'edital')
          .map((item) => ({
            institutionId: ids.get(item.institution)!.id,
            feedTitle: item.title,
            feedUrl: item.url,
            feedSource: item.sourceUrl,
            referenceUrl: item.url,
            selectionType: categories[item.category],
            publicationStatus: 'EM_REVISAO' as const,
            ingestionState: 'NEEDS_REVIEW' as const,
            ingestionStateReason:
              'Link encontrado no catálogo nacional. Confirmar a fonte e os critérios antes da publicação.',
          })),
      });
      return created.count;
    },
    { timeout: 30000 },
  );
}
