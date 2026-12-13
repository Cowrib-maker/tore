import { describe, expect, it, vi } from "vitest";

import { LABOR_LAW_LAW_ID } from "@/engine/citation/canonical-law-titles";
import { detectExactCitation } from "@/engine/citation";
import { KnowledgeDocumentKind } from "@/engine/knowledge";
import { InMemoryKnowledgeRepository } from "@/engine/knowledge/repository";
import type { StoredKnowledgeDocument } from "@/engine/knowledge/types";
import { KnowledgeLegalCorpusRetriever } from "@/infrastructure/ai/knowledge-legal-corpus-retriever";
import { OfficialWebLegalCorpusRetriever } from "@/infrastructure/legal-web-research/official-web-legal-corpus-retriever";

/**
 * Exact citations of the Labor Law resolve only to the 2021 revision
 * (lawId 16230709635751) — never to the repealed 1999 law (565), a row
 * without lawId, the law's repealing / implementing act, or another
 * labour-titled law — in both the local corpus tier (E) and the
 * official-web tier (W). Fixtures use documentType "LAW", as real
 * ingestion stores every legalinfo law.
 */
const REVISED_TITLE = "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/";
const REPEALING_TITLE = "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ";
const IMPLEMENTING_TITLE = "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /Шинэчилсэн найруулга/-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ";
const LABOR_SAFETY_TITLE = "ХӨДӨЛМӨРИЙН АЮУЛГҮЙ БАЙДАЛ, ЭРҮҮЛ АХУЙН ТУХАЙ";

const CITATION = "Хөдөлмөрийн тухай хуулийн 80 дугаар зүйл";

function lawDocument(input: {
  id: string;
  lawId: string | null;
  title: string;
  articleNumber?: string;
  text: string;
}): StoredKnowledgeDocument {
  const url = `https://legalinfo.mn/mn/detail?lawId=${input.lawId ?? input.id}`;
  return {
    id: input.id,
    sourceId: "legalinfo",
    sourceUrl: url,
    title: input.title,
    kind: KnowledgeDocumentKind.HTML,
    metadata: {
      title: input.title,
      language: "mn",
      jurisdiction: "MN",
      documentType: "LAW",
      sourceUrl: url,
      articleCount: 1,
      validFrom: null,
      validTo: null,
      sourceVersion: null,
    },
    articles: [
      {
        id: `${input.id}-art-${input.articleNumber ?? "80"}`,
        articleNumber: input.articleNumber ?? "80",
        title: `${input.articleNumber ?? "80"} дугаар зүйл`,
        text: input.text,
        order: 0,
      },
    ],
    chunks: [],
    ingestedAt: new Date("2026-01-01T00:00:00.000Z"),
    provenance: {
      archiveId: `arch-${input.id}`,
      sha256: `sha256-${input.id}`,
      originalUrl: url,
      ...(input.lawId ? { lawId: input.lawId } : {}),
    },
  };
}

const revisedLaborLaw = lawDocument({
  id: "labor-2021",
  lawId: LABOR_LAW_LAW_ID,
  title: REVISED_TITLE,
  text: "Ажил олгогч дараах үндэслэлээр хөдөлмөрийн гэрээг цуцална.",
});
const repealedLaborLaw = lawDocument({
  id: "labor-1999",
  lawId: "565",
  title: "ХӨДӨЛМӨРИЙН ТУХАЙ",
  text: "1999 оны хуулийн 80 дугаар зүйл (хүчингүй).",
});
const lawIdLessLaborLaw = lawDocument({
  id: "labor-no-id",
  lawId: null,
  title: "ХӨДӨЛМӨРИЙН ТУХАЙ",
  text: "Эх сурвалж тодорхойгүй мөр.",
});
const repealingAct = lawDocument({
  id: "labor-repealing",
  lawId: "16230709584961",
  title: REPEALING_TITLE,
  text: "Хүчингүй болгох актын 80 дугаар зүйл.",
});
const implementingAct = lawDocument({
  id: "labor-implementing",
  lawId: "16230709602851",
  title: IMPLEMENTING_TITLE,
  text: "Дагаж мөрдөх журмын 80 дугаар зүйл.",
});
const laborSafetyLaw = lawDocument({
  id: "labor-safety",
  lawId: "564",
  title: LABOR_SAFETY_TITLE,
  text: "Хөдөлмөрийн аюулгүй байдлын 80 дугаар зүйл.",
});

async function exact(documents: StoredKnowledgeDocument[], query = CITATION) {
  const knowledge = new InMemoryKnowledgeRepository();
  for (const document of documents) await knowledge.save(document);
  const retriever = new KnowledgeLegalCorpusRetriever(knowledge);
  return retriever.retrieveExactCitation({ question: query, query, locator: "art-80" });
}

function titles(result: Awaited<ReturnType<typeof exact>>): string[] {
  return result.kind === "retrieved" ? result.authorities.map((authority) => authority.title) : [];
}

describe("local exact citation — Labor Law identity", () => {
  it("E1. answers from the 2021 revision (canonical lawId + accepted title)", async () => {
    const result = await exact([revisedLaborLaw]);
    expect(result.kind).toBe("retrieved");
    expect(titles(result)).toEqual([REVISED_TITLE]);
  });

  it("E2. never answers from the repealed 1999 law (lawId 565), even when it is the only Labor Law row", async () => {
    expect(titles(await exact([repealedLaborLaw]))).toEqual([]);
    expect(titles(await exact([repealedLaborLaw, revisedLaborLaw]))).toEqual([REVISED_TITLE]);
  });

  it("E3. never answers from a row without lawId (identity_unproven)", async () => {
    expect(titles(await exact([lawIdLessLaborLaw]))).toEqual([]);
  });

  it("E4. never substitutes the Labor Law's repealing act", async () => {
    expect(titles(await exact([repealingAct]))).toEqual([]);
    expect(titles(await exact([repealingAct, revisedLaborLaw]))).toEqual([REVISED_TITLE]);
  });

  it("E5. never substitutes the Labor Law's implementing act", async () => {
    expect(titles(await exact([implementingAct]))).toEqual([]);
  });

  it("E6. rejects the canonical lawId on a row titled as another law", async () => {
    const misTagged = lawDocument({
      id: "mis-tagged",
      lawId: LABOR_LAW_LAW_ID,
      title: LABOR_SAFETY_TITLE,
      text: "Буруу тэмдэглэгдсэн мөр.",
    });
    expect(titles(await exact([misTagged]))).toEqual([]);
  });

  it("E7. the unscoped fallback (no row with the canonical lawId) cannot switch to another labour-titled law", async () => {
    // Every row here contains "Хөдөлмөрийн" in its title and has article 80.
    const result = await exact([laborSafetyLaw, repealedLaborLaw, lawIdLessLaborLaw, repealingAct, implementingAct]);
    expect(result.kind).not.toBe("retrieved");
    expect(result.authorities).toEqual([]);
  });

  it("E8. a citation that names the repealing act itself is answered from that act", async () => {
    const query = "Хөдөлмөрийн тухай хууль хүчингүй болсонд тооцох тухай хуулийн 80 дугаар зүйл";
    const citation = detectExactCitation(query);
    expect(citation?.preferredLawIds).toEqual([]);
    expect(titles(await exact([repealingAct, revisedLaborLaw], query))).toEqual([REPEALING_TITLE]);
  });
});

describe("local exact citation — Criminal Code keeps its current behaviour (lawId not yet verified)", () => {
  const criminal = (id: string, lawId: string | null) =>
    lawDocument({ id, lawId, title: "ЭРҮҮГИЙН ХУУЛЬ", articleNumber: "17", text: "Эрүүгийн хуулийн 17 дугаар зүйл." });
  const query = "Эрүүгийн хуулийн 17 дугаар зүйл";

  it("X1. still answers from lawId 11634", async () => {
    const result = await exact([criminal("crim-11634", "11634")], query);
    expect(result.kind).toBe("retrieved");
    expect(titles(result)).toEqual(["ЭРҮҮГИЙН ХУУЛЬ"]);
  });

  it("X2. still answers by title hint from another lawId (12172) — strict identity is not applied yet", async () => {
    const result = await exact([criminal("crim-12172", "12172")], query);
    expect(result.kind).toBe("retrieved");
    expect(titles(result)).toEqual(["ЭРҮҮГИЙН ХУУЛЬ"]);
  });

  it("X3. but never from a repealing act of the Criminal Code", async () => {
    const repealing = lawDocument({
      id: "crim-repealing",
      lawId: "9999",
      title: "ЭРҮҮГИЙН ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ",
      articleNumber: "17",
      text: "Хүчингүй болгох акт.",
    });
    expect(titles(await exact([repealing], query))).toEqual([]);
  });
});

describe("local exact citation — a law named like a canonical law is not that law (H1)", () => {
  const civilCode = lawDocument({ id: "civil-299", lawId: "299", title: "ИРГЭНИЙ ХУУЛЬ", articleNumber: "1", text: "Иргэний хуулийн 1 дүгээр зүйл." });
  const criminalCode = lawDocument({ id: "crim-11634", lawId: "11634", title: "ЭРҮҮГИЙН ХУУЛЬ", articleNumber: "1", text: "Эрүүгийн хуулийн 1 дүгээр зүйл." });

  it.each([
    "Иргэний хэрэг шүүхэд хянан шийдвэрлэх тухай хуулийн 1 дүгээр зүйл",
    "Иргэний бүртгэлийн тухай хуулийн 1 дүгээр зүйл",
    "Эрүүгийн хэрэг хянан шийдвэрлэх тухай хуулийн 1 дүгээр зүйл",
  ])("never answers %s from the Civil Code or the Criminal Code", async (query) => {
    const knowledge = new InMemoryKnowledgeRepository();
    await knowledge.save(civilCode);
    await knowledge.save(criminalCode);
    const retriever = new KnowledgeLegalCorpusRetriever(knowledge);

    const result = await retriever.retrieveExactCitation({ question: query, query, locator: "art-1" });

    expect(result.authorities.map((authority) => authority.title)).toEqual([]);
  });

  it("still answers a plain Civil Code citation from the Civil Code", async () => {
    const knowledge = new InMemoryKnowledgeRepository();
    await knowledge.save(civilCode);
    const retriever = new KnowledgeLegalCorpusRetriever(knowledge);
    const query = "Иргэний хуулийн 1 дүгээр зүйл";

    const result = await retriever.retrieveExactCitation({ question: query, query, locator: "art-1" });

    expect(result.authorities.map((authority) => authority.title)).toEqual(["ИРГЭНИЙ ХУУЛЬ"]);
  });
});

// ── official-web tier ──────────────────────────────────────────────────────
const LABOR_URL = `https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`;
const OLD_LABOR_URL = "https://legalinfo.mn/mn/detail?lawId=565";

function legalInfoPage(lawId: string, title: string, articles: { number: string; heading: string; body: string }[]): string {
  const blocks = articles
    .map(
      (article, index) => `
        <div class="w-100 pull-left responsive_mobile" data-parentid="" id="${lawId}${index}1" data-pp="1">
          <p>${article.number} дүгээр зүйл.${article.heading}</p>
        </div>
        <div class="w-100 pull-left responsive_mobile " data-parentid="${lawId}${index}1" id="${lawId}${index}2" data-pp="0">
          <p>${article.number}.1.${article.body}</p>
        </div>`,
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="mn">
<head>
  <meta charset="utf-8" />
  <link rel="canonical" href="https://legalinfo.mn/mn/detail?lawId=${lawId}" />
  <script>var lawId = '${lawId}';</script>
  <title>${title}</title>
</head>
<body>
  <h1>${title}</h1>
  <div class="main-huuliin-content">
    <div class="law_content pull-left">
      <div class="maincontenter w-100 pull-left">
        <div class="w-100 pull-left responsive_mobile" style="text-align: CENTER;"><p>${title}</p></div>
        ${blocks}
      </div>
    </div>
  </div>
</body>
</html>`;
}

const ARTICLE_80 = {
  number: "80",
  heading: "Хөдөлмөрийн гэрээг ажил олгогчийн санаачилгаар цуцлах",
  body: "Ажил олгогч дараах үндэслэлээр хөдөлмөрийн гэрээг цуцалж болно: байгууллага татан буугдсан.",
};

function routerFor(pages: Record<string, string>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const page = pages[url];
    if (page === undefined) throw new Error(`unexpected fetch: ${url}`);
    return new Response(page, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  });
}

function webRetriever(fetchImpl: ReturnType<typeof routerFor>) {
  return new OfficialWebLegalCorpusRetriever({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    rateLimitKey: `test:labor-identity:${Math.random()}`,
  });
}

describe("official-web tier — Labor Law identity", () => {
  it("W1. an exact Labor Law citation fetches only the 2021 revision's page, never lawId 565", async () => {
    const fetchImpl = routerFor({
      [LABOR_URL]: legalInfoPage(LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [ARTICLE_80]),
      [OLD_LABOR_URL]: legalInfoPage("565", "ХӨДӨЛМӨРИЙН ТУХАЙ", [ARTICLE_80]),
    });

    const result = await webRetriever(fetchImpl).retrieveExactCitation({ question: CITATION, query: CITATION, locator: "art-80" });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities[0]?.sourceUrl).toBe(LABOR_URL);
    }
    expect(fetchImpl.mock.calls.map((call) => String(call[0]))).toEqual([LABOR_URL]);
  });

  it("W2. an exact citation is not bound to the canonical id's page when that page shows another act", async () => {
    const fetchImpl = routerFor({ [LABOR_URL]: legalInfoPage(LABOR_LAW_LAW_ID, REPEALING_TITLE, [ARTICLE_80]) });

    const result = await webRetriever(fetchImpl).retrieveExactCitation({ question: CITATION, query: CITATION, locator: "art-80" });

    expect(result.kind).not.toBe("retrieved");
    expect(result.authorities).toEqual([]);
  });

  it("W3. an open labor question takes nothing from the canonical id's page when it shows a satellite act", async () => {
    const fetchImpl = routerFor({ [LABOR_URL]: legalInfoPage(LABOR_LAW_LAW_ID, IMPLEMENTING_TITLE, [ARTICLE_80]) });
    const question = "Хөдөлмөрийн гэрээг ажил олгогч ямар үндэслэлээр цуцалж болох вэ?";

    const result = await webRetriever(fetchImpl).retrieveLegalQuestion({ question, query: question, locator: null });

    expect(result.authorities).toEqual([]);
  });
});
