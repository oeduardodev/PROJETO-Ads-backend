import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaService } from '../../apps/api/dist/database/prisma.service.js';
import { ProcessingReviewService } from '../../apps/api/dist/modules/reviews/processing-review.service.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const database = new PrismaService();
test.after(async () => database.$disconnect());

test('admin code is single-use under concurrency and logout revokes access', async () => {
  const { issueCode, LocalAccessController, sessionIdentity } =
    await import('../../apps/api/dist/modules/auth/local-access.js');
  const name = 'test-' + randomUUID();
  const code = await issueCode(database, name);
  const auth = new LocalAccessController(database);
  const attempts = await Promise.allSettled([auth.exchange(code), auth.exchange(code)]);
  const passed = attempts.filter((a) => a.status === 'fulfilled');
  assert.equal(passed.length, 1);
  const { token } = passed[0].value;
  assert.equal((await sessionIdentity(database, token)).subject, name);
  await auth.logout('Bearer ' + token);
  await assert.rejects(sessionIdentity(database, token), { status: 401 });
  await database.auditEvent.deleteMany({ where: { actorSubject: name } });
  await database.adminUser.deleteMany({ where: { subject: name } });
});

test('approved source produces exact editorial evidence but stores no original PDF', async () => {
  const { inspectNotice } =
    await import('../../apps/api/dist/modules/documents/inspect-official.js');
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(
    new URL('../fixtures/documents/pdf/table-schedule.v1.pdf', import.meta.url),
  );
  const unique = randomUUID();
  const host = 'test-' + unique + '.edu.br';
  const base = 'https://' + host + '/';
  await assert.rejects(
    database.$transaction(
      async (tx) => {
        const inst = await tx.institution.create({
          data: {
            name: unique,
            normalizedName: unique,
            acronym: 'T' + unique.slice(0, 7),
            jurisdiction: 'FEDERAL',
          },
        });
        const domain = await tx.allowedDomain.create({
          data: {
            institutionId: inst.id,
            host,
            evidenceUrl: base,
          },
        });
        const { AdminSourcesService } =
          await import('../../apps/api/dist/modules/sources/admin-sources.service.js');
        const service = new AdminSourcesService({ $transaction: (fn) => fn(tx) });
        const admin = await tx.adminUser.create({
          data: { issuer: 'test', subject: unique, role: 'ADMIN' },
        });
        const sources = await tx.source.createManyAndReturn({
          data: ['', 'transfer', 'other'].map((path) => ({
            institutionId: inst.id,
            allowedDomainId: domain.id,
            url: base + path,
            kind: 'HTML_INDEX',
          })),
          select: { id: true, url: true },
        });
        const selected = sources.filter((s) => s.url !== base + 'other');
        const body = {
          confirm: true,
          reason: 'Reviewed official admissions sources',
          sources: selected,
        };
        await assert.rejects(
          service.authorize(
            { ...body, sources: [...selected, { id: randomUUID(), url: base }] },
            admin,
          ),
          { status: 409 },
        );
        assert.equal(
          await tx.source.count({ where: { institutionId: inst.id, status: 'ACTIVE' } }),
          0,
        );
        assert.deepEqual(await service.authorize(body, admin), { authorized: 2 });
        assert.equal(
          await tx.source.count({ where: { institutionId: inst.id, status: 'DRAFT' } }),
          1,
        );
        const events = await tx.auditEvent.findMany({
          where: { actorAdminUserId: admin.id, action: 'source.authorize' },
        });
        assert.equal(events.length, 2);
        assert.ok(events[0].requestId);
        assert.equal(events[0].requestId, events[1].requestId);
        await assert.rejects(service.authorize(body, admin), { status: 409 });
        const draft = await tx.selectionProcess.create({
          data: {
            institutionId: inst.id,
            feedSource: base,
            feedUrl: base + 'doc.pdf',
            ingestionState: 'NEEDS_REVIEW',
            publicationStatus: 'EM_REVISAO',
          },
        });
        const proxy = {
          selectionProcess: tx.selectionProcess,
          source: tx.source,
          $transaction: (fn) => fn(tx),
        };
        const result = await inspectNotice(proxy, draft.id, () => ({
          fetch: async () => ({
            status: 200,
            headers: { 'content-type': 'application/pdf' },
            body: bytes,
          }),
        }));
        assert.match(result, /application\/pdf/);
        const doc = await tx.document.findFirstOrThrow({
          where: { url: draft.feedUrl },
          include: { blob: true },
        });
        assert.ok(doc.blob.expiredAt);
        assert.equal(
          (await tx.selectionProcess.findUniqueOrThrow({ where: { id: draft.id } }))
            .publicationStatus,
          'EM_REVISAO',
        );
        throw new Error('ROLLBACK_TEST');
      },
      { timeout: 15000 },
    ),
    /ROLLBACK_TEST/,
  );
});

test('curator explicitly creates a private draft from an artifact with exact reviewed source provenance', async () => {
  const suffix = randomUUID();
  const hash = createHash('sha256').update(suffix).digest('hex');
  const host = 'review-' + suffix.slice(0, 8) + '.edu.br';
  const url = `https://${host}/editais/2026`;
  const storageKey = `fixture-local/${hash}`;
  const institution = await database.institution.create({
    data: {
      name: `Integration University ${suffix}`,
      normalizedName: `integration university ${suffix}`,
      acronym: `T${suffix.slice(0, 5).toUpperCase()}`,
      jurisdiction: 'FEDERAL',
      verifiedAt: new Date(),
      referenceUrl: url,
    },
  });
  const domain = await database.allowedDomain.create({
    data: {
      institutionId: institution.id,
      host,
      evidenceUrl: url,
      reviewedAt: new Date(),
      collectionAllowed: true,
    },
  });
  const source = await database.source.create({
    data: {
      institutionId: institution.id,
      allowedDomainId: domain.id,
      url,
      kind: 'HTML_INDEX',
      status: 'ACTIVE',
    },
  });
  const run = await database.crawlRun.create({
    data: {
      sourceId: source.id,
      status: 'SUCCEEDED',
      success: true,
      startedAt: new Date('2026-01-01T00:00:00Z'),
      finishedAt: new Date('2026-01-01T00:00:01Z'),
    },
  });
  const candidate = await database.discoveredUrl.create({ data: { canonicalUrl: url } });
  await database.discoveryObservation.create({
    data: { discoveredUrlId: candidate.id, sourceId: source.id, crawlRunId: run.id },
  });
  await database.documentBlob.create({ data: { sha256: hash, storageKey, byteLength: 12 } });
  const document = await database.document.create({
    data: {
      discoveredUrlId: candidate.id,
      url,
      sha256: hash,
      storageKey,
      mediaType: 'application/pdf',
      version: 1,
    },
  });
  await database.documentProcessingResult.create({
    data: {
      documentId: document.id,
      sha256: hash,
      processorKind: 'CLASSIFICATION',
      schemaVersion: 1,
      status: 'PENDING_REVIEW',
      resultJson: {
        processor_kind: 'CLASSIFICATION',
        schema_version: 1,
        status: 'PENDING_REVIEW',
        result: null,
        reason: 'fixture',
      },
    },
  });
  const reviewItem = await database.documentProcessingReviewItem.create({
    data: { documentId: document.id, sha256: hash, discoveredUrlId: candidate.id },
  });
  const admin = await database.adminUser.create({
    data: {
      issuer: `https://issuer-${suffix}.example`,
      subject: `curator-${suffix}`,
      role: 'CURATOR',
    },
  });
  let processId;
  try {
    const service = new ProcessingReviewService(database);
    const options = await service.processOptions(reviewItem.id, institution.id);
    assert.deepEqual(options, []);
    const result = await service.resolve(
      reviewItem.id,
      {
        expectedReviewVersion: 0,
        institutionId: institution.id,
        reason: 'Revisar o resultado extraído com evidência oficial.',
      },
      { id: admin.id, issuer: admin.issuer, subject: admin.subject, requestId: suffix },
    );
    processId = result.processId;
    assert.equal(result.status, 'RESOLVED');
    const process = await database.selectionProcess.findUniqueOrThrow({ where: { id: processId } });
    assert.equal(process.referenceUrl, url);
    assert.equal(process.publicationStatus, 'RASCUNHO');
    assert.equal(process.ingestionState, 'NEEDS_REVIEW');
    assert.equal(process.noticeCode, null);
    const persisted = await database.documentProcessingReviewItem.findUniqueOrThrow({
      where: { id: reviewItem.id },
    });
    assert.equal(persisted.reviewVersion, 1);
    assert.equal(persisted.resolvedByAdminUserId, admin.id);
    assert.equal(
      await database.auditEvent.count({
        where: { resourceType: 'DocumentProcessingReviewItem', resourceId: reviewItem.id },
      }),
      1,
    );
    await assert.rejects(
      service.resolve(
        reviewItem.id,
        {
          expectedReviewVersion: 0,
          institutionId: institution.id,
          reason: 'Replay deve falhar.',
        },
        { id: admin.id, issuer: admin.issuer, subject: admin.subject, requestId: suffix },
      ),
    );
  } finally {
    await database.auditEvent.deleteMany({
      where: { resourceType: 'DocumentProcessingReviewItem', resourceId: reviewItem.id },
    });
    await database.documentProcessingReviewItem.delete({ where: { id: reviewItem.id } });
    if (processId) await database.selectionProcess.delete({ where: { id: processId } });
    await database.adminUser.delete({ where: { id: admin.id } });
    await database.documentProcessingResult.deleteMany({ where: { documentId: document.id } });
    await database.document.delete({ where: { id: document.id } });
    await database.documentBlob.delete({ where: { sha256: hash } });
    await database.discoveryObservation.deleteMany({ where: { discoveredUrlId: candidate.id } });
    await database.discoveredUrl.delete({ where: { id: candidate.id } });
    await database.crawlRun.delete({ where: { id: run.id } });
    await database.source.delete({ where: { id: source.id } });
    await database.allowedDomain.delete({ where: { id: domain.id } });
    await database.institution.delete({ where: { id: institution.id } });
  }
});
