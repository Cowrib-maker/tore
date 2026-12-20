import { describe, expect, it } from "vitest";

import type { ArchiveService } from "@/engine/data/archive";
import {
  LABOR_LAW_LAW_ID,
  lawIdlessExclusionTitleNorms,
  lawIdlessExclusionTitles,
  REPEALED_LABOR_LAW_ID,
  titleNormForStore,
} from "@/engine/citation/canonical-law-titles";
import { KnowledgeDocumentKind } from "@/engine/knowledge";
import { InMemoryKnowledgeRepository } from "@/engine/knowledge/repository";
import type { StoredKnowledgeDocument } from "@/engine/knowledge/types";
import type { PrismaDbClient } from "@/infrastructure/database/prisma-client";
import { KnowledgeLegalCorpusRetriever } from "@/infrastructure/ai/knowledge-legal-corpus-retriever";
import { PrismaKnowledgeRepository } from "@/infrastructure/repositories/prisma-legal-knowledge-repository";

/**
 * M2 regression at the Prisma query level: the CIVIL open-question search
 * takes a bounded candidate set (`take`) ordered by article order, then
 * keeps `limit` hits. Labor Law articles also pass the CIVIL title filter
 * ("хөдөлмөр"), so when the first candidates were all Labor Law articles,
 * the post-search civil-only filter left nothing and a Civil Code match
 * further down was never seen. The Labor Law ids must be excluded in the
 * SQL WHERE itself.
 *
 * The fake client below evaluates the real `where` objects the repository
 * builds (AND / OR / NOT, equality, null, contains+insensitive, in, notIn
 * with SQL NULL semantics) and applies `orderBy order asc` + `take`, so the
 * test exercises the repository's actual query, not an in-memory shortcut.
 * Case-insensitive `contains` is simulated with toLocaleLowerCase, i.e. a
 * Postgres locale where ILIKE folds Cyrillic.
 */
type Row = Record<string, unknown>;

const NBSP = String.fromCharCode(0xa0);

/**
 * Stand-in for the generated column title_norm =
 * lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g'))). Written
 * independently of titleNormForStore (Unicode property escape instead of the
 * explicit White_Space list) so the two cross-check each other.
 */
function generatedTitleNorm(title: string): string {
  return title.replace(/\p{White_Space}+/gu, " ").replace(/^ +| +$/g, "").toLowerCase();
}

function lower(value: unknown): string {
  return String(value).toLocaleLowerCase("mn-MN");
}

function fieldMatches(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== "object") return value === condition;
  const c = condition as Record<string, unknown>;
  if ("notIn" in c) {
    // SQL: NULL NOT IN (...) is NULL → the row is not returned.
    return value !== null && value !== undefined && !(c.notIn as unknown[]).includes(value);
  }
  if ("in" in c) return (c.in as unknown[]).includes(value);
  if ("contains" in c) return value !== null && value !== undefined && lower(value).includes(lower(c.contains));
  if ("equals" in c) return value !== null && value !== undefined && lower(value) === lower(c.equals);
  if ("lte" in c) return value !== null && value !== undefined && String(value) <= String(c.lte);
  if ("gte" in c) return value !== null && value !== undefined && String(value) >= String(c.gte);
  throw new Error(`unsupported condition ${JSON.stringify(condition)}`);
}

function matches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([key, condition]) => {
    if (key === "AND") return (condition as unknown[]).every((part) => matches(row, part));
    if (key === "OR") return (condition as unknown[]).some((part) => matches(row, part));
    if (key === "NOT") {
      const parts = Array.isArray(condition) ? condition : [condition];
      return parts.every((part) => !matches(row, part));
    }
    if (key === "document") return matches(row.document as Row, condition);
    return fieldMatches(row[key], condition);
  });
}

function documentRow(input: { id: string; lawId: string | null; title: string; articles: { number: string; text: string; order: number }[] }) {
  const url = `https://legalinfo.mn/mn/detail?lawId=${input.lawId ?? input.id}`;
  const articles = input.articles.map((article) => ({
    id: `${input.id}-art-${article.number}`,
    documentId: input.id,
    articleNumber: article.number,
    title: `${article.number} дүгээр зүйл`,
    text: article.text,
    order: article.order,
  }));
  return {
    id: input.id,
    sourceId: "legalinfo",
    sourceUrl: url,
    lawId: input.lawId,
    title: input.title,
    titleNorm: generatedTitleNorm(input.title),
    kind: "HTML",
    language: "mn",
    jurisdiction: "MN",
    documentType: "LAW",
    articleCount: articles.length,
    chunkCount: 0,
    contentSha256: `content-${input.id}`,
    archiveId: `arch-${input.id}`,
    archive: { sha256: `sha-${input.id}`, contentSha256: `content-${input.id}` },
    version: 1,
    validFrom: null,
    validTo: null,
    sourceVersion: null,
    ingestedAt: new Date("2026-01-01T00:00:00.000Z"),
    articles,
    chunks: [],
  };
}

function fakeDb(documents: ReturnType<typeof documentRow>[]) {
  const articleRows = documents.flatMap((document) =>
    document.articles.map((article) => ({ ...article, document })),
  );
  const articleCalls: unknown[] = [];
  const db = {
    legalKnowledgeArticle: {
      findMany: async (args: { where: unknown; take?: number }) => {
        articleCalls.push(args.where);
        return articleRows
          .filter((row) => matches(row as Row, args.where))
          .sort((a, b) => a.order - b.order)
          .slice(0, args.take ?? articleRows.length);
      },
    },
    legalKnowledgeChunk: { findMany: async () => [] },
    legalKnowledgeDocument: {
      findUnique: async (args: { where: { id: string } }) =>
        documents.find((document) => document.id === args.where.id) ?? null,
      findMany: async (args: { where: { id: { in: string[] } } }) =>
        documents.filter((document) => args.where.id.in.includes(document.id)),
    },
  };
  return { db: db as unknown as PrismaDbClient, articleCalls };
}

const QUESTION = "Гэрээг цуцлах үндэслэл нь байгууллага татан буугдсан эсвэл орон тоо хасагдсан байж болох уу?";
// Contains the question's two strongest terms (байгууллага, хасагдсан), so it passes the SQL text filter.
const DISMISSAL = "Байгууллага татан буугдсан, орон тоо хасагдсан бол ажил олгогч гэрээг цуцлах үндэслэлтэй.";

function corpus() {
  // 60 Labor Law articles (orders 0–59) fill the whole candidate window
  // (take = limit 12 × 5); the matching Civil Code article sits at order 500.
  const labor = documentRow({
    id: "labor-2021",
    lawId: LABOR_LAW_LAW_ID,
    title: "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/",
    articles: Array.from({ length: 60 }, (_, index) => ({ number: String(index + 1), text: DISMISSAL, order: index })),
  });
  const civil = documentRow({
    id: "civil-299",
    lawId: "299",
    title: "ИРГЭНИЙ ХУУЛЬ",
    articles: [{ number: "308", text: "Байгууллага хасагдсан нь гэрээг цуцлах үндэслэл болох эсэхийг талууд тохиролцоно.", order: 500 }],
  });
  return { labor, civil };
}

describe("PrismaKnowledgeRepository — CIVIL candidates exclude Labor Law ids in SQL (M2)", () => {
  it("a civil-only open question still reaches the Civil Code when the first 60 candidates are Labor Law articles", async () => {
    const { labor, civil } = corpus();
    const { db } = fakeDb([labor, civil]);
    const retriever = new KnowledgeLegalCorpusRetriever(
      new PrismaKnowledgeRepository({} as ArchiveService, db),
    );

    const result = await retriever.retrieveLegalQuestion({ question: QUESTION, query: QUESTION, locator: null });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.title)).toEqual(["ИРГЭНИЙ ХУУЛЬ"]);
    }
  });

  it("puts a NULL-safe lawId exclusion into the document WHERE of the CIVIL search", async () => {
    const { labor, civil } = corpus();
    const { db, articleCalls } = fakeDb([labor, civil]);
    const retriever = new KnowledgeLegalCorpusRetriever(
      new PrismaKnowledgeRepository({} as ArchiveService, db),
    );

    await retriever.retrieveLegalQuestion({ question: QUESTION, query: QUESTION, locator: null });

    expect(JSON.stringify(articleCalls)).toContain(
      JSON.stringify({ OR: [{ lawId: null }, { lawId: { notIn: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID] } }] }),
    );
  });

  it("excludeLawIds keeps documents without lawId (SQL NULL NOT IN would drop them)", async () => {
    const lawIdLess = documentRow({
      id: "no-law-id",
      lawId: null,
      title: "ИРГЭНИЙ ХУУЛЬ",
      articles: [{ number: "308", text: DISMISSAL, order: 0 }],
    });
    const { labor } = corpus();
    const { db } = fakeDb([labor, lawIdLess]);
    const repository = new PrismaKnowledgeRepository({} as ArchiveService, db);

    const hits = await repository.searchArticles({
      text: QUESTION,
      domain: "CIVIL",
      excludeLawIds: [LABOR_LAW_LAW_ID],
      jurisdiction: "MN",
      officialSourceKinds: "all",
      limit: 12,
    });

    expect(hits.map((hit: { documentId: string }) => hit.documentId)).toEqual(["no-law-id"]);
  });
});

describe("PrismaKnowledgeRepository — lawId-less Labor Law rows are excluded from CIVIL candidates by exact title (M2b)", () => {
  const laborTitle = "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/";
  const laborRows = (count: number, lawId: string | null, id: string, from = 0) =>
    documentRow({
      id,
      lawId,
      title: laborTitle,
      articles: Array.from({ length: count }, (_, index) => ({ number: String(from + index + 1), text: DISMISSAL, order: from + index })),
    });

  async function askCivil(documents: ReturnType<typeof documentRow>[]) {
    const { db, articleCalls } = fakeDb(documents);
    const retriever = new KnowledgeLegalCorpusRetriever(new PrismaKnowledgeRepository({} as ArchiveService, db));
    const result = await retriever.retrieveLegalQuestion({ question: QUESTION, query: QUESTION, locator: null });
    return { result, articleCalls };
  }

  it("60 lawId-less Labor Law articles filling the candidate window no longer hide the Civil Code", async () => {
    const { result } = await askCivil([laborRows(60, null, "labor-no-id"), corpus().civil]);

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.title)).toEqual(["ИРГЭНИЙ ХУУЛЬ"]);
    }
  });

  it("a window mixing lawId-tagged and lawId-less Labor Law articles still reaches the Civil Code", async () => {
    const { result } = await askCivil([
      laborRows(20, LABOR_LAW_LAW_ID, "labor-with-id"),
      laborRows(60, null, "labor-no-id", 20),
      corpus().civil,
    ]);

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.title)).toEqual(["ИРГЭНИЙ ХУУЛЬ"]);
    }
  });

  it("puts an exact title_norm IN exclusion limited to lawId-less rows into the CIVIL WHERE", async () => {
    const { articleCalls } = await askCivil([corpus().civil]);
    const where = JSON.stringify(articleCalls);

    expect(where).toContain('{"NOT":{"AND":[{"OR":[{"lawId":null},{"lawId":""}]}');
    expect(where).toContain(JSON.stringify({ titleNorm: { in: lawIdlessExclusionTitleNorms(LABOR_LAW_LAW_ID) } }));
    // No pattern match on title_norm at all, and no Labor Law title pattern
    // (the CIVIL domain filter's own `title contains` hints are unrelated).
    expect(where).not.toMatch(/"titleNorm":\{"(?:contains|startsWith|endsWith)":/u);
    expect(where).not.toMatch(/"title":\{"(?:contains|startsWith|endsWith)":"ХӨДӨЛМӨРИЙН/u);
  });

  it("drops only lawId-less rows titled exactly as the Labor Law; other laws and satellite acts stay candidates", async () => {
    const keep = [
      documentRow({ id: "civil-no-id", lawId: null, title: "ИРГЭНИЙ ХУУЛЬ", articles: [{ number: "1", text: DISMISSAL, order: 1 }] }),
      documentRow({ id: "safety-no-id", lawId: null, title: "ХӨДӨЛМӨРИЙН АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 2 }] }),
      documentRow({ id: "repeal-no-id", lawId: null, title: "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 3 }] }),
      documentRow({ id: "implementing-no-id", lawId: null, title: "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /ШИНЭЧИЛСЭН НАЙРУУЛГА/-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 4 }] }),
      documentRow({ id: "labor-title-other-id", lawId: "777", title: "ХӨДӨЛМӨРИЙН ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 5 }] }),
    ];
    const drop = [
      documentRow({ id: "labor-upper", lawId: null, title: "ХӨДӨЛМӨРИЙН ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 6 }] }),
      documentRow({ id: "labor-lower", lawId: null, title: "хөдөлмөрийн тухай хууль", articles: [{ number: "1", text: DISMISSAL, order: 7 }] }),
      documentRow({ id: "labor-revised", lawId: null, title: laborTitle, articles: [{ number: "1", text: DISMISSAL, order: 8 }] }),
    ];
    const { db } = fakeDb([...keep, ...drop]);
    const repository = new PrismaKnowledgeRepository({} as ArchiveService, db);

    const hits = await repository.searchArticles({
      text: QUESTION,
      domain: "CIVIL",
      excludeLawIds: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID],
      excludeLawIdlessTitles: lawIdlessExclusionTitles(LABOR_LAW_LAW_ID),
      jurisdiction: "MN",
      officialSourceKinds: "all",
      limit: 12,
    });

    expect(new Set(hits.map((hit: { documentId: string }) => hit.documentId))).toEqual(new Set(keep.map((row) => row.id)));
  });

  it("the Labor Law's own search is unaffected: no title exclusion, and lawId-less rows cannot crowd out the lawId-tagged Labor Law", async () => {
    const laborQuestion = "Ажил олгогч байгууллага хасагдсан үед хөдөлмөрийн гэрээг цуцлах уу?";
    const laborText = "Байгууллага татан буугдсан, орон тоо хасагдсан бол ажил олгогч хөдөлмөрийн гэрээг цуцална.";
    const lawIdLess = documentRow({
      id: "labor-no-id",
      lawId: null,
      title: laborTitle,
      articles: Array.from({ length: 60 }, (_, index) => ({ number: String(index + 1), text: laborText, order: index })),
    });
    const tagged = documentRow({ id: "labor-with-id", lawId: LABOR_LAW_LAW_ID, title: laborTitle, articles: [{ number: "80", text: laborText, order: 900 }] });
    const { db, articleCalls } = fakeDb([lawIdLess, tagged]);
    const retriever = new KnowledgeLegalCorpusRetriever(new PrismaKnowledgeRepository({} as ArchiveService, db));

    const result = await retriever.retrieveLegalQuestion({ question: laborQuestion, query: laborQuestion, locator: null });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.sourceUrl ?? authority.title)).toEqual([
        `https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`,
      ]);
    }
    expect(JSON.stringify(articleCalls)).not.toContain('"lawId":""');
  });
});

describe("W3 — lawId-less Labor Law titles with whitespace variants are excluded via title_norm", () => {
  const CIVIL_URL = "https://legalinfo.mn/mn/detail?lawId=299";
  const laborRowsTitled = (title: string, count = 60, id = "labor-variant") =>
    documentRow({
      id,
      lawId: null,
      title,
      articles: Array.from({ length: count }, (_, index) => ({ number: String(index + 1), text: DISMISSAL, order: index })),
    });

  async function civilAuthorities(documents: ReturnType<typeof documentRow>[]) {
    const { db } = fakeDb(documents);
    const retriever = new KnowledgeLegalCorpusRetriever(new PrismaKnowledgeRepository({} as ArchiveService, db));
    const result = await retriever.retrieveLegalQuestion({ question: QUESTION, query: QUESTION, locator: null });
    return result.kind === "retrieved" ? result.authorities.map((authority) => authority.sourceUrl ?? authority.title) : [];
  }

  async function civilSqlKept(documents: ReturnType<typeof documentRow>[]) {
    const { db } = fakeDb(documents);
    const hits = await new PrismaKnowledgeRepository({} as ArchiveService, db).searchArticles({
      text: QUESTION,
      domain: "CIVIL",
      excludeLawIds: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID],
      excludeLawIdlessTitles: lawIdlessExclusionTitles(LABOR_LAW_LAW_ID),
      jurisdiction: "MN",
      officialSourceKinds: "all",
      limit: 50,
    });
    return new Set(hits.map((hit: { documentId: string }) => hit.documentId));
  }

  it.each([
    ["W3 double space", "ХӨДӨЛМӨРИЙН  ТУХАЙ"],
    ["W3b tab + revised-edition suffix", "ХӨДӨЛМӨРИЙН\tТУХАЙ /Шинэчилсэн найруулга/"],
    ["W3c leading/trailing whitespace", "  хөдөлмөрийн тухай хууль  "],
    ["W3d NBSP", `ХӨДӨЛМӨРИЙН${NBSP}ТУХАЙ`],
  ])("%s: 60 lawId-less rows no longer starve the window — the Civil Code is cited", async (_name, title) => {
    expect(await civilAuthorities([laborRowsTitled(title), corpus().civil])).toEqual([CIVIL_URL]);
  });

  it("N1: a lawId-less ХАБЭА title with a double space stays a candidate and is cited", async () => {
    const safety = documentRow({ id: "safety-2sp", lawId: null, title: "ХӨДӨЛМӨРИЙН  АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 1 }] });
    expect(await civilSqlKept([safety])).toEqual(new Set(["safety-2sp"]));
    expect(await civilAuthorities([safety])).toEqual(["https://legalinfo.mn/mn/detail?lawId=safety-2sp"]);
  });

  it("N2: a lawId-less repealing act with a double space is NOT excluded in SQL (the post-filter rejects it)", async () => {
    const repeal = documentRow({ id: "repeal-2sp", lawId: null, title: "ХӨДӨЛМӨРИЙН ТУХАЙ  ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", articles: [{ number: "1", text: DISMISSAL, order: 1 }] });
    expect(await civilSqlKept([repeal])).toEqual(new Set(["repeal-2sp"]));
    expect(await civilAuthorities([repeal])).toEqual([]);
  });

  it("N3: the lawId-tagged Labor Law with a double-space title is still retrieved for a labor question", async () => {
    const laborQuestion = "Ажил олгогч байгууллага хасагдсан үед хөдөлмөрийн гэрээг цуцлах уу?";
    const laborText = "Байгууллага татан буугдсан, орон тоо хасагдсан бол ажил олгогч хөдөлмөрийн гэрээг цуцална.";
    const tagged = documentRow({ id: "labor-id-2sp", lawId: LABOR_LAW_LAW_ID, title: "ХӨДӨЛМӨРИЙН  ТУХАЙ /Шинэчилсэн найруулга/", articles: [{ number: "80", text: laborText, order: 0 }] });
    const { db } = fakeDb([tagged]);
    const retriever = new KnowledgeLegalCorpusRetriever(new PrismaKnowledgeRepository({} as ArchiveService, db));

    const result = await retriever.retrieveLegalQuestion({ question: laborQuestion, query: laborQuestion, locator: null });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.sourceUrl)).toEqual([`https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`]);
    }
  });

  it("U1: the in-memory search and the Prisma (title_norm) WHERE keep exactly the same documents", async () => {
    const fixtures = [
      ["u-null-canonical", null, "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/"],
      ["u-empty-canonical", "", "ХӨДӨЛМӨРИЙН ТУХАЙ"],
      ["u-2sp", null, "ХӨДӨЛМӨРИЙН  ТУХАЙ"],
      ["u-tab", null, "ХӨДӨЛМӨРИЙН\tТУХАЙ /Шинэчилсэн найруулга/"],
      ["u-outer", null, "  хөдөлмөрийн тухай хууль  "],
      ["u-nbsp", null, `ХӨДӨЛМӨРИЙН${NBSP}ТУХАЙ`],
      ["u-civil", null, "ИРГЭНИЙ ХУУЛЬ"],
      ["u-safety", null, "ХӨДӨЛМӨРИЙН  АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ"],
      ["u-repeal", null, "ХӨДӨЛМӨРИЙН ТУХАЙ  ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ"],
      ["u-implementing", null, "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /ШИНЭЧИЛСЭН НАЙРУУЛГА/-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ"],
      ["u-current-id", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/"],
      ["u-repealed-id", REPEALED_LABOR_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ"],
      ["u-other-id", "777", "ХӨДӨЛМӨРИЙН ТУХАЙ"],
    ] as const;
    const rows = fixtures.map(([id, lawId, title], order) =>
      documentRow({ id, lawId, title, articles: [{ number: "1", text: DISMISSAL, order }] }),
    );

    const memory = new InMemoryKnowledgeRepository();
    for (const row of rows) {
      const lawId = row.lawId ?? "";
      const stored: StoredKnowledgeDocument = {
        id: row.id,
        sourceId: row.sourceId,
        sourceUrl: row.sourceUrl,
        title: row.title,
        kind: KnowledgeDocumentKind.HTML,
        metadata: {
          title: row.title,
          language: "mn",
          jurisdiction: "MN",
          documentType: "LAW",
          sourceUrl: row.sourceUrl,
          articleCount: 1,
          validFrom: null,
          validTo: null,
          sourceVersion: null,
        },
        articles: row.articles.map((article) => ({
          id: article.id,
          articleNumber: article.articleNumber,
          title: article.title,
          text: article.text,
          order: article.order,
        })),
        chunks: [],
        ingestedAt: row.ingestedAt,
        provenance: {
          archiveId: row.archiveId,
          sha256: row.archive.sha256,
          originalUrl: row.sourceUrl,
          ...(lawId ? { lawId } : {}),
        },
      };
      await memory.save(stored);
    }
    const query = {
      text: QUESTION,
      domain: "CIVIL" as const,
      excludeLawIds: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID],
      excludeLawIdlessTitles: lawIdlessExclusionTitles(LABOR_LAW_LAW_ID),
      jurisdiction: "MN",
      officialSourceKinds: "all" as const,
      limit: 50,
    };

    const memoryKept = new Set((await memory.searchArticles(query)).map((hit) => hit.documentId));
    const sqlKept = await civilSqlKept(rows);

    expect([...memoryKept].sort()).toEqual([...sqlKept].sort());
    expect([...sqlKept].sort()).toEqual(["u-civil", "u-implementing", "u-other-id", "u-repeal", "u-safety"]);
  });

  it("titleNormForStore matches the generated-column definition on every fixture title", () => {
    for (const title of ["ХӨДӨЛМӨРИЙН  ТУХАЙ", "ХӨДӨЛМӨРИЙН\tТУХАЙ /Шинэчилсэн найруулга/", "  хөдөлмөрийн тухай хууль  ", `ХӨДӨЛМӨРИЙН${NBSP}ТУХАЙ`, "ИРГЭНИЙ ХУУЛЬ"]) {
      expect(titleNormForStore(title)).toBe(generatedTitleNorm(title));
    }
    expect(titleNormForStore(`ХӨДӨЛМӨРИЙН${NBSP} \t ТУХАЙ /Шинэчилсэн найруулга/`)).toBe("хөдөлмөрийн тухай /шинэчилсэн найруулга/");
  });
});
