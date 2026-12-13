import { describe, expect, it } from "vitest";

import { LABOR_LAW_LAW_ID } from "@/engine/citation/canonical-law-titles";
import { KnowledgeDocumentKind } from "@/engine/knowledge";
import { InMemoryKnowledgeRepository } from "@/engine/knowledge/repository";
import type { StoredKnowledgeDocument } from "@/engine/knowledge/types";
import { KnowledgeLegalCorpusRetriever } from "@/infrastructure/ai/knowledge-legal-corpus-retriever";

/**
 * Phase B regression: the local corpus tier runs before the official-web
 * tier, so if it returned Civil Code articles for an employment question
 * the web-tier fix would never be reached. Both laws are loaded together
 * here, the way a full corpus would hold them, with documentType "LAW" —
 * what real ingestion stores for every legalinfo law.
 */
const CIVIL_URL = "https://legalinfo.mn/mn/detail?lawId=299";
const LABOR_URL = `https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`;

type ArticleSpec = { number: string; title: string; text: string };

function lawDocument(input: {
  id: string;
  lawId: string;
  url: string;
  title: string;
  documentType: string;
  articles: ArticleSpec[];
}): StoredKnowledgeDocument {
  return {
    id: input.id,
    sourceId: "legalinfo",
    sourceUrl: input.url,
    title: input.title,
    kind: KnowledgeDocumentKind.HTML,
    metadata: {
      title: input.title,
      language: "mn",
      jurisdiction: "MN",
      documentType: input.documentType,
      sourceUrl: input.url,
      articleCount: input.articles.length,
      validFrom: null,
      validTo: null,
      sourceVersion: null,
    },
    articles: input.articles.map((article, order) => ({
      id: `${input.id}-art-${article.number}`,
      articleNumber: article.number,
      title: article.title,
      text: article.text,
      order,
    })),
    chunks: [],
    ingestedAt: new Date("2026-01-01T00:00:00.000Z"),
    provenance: {
      archiveId: `arch-${input.id}`,
      sha256: `sha256-${input.id}`,
      originalUrl: input.url,
      lawId: input.lawId,
    },
  };
}

// Civil Code articles written to share the employment question's generic
// vocabulary (гэрээг, цуцалж, ажил, үндэслэл) — the shape of the real
// 32/310/411 false positives.
const civilCode = lawDocument({
  id: "doc-civil-299",
  lawId: "299",
  url: CIVIL_URL,
  title: "ИРГЭНИЙ ХУУЛЬ",
  documentType: "LAW",
  articles: [
    {
      number: "310",
      title: "Гэрээг цуцлах",
      text: "Тал гэрээг цуцалж болох бөгөөд хуульд заасан үндэслэлээр ажил гүйцэтгэх гэрээг цуцална.",
    },
    {
      number: "411",
      title: "Ажил гүйцэтгэх гэрээ",
      text: "Ажил гүйцэтгэх гэрээг захиалагч цуцалж болно. Ажил олгогч гэрээг цуцалсан бол хохирлыг нөхөнө.",
    },
    {
      number: "451",
      title: "Зээлийн гэрээ",
      text: "Зээлийн гэрээгээр зээлдүүлэгч зээлдэгчид мөнгө шилжүүлж, зээлдэгч зээлийн төлбөрийг төлөх үүрэгтэй.",
    },
  ],
});

const laborLaw = lawDocument({
  id: "doc-labor-2021",
  lawId: LABOR_LAW_LAW_ID,
  url: LABOR_URL,
  title: "ХӨДӨЛМӨРИЙН ТУХАЙ",
  documentType: "LAW",
  articles: [
    {
      number: "80",
      title: "Хөдөлмөрийн гэрээг ажил олгогчийн санаачилгаар цуцлах",
      text: "Ажил олгогч дараах үндэслэлээр хөдөлмөрийн гэрээг цуцалж болно: байгууллага татан буугдсан, орон тоо хасагдсан.",
    },
    {
      number: "122",
      title: "Цалингаас суутгал хийх",
      text: "Ажил олгогч ажилтны цалингаас зээлийн төлбөр суутгах бол ажилтны бичгээр өгсөн зөвшөөрөлтэй байна.",
    },
  ],
});

async function retrieverWithBothLaws() {
  const knowledge = new InMemoryKnowledgeRepository();
  await knowledge.save(civilCode);
  await knowledge.save(laborLaw);
  return new KnowledgeLegalCorpusRetriever(knowledge);
}

async function ask(question: string) {
  const retriever = await retrieverWithBothLaws();
  return retriever.retrieveLegalQuestion({ question, query: question, locator: null });
}

function sourceUrls(result: Awaited<ReturnType<typeof ask>>): string[] {
  return result.kind === "retrieved"
    ? result.authorities.map((authority) => authority.sourceUrl ?? "")
    : [];
}

describe("KnowledgeLegalCorpusRetriever.retrieveLegalQuestion — Labor Law vs Civil Code", () => {
  it.each([
    "Хөдөлмөрийн гэрээг ажил олгогч ямар үндэслэлээр цуцалж болох вэ? Хуулийн зүйл заалтаар нь товч хариулна уу.",
    "ХӨДӨЛМӨРИЙН ГЭРЭЭГ АЖИЛ ОЛГОГЧ ЦУЦАЛЖ БОЛОХ ҮНДЭСЛЭЛ",
    "ходолмориин гэрээг ажил олгогч цуцалж болох үндэслэл",
  ])("returns only Labor Law articles for an employment question: %s", async (question) => {
    const result = await ask(question);

    expect(result.kind).toBe("retrieved");
    const urls = sourceUrls(result);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url === LABOR_URL)).toBe(true);
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.article)).toContain("80");
    }
  });

  it("returns no source (rather than Civil Code articles) when the corpus has no Labor Law match", async () => {
    const knowledge = new InMemoryKnowledgeRepository();
    await knowledge.save(civilCode);
    const retriever = new KnowledgeLegalCorpusRetriever(knowledge);
    const question = "Ажилтныг сануулгагүйгээр халсан бол гэрээг цуцалсан гэж үзэх үү?";

    const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });

    expect(sourceUrls(result)).toEqual([]);
  });

  it("keeps Civil Code answers for an ordinary civil contract question", async () => {
    const result = await ask("Ажил гүйцэтгэх гэрээг захиалагч цуцалж болох уу?");

    const urls = sourceUrls(result);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls).toContain(CIVIL_URL);
  });

  it("lets both laws compete for a question that spans employment and a civil loan", async () => {
    const result = await ask("Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?");

    const urls = sourceUrls(result);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls).toContain(LABOR_URL);
    if (result.kind === "retrieved") {
      expect(result.authorities.map((authority) => authority.article)).toContain("122");
    }
  });
});
