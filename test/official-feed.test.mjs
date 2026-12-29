import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OfficialFeedService } from '../apps/api/dist/modules/official-feed/official-feed.service.js';
import { validateNationalFeed } from '../apps/api/dist/modules/official-feed/national-feed.js';
import { OfficialFeedController } from '../apps/api/dist/modules/official-feed/official-feed.controller.js';
import { readFile } from 'node:fs/promises';
import {
  admissionExcerpts,
  exactEvidence,
  inspectNotice,
  parseOfficial,
} from '../apps/api/dist/modules/documents/inspect-official.js';

test('official PDF parsing accepts only evidence found on a real page', async () => {
  const bytes = await readFile(
    new URL('./fixtures/documents/pdf/table-schedule.v1.pdf', import.meta.url),
  );
  const pages = await parseOfficial({ mediaType: 'application/pdf', bytes });
  assert.equal(pages.length, 3);
  const quote = pages[0].text.slice(0, 48);
  const result = exactEvidence(pages, {
    facts: [
      { field: 'vagas', quote },
      { field: 'inscricoes', quote: 'Invented enrollment data' },
    ],
  });
  assert.deepEqual(result, [
    { fieldPath: 'vagas', pageOrSection: 'Página 1', quote: quote.trim() },
  ]);
});

test('a missing Gemini quote does not discard other grounded fields', () => {
  const quote = 'São ofertadas 15 vagas.';
  const sections = [{ label: 'Página 2', text: quote + ' Inscrições até 20 de março.' }];
  const facts = [
    { field: 'inscricoes', quote: null },
    { field: 'gratuidade' },
    null,
    { field: 'identificacao', quote: 'A'.repeat(361) },
    { field: 'vagas', quote: 'São ofertadas 30 vagas.' },
    { field: 'vagas', quote },
    { field: 'vagas', quote },
    { field: 'inscricoes', quote: 'Inscrições até 20 de março.' },
    { field: 'modalidade', quote: ' '.repeat(12) },
    { field: 'unknown', quote },
  ];
  assert.deepEqual(exactEvidence(sections, { facts }), [
    { fieldPath: 'vagas', pageOrSection: 'Página 2', quote },
    { fieldPath: 'inscricoes', pageOrSection: 'Página 2', quote: 'Inscrições até 20 de março.' },
  ]);
  assert.deepEqual(exactEvidence(sections, { facts: [...facts, ...facts] }), []);
  assert.deepEqual(exactEvidence(sections, { facts: null }), []);
});

test('limits notice excerpts to relevant text and filters contact data and candidate lists', () => {
  const section = {
    label: 'Página 1',
    text: 'São ofertadas 15 vagas. Inscrições no telefone 3210-9876. Vagas para CPF 123.456.789-00. Enviar inscrição para pessoa@example.org. Texto avulso.',
  };
  const list = { label: 'Página 2', text: 'Relação de inscritos para as vagas de graduação.' };
  assert.deepEqual(admissionExcerpts([section, list], 'Edital de transferência'), [
    { label: 'Página 1', text: 'São ofertadas 15 vagas.' },
  ]);
  assert.deepEqual(admissionExcerpts([section], 'Resultado final'), []);
  assert.equal(admissionExcerpts(Array(50).fill(section), 'Edital').length, 24);
});

test('draft inspection never contacts an unreviewed source', async () => {
  const db = {
    selectionProcess: {
      findUniqueOrThrow: async () => ({
        feedUrl: 'https://www.ufpb.br/edital.pdf',
        feedSource: 'https://www.ufpb.br/',
        institutionId: 'u',
        ingestionState: 'NEEDS_REVIEW',
      }),
    },
    source: {
      findFirst: async ({ where }) => {
        assert.equal(where.allowedDomain.is.collectionAllowed, true);
        assert.equal(where.status, 'ACTIVE');
        assert.deepEqual(where.allowedDomain.is.reviewedAt, { not: null });
        return null;
      },
    },
  };
  assert.equal(
    await inspectNotice(db, 'p', () => assert.fail('Unexpected network client')),
    'AWAITING_SOURCE',
  );
});

test('national sync validates official domains, source identity and duplicates', async () => {
  const bundled = JSON.parse(
    await readFile(new URL('../apps/api/official-feed.json', import.meta.url), 'utf8'),
  );
  assert.equal(validateNationalFeed(bundled, bundled).items.length, bundled.items.length);
  const copy = structuredClone(bundled);
  copy.items[0].url = 'https://example.org/fake';
  assert.throws(() => validateNationalFeed(copy, bundled));
  copy.items[0] = copy.items[1];
  assert.throws(() => validateNationalFeed(copy, bundled));
  copy.items = bundled.items;
  copy.sources[0].url = 'https://example.org/';
  assert.throws(() => validateNationalFeed(copy, bundled));
});

test('anonymous requests cannot trigger feed writes or queue workers', async () => {
  const controller = new OfficialFeedController(new OfficialFeedService());
  await assert.rejects(controller.sync(), { status: 401 });
  await assert.rejects(controller.sync('Bearer invalid'), { status: 401 });
  await assert.rejects(controller.classify({}), { status: 401 });
});

test('Gemini selections can only refer to observed candidate IDs', async () => {
  const service = new OfficialFeedService();
  const candidate = {
    id: 0,
    title: 'Transferência para graduação',
    url: 'https://www.prg.ufpb.br/edital/transferencia/',
  };
  const result = await service.select(
    {
      generate: async () => ({
        output: {
          selections: [
            { id: 0, category: 'Transferência' },
            { id: 9, category: 'Transferência' },
          ],
        },
      }),
    },
    'UFPB',
    [candidate],
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].url, candidate.url);
});

test('last valid official feed survives a restart without making a new Gemini call', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'alem-official-feed-'));
  const oldKey = process.env.LLM_PROVIDER_KEY;
  const oldCache = process.env.OFFICIAL_FEED_CACHE_PATH;
  const oldNational = process.env.NATIONAL_OFFICIAL_FEED_PATH;
  process.env.LLM_PROVIDER_KEY = 'test-only';
  process.env.OFFICIAL_FEED_CACHE_PATH = join(folder, 'feed.json');
  process.env.NATIONAL_OFFICIAL_FEED_PATH = join(folder, 'missing-national.json');
  try {
    const first = new OfficialFeedService();
    first.fetchUepbCandidates = async () => [];
    first.fetchPage = async (url) =>
      `<a href="https://${new URL(url).hostname}/edital/transferencia/">Transferência para graduação</a>`;
    first.select = async (_provider, institution, candidates) =>
      institution === 'UFPB'
        ? [
            {
              institution,
              title: candidates[0].title,
              url: candidates[0].url,
              category: 'Transferência',
              checkedAt: new Date().toISOString(),
            },
          ]
        : [];
    await first.refresh();
    assert.equal(first.snapshot().items.length, 1);

    const restarted = new OfficialFeedService();
    restarted.fetchPage = async () => {
      throw new Error('No network expected');
    };
    await restarted.onModuleInit();
    assert.equal(restarted.snapshot().items.length, 1);
    assert.equal(restarted.snapshot().items[0].institution, 'UFPB');
    restarted.onApplicationShutdown();
  } finally {
    if (oldKey === undefined) delete process.env.LLM_PROVIDER_KEY;
    else process.env.LLM_PROVIDER_KEY = oldKey;
    if (oldCache === undefined) delete process.env.OFFICIAL_FEED_CACHE_PATH;
    else process.env.OFFICIAL_FEED_CACHE_PATH = oldCache;
    if (oldNational === undefined) delete process.env.NATIONAL_OFFICIAL_FEED_PATH;
    else process.env.NATIONAL_OFFICIAL_FEED_PATH = oldNational;
    await rm(folder, { recursive: true, force: true });
  }
});

test('serves the national snapshot without Gemini or a database and rejects foreign links', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'alem-national-feed-'));
  const oldPath = process.env.NATIONAL_OFFICIAL_FEED_PATH;
  const oldKey = process.env.LLM_PROVIDER_KEY;
  const path = join(folder, 'official-feed.json');
  process.env.NATIONAL_OFFICIAL_FEED_PATH = path;
  delete process.env.LLM_PROVIDER_KEY;
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      checkedAt: '2026-11-16T00:00:00.000Z',
      sourceCount: 2,
      items: [
        {
          institutionId: 29,
          institution: 'UECE',
          state: 'CE',
          title: 'Ingresso de graduados 2026',
          url: 'https://www.uece.br/ingresso-de-graduados/',
          category: 'Ingresso de graduados',
          sourceUrl: 'https://www.uece.br/',
          checkedAt: '2026-11-16T00:00:00.000Z',
        },
        {
          institutionId: 29,
          institution: 'UECE',
          title: 'Link indevido',
          url: 'https://example.test/edital/',
          category: 'Ingresso de graduados',
          sourceUrl: 'https://www.uece.br/',
          checkedAt: '2026-11-16T00:00:00.000Z',
        },
      ],
    }),
  );
  try {
    const service = new OfficialFeedService();
    await service.onModuleInit();
    assert.equal(service.snapshot().items.length, 1);
    assert.equal(service.snapshot().sourceCount, 6);
    service.onApplicationShutdown();
  } finally {
    if (oldPath === undefined) delete process.env.NATIONAL_OFFICIAL_FEED_PATH;
    else process.env.NATIONAL_OFFICIAL_FEED_PATH = oldPath;
    if (oldKey === undefined) delete process.env.LLM_PROVIDER_KEY;
    else process.env.LLM_PROVIDER_KEY = oldKey;
    await rm(folder, { recursive: true, force: true });
  }
});
