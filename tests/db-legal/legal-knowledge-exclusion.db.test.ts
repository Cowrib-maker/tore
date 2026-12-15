import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  LABOR_LAW_LAW_ID,
  lawIdlessExclusionTitles,
  REPEALED_LABOR_LAW_ID,
  titleNormForStore,
} from "@/engine/citation/canonical-law-titles";
import type { ArchiveService } from "@/engine/data/archive";
import { InMemoryKnowledgeRepository } from "@/engine/knowledge/repository";
import { KnowledgeLegalCorpusRetriever } from "@/infrastructure/ai/knowledge-legal-corpus-retriever";
import { prisma } from "@/infrastructure/database/prisma";
import { PrismaKnowledgeRepository } from "@/infrastructure/repositories/prisma-legal-knowledge-repository";

/**
 * PR1 — CIVIL candidate exclusion on a real PostgreSQL (target: PG 18, builtin
 * C.UTF-8, as on Neon). Exercises the real buildDocumentWhere/searchArticles
 * SQL and the final retrieveLegalQuestion authorities, separately.
 *
 * Requires a migrated, disposable local database named tore_legal_it* (see
 * tests/db-legal/setup-env.ts). Every row this file writes carries the per-run
 * prefix RUN, and only rows with that prefix are ever deleted.
 *
 * Concurrency: the whole file runs under a session-level advisory lock held
 * on a dedicated pg connection, so two runs of this file against the same
 * database are serialized. The lock does NOT protect against other processes
 * that write legal_knowledge_* rows without taking it (ingestion, manual SQL);
 * the retrieval-level isolation check below still guards against that.
 */
const ADVISORY_LOCK_KEY = "tore:pr1-legal-knowledge-exclusion-it";
const RUN = `pr1it-${randomUUID().slice(0, 8)}`;
const DOCUMENT_PREFIX = `${RUN}-doc-`;
const ARCHIVE_PREFIX = `${RUN}-arch-`;
const REQUIRE_NEON_LOCALE = process.env.LEGAL_DB_REQUIRE_NEON_LOCALE === "1";

const CIVIL_QUESTION =
  "Гэрээг цуцлах үндэслэл нь байгууллага татан буугдсан эсвэл орон тоо хасагдсан байж болох уу?";
const DISMISSAL =
  "Байгууллага татан буугдсан, орон тоо хасагдсан бол ажил олгогч гэрээг цуцлах үндэслэлтэй.";
const CIVIL_TEXT =
  "Байгууллага хасагдсан нь гэрээг цуцлах үндэслэл болох эсэхийг талууд тохиролцоно.";
const LABOR_QUESTION = "Ажил олгогч байгууллага хасагдсан үед хөдөлмөрийн гэрээг цуцлах уу?";
const LABOR_TEXT =
  "Байгууллага татан буугдсан, орон тоо хасагдсан бол ажил олгогч хөдөлмөрийн гэрээг цуцална.";

const LABOR_TITLE = "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/";
const LABOR_TITLE_DOUBLE_SPACE = "ХӨДӨЛМӨРИЙН  ТУХАЙ";
const NBSP = String.fromCharCode(0xa0);

// searchArticles / findById never touch the archive service (only save() does).
const repository = new PrismaKnowledgeRepository({} as ArchiveService, prisma);
const retriever = new KnowledgeLegalCorpusRetriever(repository);

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const documentIdOf = (key: string) => `${DOCUMENT_PREFIX}${key}`;
const urlOf = (key: string) => `https://legalinfo.mn/mn/detail?test=${RUN}-${key}`;

type Fixture = {
  key: string;
  lawId: string | null;
  title: string;
  articles: { number: string; text: string; order: number }[];
};

/**
 * One archive + one document (+ its articles) per fixture. Unique per fixture:
 * archive sha256 / content_sha256 and (connector_id, original_url,
 * archive_version); document content_sha256 and (source_url, content_sha256).
 */
async function seed(fixture: Fixture): Promise<void> {
  const documentId = documentIdOf(fixture.key);
  const archiveId = `${ARCHIVE_PREFIX}${fixture.key}`;
  const url = urlOf(fixture.key);
  const contentSha256 = sha(`content:${documentId}`);
  await prisma.legalSourceArchive.create({
    data: {
      id: archiveId,
      connectorId: "pr1-integration-test",
      source: "legalinfo",
      sourceId: RUN,
      lawId: fixture.lawId,
      jurisdiction: "MN",
      authority: "test",
      sourceType: "LAW",
      originalUrl: url,
      fetchedAt: new Date("2026-01-01T00:00:00.000Z"),
      sha256: sha(`raw:${documentId}`),
      contentSha256,
      checksumVerified: true,
      mimeType: "text/html",
      byteSize: 1,
      archiveVersion: 1,
      storageKey: `test/${documentId}`,
      originalFileName: `${documentId}.html`,
    },
  });
  await prisma.legalKnowledgeDocument.create({
    data: {
      id: documentId,
      sourceId: RUN,
      sourceUrl: url,
      lawId: fixture.lawId,
      title: fixture.title,
      kind: "HTML",
      language: "mn",
      jurisdiction: "MN",
      documentType: "LAW",
      articleCount: fixture.articles.length,
      chunkCount: 0,
      contentSha256,
      archiveId,
      ingestedAt: new Date("2026-01-01T00:00:00.000Z"),
      articles: {
        createMany: {
          data: fixture.articles.map((article) => ({
            articleNumber: article.number,
            title: `${article.number} дүгээр зүйл`,
            text: article.text,
            order: article.order,
          })),
        },
      },
    },
  });
}

/** Deletes this run's rows only: documents first (articles/chunks cascade), then archives (FK is Restrict). */
async function cleanupRun(): Promise<void> {
  await prisma.legalKnowledgeDocument.deleteMany({ where: { id: { startsWith: DOCUMENT_PREFIX } } });
  await prisma.legalSourceArchive.deleteMany({ where: { id: { startsWith: ARCHIVE_PREFIX } } });
}

function one(key: string, lawId: string | null, title: string, order: number, text = DISMISSAL): Fixture {
  return { key, lawId, title, articles: [{ number: "1", text, order }] };
}

function many(key: string, lawId: string | null, title: string, count: number, from = 0, text = DISMISSAL): Fixture {
  return {
    key,
    lawId,
    title,
    articles: Array.from({ length: count }, (_, index) => ({
      number: String(from + index + 1),
      text,
      order: from + index,
    })),
  };
}

/** The CIVIL open-question store query the retriever issues, scoped to this run's rows. */
function civilSearch() {
  return {
    text: CIVIL_QUESTION,
    domain: "CIVIL" as const,
    sourceId: RUN, // only this run's rows — other data cannot affect this level
    excludeLawIds: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID],
    excludeLawIdlessTitles: lawIdlessExclusionTitles(LABOR_LAW_LAW_ID),
    jurisdiction: "MN",
    officialSourceKinds: "all" as const,
    limit: 50,
  };
}

async function citedUrls(question: string): Promise<string[]> {
  const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });
  return result.kind === "retrieved" ? result.authorities.map((authority) => authority.sourceUrl ?? "") : [];
}

type ReportLine = { case: string; sql: string; retrieval: string };
const report: ReportLine[] = [];
function reportLine(caseName: string): ReportLine {
  let line = report.find((entry) => entry.case === caseName);
  if (!line) {
    line = { case: caseName, sql: "-", retrieval: "-" };
    report.push(line);
  }
  return line;
}

// ── fixture matrix ────────────────────────────────────────────────────────
type Case = {
  id: string;
  fixture: Fixture;
  sql: "excluded" | "kept";
  cited: boolean;
  note: string;
};
const MATRIX: Case[] = [
  { id: "1", fixture: one("m1-null-labor", null, LABOR_TITLE, 1), sql: "excluded", cited: false, note: "NULL + canonical Labor title" },
  { id: "2", fixture: one("m2-empty-labor", "", LABOR_TITLE, 2), sql: "excluded", cited: false, note: "'' + canonical Labor title" },
  { id: "3", fixture: one("m3-null-civil", null, "ИРГЭНИЙ ХУУЛЬ", 3), sql: "kept", cited: true, note: "NULL + Civil Code" },
  { id: "4", fixture: one("m4-null-other", null, "ХӨДӨЛМӨРИЙН АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ", 4), sql: "kept", cited: true, note: "NULL + other law" },
  { id: "5", fixture: one("m5-current-id", LABOR_LAW_LAW_ID, LABOR_TITLE, 5), sql: "excluded", cited: false, note: "lawId 16230709635751" },
  { id: "6", fixture: one("m6-repealed-id", REPEALED_LABOR_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", 6), sql: "excluded", cited: false, note: "lawId 565" },
  { id: "7", fixture: one("m7-other-id", "777", "ХӨДӨЛМӨРИЙН ТУХАЙ", 7), sql: "kept", cited: false, note: "lawId 777 + Labor title (post-filter drops)" },
  { id: "8a", fixture: one("m8a-repeal", null, "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", 8), sql: "kept", cited: false, note: "NULL + repealing act" },
  { id: "8b", fixture: one("m8b-implementing", null, "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /ШИНЭЧИЛСЭН НАЙРУУЛГА/-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ", 9), sql: "kept", cited: false, note: "NULL + implementing act" },
  { id: "9", fixture: one("m9-lowercase", null, "хөдөлмөрийн тухай хууль", 10), sql: "excluded", cited: false, note: "lower-case Cyrillic title" },
  { id: "10", fixture: one("m10-double-space", null, LABOR_TITLE_DOUBLE_SPACE, 11), sql: "excluded", cited: false, note: "double space (title_norm)" },
];
const caseName = (row: Case) => `${row.id} ${row.note}`;

// ── run-wide advisory lock ───────────────────────────────────────────────
// A dedicated pg.Client, not the Prisma pool: a session-level lock belongs to
// one connection, and a pooled connection could be handed to another query or
// released while still holding it. If the process dies, the connection closes
// and PostgreSQL releases the lock by itself.
let lockClient: Client | null = null;
let lockHeld = false;

beforeAll(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  lockClient = client;
  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext($1))", [ADVISORY_LOCK_KEY]);
  lockHeld = true;
});

afterAll(async () => {
  try {
    // Cleanup runs while the lock is still held (Vitest runs afterAll even
    // when beforeAll failed; only this run's prefixed rows are touched).
    await cleanupRun();
    console.table(report);
  } finally {
    const client = lockClient;
    lockClient = null;
    if (client) {
      try {
        if (lockHeld) {
          await client.query("SELECT pg_advisory_unlock(hashtext($1))", [ADVISORY_LOCK_KEY]);
          lockHeld = false;
        }
      } finally {
        await client.end();
      }
    }
  }
});

describe("environment — PostgreSQL version and Cyrillic case folding", () => {
  it("reports the locale and folds Cyrillic case in ILIKE", async () => {
    const [env] = await prisma.$queryRaw<
      {
        server_version_num: string;
        datlocprovider: string;
        datlocale: string | null;
        datctype: string;
        oe: boolean;
        ue: boolean;
        title: boolean;
      }[]
    >`
      SELECT current_setting('server_version_num')              AS server_version_num,
             d.datlocprovider::text                              AS datlocprovider,
             to_jsonb(d) ->> 'datlocale'                         AS datlocale,
             d.datctype                                          AS datctype,
             ('Ө' ILIKE 'ө')                                     AS oe,
             ('Ү' ILIKE 'ү')                                     AS ue,
             ('ХӨДӨЛМӨРИЙН ТУХАЙ' ILIKE 'хөдөлмөрийн тухай')     AS title
      FROM pg_database d WHERE d.datname = current_database()`;
    console.info("[pr1-it] database locale", env);

    expect(env).toBeDefined();
    expect(env?.oe && env.ue && env.title).toBe(true);
    if (REQUIRE_NEON_LOCALE) {
      expect(Number(env?.server_version_num)).toBeGreaterThanOrEqual(180000);
      expect(env?.datlocprovider).toBe("b");
      expect(env?.datlocale).toBe("C.UTF-8");
      expect(env?.datctype).toBe("C.UTF-8");
    }
  });
});

describe("SQL level — searchArticles with the CIVIL exclusion parameters", () => {
  beforeAll(async () => {
    for (const row of MATRIX) await seed(row.fixture);
  });
  afterAll(async () => {
    await cleanupRun();
  });

  it.each(MATRIX)("case $id ($note): $sql", async (row) => {
    const hits = await repository.searchArticles(civilSearch());
    const kept = hits.some((hit) => hit.documentId === documentIdOf(row.fixture.key));
    reportLine(caseName(row)).sql = kept ? "kept" : "excluded";
    expect(kept ? "kept" : "excluded").toBe(row.sql);
  });
});

describe("retrieval level — retrieveLegalQuestion final authorities", () => {
  beforeAll(async () => {
    // Runs after the run-wide advisory lock is held. retrieveLegalQuestion
    // cannot be scoped to this run, so the corpus must hold nothing but this
    // run's rows — not even another run's leftover test rows.
    expect(lockHeld).toBe(true);
    const foreignDocuments = await prisma.legalKnowledgeDocument.count({
      where: { NOT: { id: { startsWith: DOCUMENT_PREFIX } } },
    });
    if (foreignDocuments > 0) {
      throw new Error(
        `legal_knowledge_documents holds ${foreignDocuments} row(s) outside run ${RUN}; ` +
          "retrieval results cannot be isolated. Use a fresh throwaway database.",
      );
    }
  });
  afterAll(async () => {
    await cleanupRun();
  });

  it.each(MATRIX)("case $id ($note) alone: cited = $cited", async (row) => {
    try {
      await seed(row.fixture);
      const cited = (await citedUrls(CIVIL_QUESTION)).includes(urlOf(row.fixture.key));
      reportLine(caseName(row)).retrieval = cited ? "cited" : "not cited";
      expect(cited).toBe(row.cited);
    } finally {
      await cleanupRun();
    }
  });

  it("W1: 60 lawId-less canonical Labor rows fill the window; the Civil Code is still cited", async () => {
    try {
      await seed(many("w1-labor", null, LABOR_TITLE, 60));
      await seed(one("w1-civil", "299", "ИРГЭНИЙ ХУУЛЬ", 500, CIVIL_TEXT));
      const cited = await citedUrls(CIVIL_QUESTION);
      const line = reportLine("W1 60 NULL canonical + Civil");
      line.sql = "labor rows excluded";
      line.retrieval = cited.length ? cited.join(" ") : "none";
      expect(cited).toEqual([urlOf("w1-civil")]);
    } finally {
      await cleanupRun();
    }
  });

  it("W2: 20 lawId-tagged + 60 lawId-less Labor rows; the Civil Code is still cited", async () => {
    try {
      await seed(many("w2-labor-id", LABOR_LAW_LAW_ID, LABOR_TITLE, 20));
      await seed(many("w2-labor-null", null, LABOR_TITLE, 60, 20));
      await seed(one("w2-civil", "299", "ИРГЭНИЙ ХУУЛЬ", 500, CIVIL_TEXT));
      const cited = await citedUrls(CIVIL_QUESTION);
      const line = reportLine("W2 20 id + 60 NULL + Civil");
      line.sql = "labor rows excluded";
      line.retrieval = cited.length ? cited.join(" ") : "none";
      expect(cited).toEqual([urlOf("w2-civil")]);
    } finally {
      await cleanupRun();
    }
  });

  // ── W3 family: lawId-less Labor Law titles with whitespace variants ──────
  // Fixed by the generated column title_norm (migration
  // 20261213120000_add_legal_knowledge_title_norm): the SQL exclusion compares
  // title_norm exactly, so these 60 rows no longer fill the candidate window.
  it.each([
    ["W3", "w3-2sp", "double space", LABOR_TITLE_DOUBLE_SPACE],
    ["W3b", "w3b-tab", "tab + revised-edition suffix", "ХӨДӨЛМӨРИЙН\tТУХАЙ /Шинэчилсэн найруулга/"],
    ["W3c", "w3c-outer", "leading/trailing whitespace", "  хөдөлмөрийн тухай хууль  "],
    ["W3d", "w3d-nbsp", "NBSP (PostgreSQL [[:space:]] under the live locale)", `ХӨДӨЛМӨРИЙН${NBSP}ТУХАЙ`],
  ])("%s: 60 lawId-less Labor rows (%s, %s) are excluded and the Civil Code is cited", async (id, key, note, title) => {
    try {
      await seed(many(`${key}-labor`, null, title, 60));
      await seed(one(`${key}-civil`, "299", "ИРГЭНИЙ ХУУЛЬ", 500, CIVIL_TEXT));
      const hits = await repository.searchArticles({ ...civilSearch(), limit: 12 });
      const laborKept = hits.some((hit) => hit.documentId === documentIdOf(`${key}-labor`));
      const cited = await citedUrls(CIVIL_QUESTION);
      const line = reportLine(`${id} 60 NULL ${note} + Civil`);
      line.sql = laborKept ? "labor rows kept" : "labor rows excluded";
      line.retrieval = cited.length ? cited.join(" ") : "none";
      expect(laborKept).toBe(false);
      expect(cited).toEqual([urlOf(`${key}-civil`)]);
    } finally {
      await cleanupRun();
    }
  });

  it("N1: a lawId-less ХАБЭА title with a double space stays a candidate and is cited", async () => {
    try {
      await seed(one("n1-safety-2sp", null, "ХӨДӨЛМӨРИЙН  АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ", 1));
      const hits = await repository.searchArticles(civilSearch());
      const kept = hits.some((hit) => hit.documentId === documentIdOf("n1-safety-2sp"));
      const cited = await citedUrls(CIVIL_QUESTION);
      const line = reportLine("N1 NULL ХАБЭА (double space)");
      line.sql = kept ? "kept" : "excluded";
      line.retrieval = cited.includes(urlOf("n1-safety-2sp")) ? "cited" : "not cited";
      expect(kept).toBe(true);
      expect(cited).toEqual([urlOf("n1-safety-2sp")]);
    } finally {
      await cleanupRun();
    }
  });

  it("N2: a lawId-less repealing act with a double space is kept in SQL and rejected by the post-filter", async () => {
    try {
      await seed(one("n2-repeal-2sp", null, "ХӨДӨЛМӨРИЙН ТУХАЙ  ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", 1));
      const hits = await repository.searchArticles(civilSearch());
      const kept = hits.some((hit) => hit.documentId === documentIdOf("n2-repeal-2sp"));
      const cited = await citedUrls(CIVIL_QUESTION);
      const line = reportLine("N2 NULL repealing act (double space)");
      line.sql = kept ? "kept" : "excluded";
      line.retrieval = cited.length ? "cited" : "not cited";
      expect(kept).toBe(true);
      expect(cited).toEqual([]);
    } finally {
      await cleanupRun();
    }
  });

  it("N3: the lawId-tagged Labor Law with a double-space title is still cited for a labor question", async () => {
    try {
      await seed(one("n3-labor-id-2sp", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН  ТУХАЙ /Шинэчилсэн найруулга/", 0, LABOR_TEXT));
      const cited = await citedUrls(LABOR_QUESTION);
      const line = reportLine("N3 labor question, id-tagged Labor Law (double space)");
      line.sql = "lawId-scoped";
      line.retrieval = cited.length ? cited.join(" ") : "none";
      expect(cited).toEqual([urlOf("n3-labor-id-2sp")]);
    } finally {
      await cleanupRun();
    }
  });

  it("U1: PostgreSQL title_norm equals titleNormForStore, and SQL and in-memory filters keep the same documents", async () => {
    const fixtures: [string, string | null, string][] = [
      ["u1-null-canonical", null, LABOR_TITLE],
      ["u1-empty-canonical", "", "ХӨДӨЛМӨРИЙН ТУХАЙ"],
      ["u1-2sp", null, LABOR_TITLE_DOUBLE_SPACE],
      ["u1-tab", null, "ХӨДӨЛМӨРИЙН\tТУХАЙ /Шинэчилсэн найруулга/"],
      ["u1-outer", null, "  хөдөлмөрийн тухай хууль  "],
      ["u1-nbsp", null, `ХӨДӨЛМӨРИЙН${NBSP}ТУХАЙ`],
      ["u1-civil", null, "ИРГЭНИЙ ХУУЛЬ"],
      ["u1-safety", null, "ХӨДӨЛМӨРИЙН  АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ"],
      ["u1-repeal", null, "ХӨДӨЛМӨРИЙН ТУХАЙ  ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ"],
      ["u1-implementing", null, "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /ШИНЭЧИЛСЭН НАЙРУУЛГА/-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ"],
      ["u1-current-id", LABOR_LAW_LAW_ID, LABOR_TITLE],
      ["u1-repealed-id", REPEALED_LABOR_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ"],
      ["u1-other-id", "777", "ХӨДӨЛМӨРИЙН ТУХАЙ"],
    ];
    try {
      for (const [index, [key, lawId, title]] of fixtures.entries()) {
        await seed(one(key, lawId, title, index));
      }

      // Generated column vs its TypeScript mirror, on the live locale.
      const stored = await prisma.legalKnowledgeDocument.findMany({
        where: { id: { startsWith: DOCUMENT_PREFIX } },
        select: { id: true, title: true, titleNorm: true },
      });
      const mismatches = stored.filter((row) => row.titleNorm !== titleNormForStore(row.title)).map((row) => row.id);

      const sqlKept = new Set((await repository.searchArticles(civilSearch())).map((hit) => hit.documentId));
      const memory = new InMemoryKnowledgeRepository();
      for (const [key] of fixtures) {
        const document = await repository.findById(documentIdOf(key));
        if (document) await memory.save(document);
      }
      const { sourceId: _scoped, ...unscoped } = civilSearch();
      void _scoped;
      const memoryKept = new Set((await memory.searchArticles(unscoped)).map((hit) => hit.documentId));

      const line = reportLine("U1 title_norm = titleNormForStore; SQL = in-memory");
      line.sql = `${sqlKept.size} kept, title_norm mismatches: ${mismatches.length}`;
      line.retrieval = [...sqlKept].sort().join(",") === [...memoryKept].sort().join(",") ? "in-memory identical" : "in-memory DIFFERS";

      expect(mismatches).toEqual([]);
      expect([...memoryKept].sort()).toEqual([...sqlKept].sort());
      expect([...sqlKept].sort()).toEqual(
        ["u1-civil", "u1-implementing", "u1-other-id", "u1-repeal", "u1-safety"].map(documentIdOf).sort(),
      );
    } finally {
      await cleanupRun();
    }
  });

  it("L1: the Labor Law's own search ignores lawId-less rows and cites the lawId-tagged Labor Law", async () => {
    try {
      await seed(many("l1-labor-null", null, LABOR_TITLE, 60, 0, LABOR_TEXT));
      await seed(one("l1-labor-id", LABOR_LAW_LAW_ID, LABOR_TITLE, 900, LABOR_TEXT));
      const cited = await citedUrls(LABOR_QUESTION);
      const line = reportLine("L1 labor question, 60 NULL + 1 id");
      line.sql = "lawId-scoped";
      line.retrieval = cited.length ? cited.join(" ") : "none";
      expect(cited).toEqual([urlOf("l1-labor-id")]);
    } finally {
      await cleanupRun();
    }
  });
});
