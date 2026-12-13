import { describe, expect, it, vi } from "vitest";

import {
  candidateLawIdsForQuestion,
  candidateLawPlanForQuestion,
  CIVIL_CODE_LAW_ID,
  LABOR_LAW_LAW_ID,
} from "@/engine/citation/canonical-law-titles";
import {
  inferLegalDomainFromText,
  inferLegalQuestionTopics,
  tokenizeSearchTerms,
} from "@/engine/knowledge/repository/article-search";
import {
  extractRelevantLegalInfoArticles,
  relevantQuestionTerms,
} from "@/infrastructure/legal-web-research/legalinfo-article-extraction";
import { OfficialWebLegalCorpusRetriever } from "@/infrastructure/legal-web-research/official-web-legal-corpus-retriever";

/**
 * Regression for the 2026-12-12 Preview finding: the labor question below
 * was answered with Civil Code articles 32, 310 and 411 as its "verified
 * sources", because CIVIL listed the Civil Code first, the open-question
 * lookup stopped after 3 hits, and meta words ("хуулийн", "зүйл",
 * "заалтаар", "хариулна") counted as subject terms.
 */
const LABOR_QUESTION =
  "Хөдөлмөрийн гэрээг ажил олгогч ямар үндэслэлээр цуцалж болох вэ? Хуулийн зүйл заалтаар нь товч хариулна уу.";

const CIVIL_URL = "https://legalinfo.mn/mn/detail?lawId=299";
// Revised Labor Law. lawId 565 is the 1999 law, repealed from 2022-01-01.
const LABOR_URL = `https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`;

/** Minimal page in the same shape as tests/fixtures/legalinfo-13025-repealed-article-40.html. */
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

// Civil Code articles that share generic words with the labor question
// ("гэрээг", "цуцалж", "ажил", "хуулийн зүйл") but are not about employment.
const CIVIL_PAGE = legalInfoPage("299", "ИРГЭНИЙ ХУУЛЬ", [
  {
    number: "32",
    heading: "Хуулийн этгээдийн үйл ажил",
    body: "Хуулийн этгээд энэ хуулийн зүйл заалтын дагуу гэрээг цуцалж, үйл ажил явуулах үндэслэлээр бүртгүүлнэ.",
  },
  {
    number: "310",
    heading: "Гэрээг цуцлах",
    body: "Тал гэрээг цуцалж болох бөгөөд энэ хуулийн зүйл заалтад заасан үндэслэлээр ажил гүйцэтгэх гэрээг цуцална.",
  },
  {
    number: "411",
    heading: "Ажил гүйцэтгэх гэрээ",
    body: "Ажил гүйцэтгэх гэрээг энэ хуулийн зүйл заалтын дагуу захиалагч цуцалж болно.",
  },
]);

const LABOR_PAGE = legalInfoPage(LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
  {
    number: "80",
    heading: "Хөдөлмөрийн гэрээг ажил олгогчийн санаачилгаар цуцлах",
    body: "Ажил олгогч дараах үндэслэлээр хөдөлмөрийн гэрээг цуцалж болно: байгууллага татан буугдсан, орон тоо хасагдсан.",
  },
  {
    number: "5",
    heading: "Хууль тогтоомж",
    body: "Хөдөлмөрийн харилцааны тухай хууль тогтоомж нь Үндсэн хууль болон бусад хуулиас бүрдэнэ.",
  },
]);

function htmlResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
}

function routerFor(pages: Record<string, string | Error>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const page = pages[url];
    if (page === undefined) throw new Error(`unexpected fetch: ${url}`);
    if (page instanceof Error) throw page;
    return htmlResponse(page);
  });
}

function calledUrls(fetchImpl: ReturnType<typeof routerFor>): string[] {
  return fetchImpl.mock.calls.map((call) => String(call[0]));
}

describe("candidateLawIdsForQuestion", () => {
  it("narrows an employment question in the CIVIL domain to the Labor Law only", () => {
    expect(inferLegalDomainFromText(LABOR_QUESTION)).toBe("CIVIL");
    expect(candidateLawIdsForQuestion("CIVIL", LABOR_QUESTION)).toEqual([LABOR_LAW_LAW_ID]);
  });

  it("answers a non-employment civil question from the Civil Code only — never adds the Labor Law", () => {
    expect(candidateLawIdsForQuestion("CIVIL", "Түрээсийн гэрээг хэзээ цуцалж болох вэ?")).toEqual([CIVIL_CODE_LAW_ID]);
  });

  it("never selects the repealed 1999 Labor Law (lawId 565)", () => {
    for (const question of [LABOR_QUESTION, "Ажил олгогчтой байгуулсан зээлийн гэрээ", "Түрээсийн гэрээ"]) {
      expect(candidateLawIdsForQuestion("CIVIL", question)).not.toContain("565");
    }
  });

  it("never adds a law outside the domain's list", () => {
    expect(candidateLawIdsForQuestion("CRIMINAL", "Ажил олгогч цалин өгөхгүй бол гэмт хэрэг үү?")).toEqual(["11634"]);
    expect(candidateLawIdsForQuestion(null, LABOR_QUESTION)).toEqual([]);
    expect(candidateLawIdsForQuestion("ADMINISTRATIVE", LABOR_QUESTION)).toEqual([]);
  });
});

describe("question classification — phrasings shared by both retrieval tiers", () => {
  // Each case goes through the same path both retrievers use:
  // inferLegalDomainFromText → candidateLawPlanForQuestion.
  const cases: {
    name: string;
    question: string;
    plan: ReturnType<typeof candidateLawPlanForQuestion>;
  }[] = [
    { name: "ажлаас халсан", question: "Намайг ажлаас халсан. Юу хийх вэ?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажлаас халагдсан", question: "Ажлаас халагдсан, нөхөн олговор авах уу?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажилтныг сануулгагүйгээр халсан", question: "Ажилтныг сануулгагүйгээр халсан нь зөв үү?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажилчдын цалин хөлс", question: "Ажилчдын цалин хөлсийг хэзээ олгох ёстой вэ?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажилд ороход байгуулах гэрээ", question: "Ажилд ороход ямар гэрээ байгуулах вэ?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажилд авах", question: "Ажилд авахдаа туршилтын хугацаа тогтоож болох уу?", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "том үсгээр", question: "ХӨДӨЛМӨРИЙН ГЭРЭЭГ ЦУЦЛАХ ҮНДЭСЛЭЛ", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ө/о бичлэгийн алдаа", question: "ходолмориин гэрээ цуцлах", plan: { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" } },
    { name: "ажил олгогчтой байгуулсан зээлийн гэрээ", question: "Ажил олгогчтой байгуулсан зээлийн гэрээг цуцлах", plan: { lawIds: [LABOR_LAW_LAW_ID, CIVIL_CODE_LAW_ID], mode: "round_robin", topic: "mixed" } },
    { name: "түрээсийн төлбөрийг цалингаас суутгасан", question: "Түрээсийн төлбөрийг цалингаас суутгасан нь зөв үү?", plan: { lawIds: [LABOR_LAW_LAW_ID, CIVIL_CODE_LAW_ID], mode: "round_robin", topic: "mixed" } },
    { name: "энгийн иргэний гэрээ", question: "Түрээсийн гэрээг хэзээ цуцалж болох вэ?", plan: { lawIds: [CIVIL_CODE_LAW_ID], mode: "single", topic: "civil" } },
    { name: "ажил гүйцэтгэх гэрээ (Иргэний хууль)", question: "Ажил гүйцэтгэх гэрээг захиалагч цуцалж болох уу?", plan: { lawIds: [CIVIL_CODE_LAW_ID], mode: "single", topic: "civil" } },
  ];

  it.each(cases)("$name", ({ question, plan }) => {
    const domain = inferLegalDomainFromText(question);
    expect(domain).toBe("CIVIL");
    expect(candidateLawPlanForQuestion(domain, question)).toEqual(plan);
  });

  it("does not read халдлага (assault) or халамж (welfare) as dismissal", () => {
    expect(inferLegalQuestionTopics("Халдлагад өртсөн").labor).toBe(false);
    expect(inferLegalQuestionTopics("Халамжийн тэтгэмж авах").labor).toBe(false);
  });
});

describe("relevantQuestionTerms", () => {
  it("drops request meta words so they cannot carry an unrelated article over the bar", () => {
    const terms = relevantQuestionTerms(LABOR_QUESTION);
    expect(terms).toEqual(expect.arrayContaining(["хөдөлмөрийн", "гэрээг", "олгогч", "цуцалж"]));
    for (const meta of ["хуулийн", "зүйл", "заалтаар", "хариулна", "товч"]) {
      expect(terms).not.toContain(meta);
    }
  });

  it("applies the same filter in the shared tokenizer the local corpus tier uses", () => {
    expect(tokenizeSearchTerms(LABOR_QUESTION, 10)).toEqual(relevantQuestionTerms(LABOR_QUESTION, 10));
  });

  it("keeps real legal subjects that only look like meta words", () => {
    const terms = tokenizeSearchTerms("Хуульч авах эрх, хариуцлага, мөрдөн байцаах товчоо, хууль бусаар", 12);
    expect(terms).toEqual(expect.arrayContaining(["хуульч", "хариуцлага", "товчоо", "бусаар"]));
    expect(terms).not.toContain("хууль");
  });
});

describe("extractRelevantLegalInfoArticles — labor question on the Labor Law page", () => {
  it("finds the employer-initiated termination article", async () => {
    const matches = await extractRelevantLegalInfoArticles({
      html: LABOR_PAGE,
      sourceUrl: LABOR_URL,
      questionText: LABOR_QUESTION,
      maxResults: 3,
    });
    expect(matches.map((match) => match.articleNumber)).toContain("80");
  });
});

describe("OfficialWebLegalCorpusRetriever.retrieveLegalQuestion — law selection", () => {
  it("answers a labor question from the Labor Law only and never fetches the Civil Code", async () => {
    const fetchImpl = routerFor({ [LABOR_URL]: LABOR_PAGE, [CIVIL_URL]: CIVIL_PAGE });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:labor-only:${Math.random()}`,
    });

    const result = await retriever.retrieveLegalQuestion({
      question: LABOR_QUESTION,
      query: LABOR_QUESTION,
      locator: null,
    });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.length).toBeGreaterThan(0);
      expect(result.authorities.every((authority) => authority.sourceUrl === LABOR_URL)).toBe(true);
      expect(result.authorities.map((authority) => authority.article)).toContain("80");
    }
    expect(calledUrls(fetchImpl)).toEqual([LABOR_URL]);
  });

  it("does not present Civil Code articles for a labor question when the Labor Law page is unreachable", async () => {
    const fetchImpl = routerFor({ [LABOR_URL]: new Error("network down"), [CIVIL_URL]: CIVIL_PAGE });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:labor-down:${Math.random()}`,
    });

    const result = await retriever.retrieveLegalQuestion({
      question: LABOR_QUESTION,
      query: LABOR_QUESTION,
      locator: null,
    });

    expect(result.kind).toBe("unavailable");
    expect(result.authorities).toEqual([]);
    // The crawler may retry the failed page; the Civil Code is never fetched.
    expect(calledUrls(fetchImpl).length).toBeGreaterThan(0);
    expect(calledUrls(fetchImpl).every((url) => url === LABOR_URL)).toBe(true);
  });

  it("keeps the Civil Code as the source for an ordinary civil contract question", async () => {
    const fetchImpl = routerFor({ [CIVIL_URL]: CIVIL_PAGE, [LABOR_URL]: LABOR_PAGE });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:civil:${Math.random()}`,
    });
    const question = "Ажил гүйцэтгэх гэрээг захиалагч цуцалж болох уу?";

    const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities.every((authority) => authority.sourceUrl === CIVIL_URL)).toBe(true);
    }
    expect(calledUrls(fetchImpl)).toEqual([CIVIL_URL]);
  });

  it("ranks a question spanning both laws round-robin: each law's best article, then by score", async () => {
    // Labor Law article: matches all six subject terms of the question.
    const laborPage = legalInfoPage(LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
      {
        number: "122",
        heading: "Цалингаас суутгал хийх",
        body: "Ажил олгогч ажилтны цалингаас зээлийн төлбөр суутгаж болох бөгөөд ажил олгогч суутгалыг бичгээр мэдэгдэнэ.",
      },
    ]);
    // Civil Code article: matches three of six terms (зээлийн, төлбөр, ажил) — still above the bar, ranked lower.
    const civilPage = legalInfoPage("299", "ИРГЭНИЙ ХУУЛЬ", [
      {
        number: "451",
        heading: "Зээлийн гэрээ",
        body: "Зээлдэгч зээлийн төлбөр төлөх үүргээ ажил эрхэлж буй эсэхээс үл хамааран биелүүлнэ.",
      },
    ]);
    const fetchImpl = routerFor({ [LABOR_URL]: laborPage, [CIVIL_URL]: civilPage });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:mixed:${Math.random()}`,
    });
    const question = "Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?";

    const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });

    expect(calledUrls(fetchImpl)).toEqual([LABOR_URL, CIVIL_URL]);
    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      const ranked = result.authorities.map((authority) => [authority.sourceUrl, authority.article]);
      // The parser stores the article ("122") and its printed paragraph
      // ("122.1") as separate rows. Round-robin: Labor Law's best, then the
      // Civil Code's best, then the remaining slot by score.
      expect(ranked[0]).toEqual([LABOR_URL, "122"]);
      expect(ranked[1]).toEqual([CIVIL_URL, expect.stringMatching(/^451/)]);
      expect(ranked.filter(([url]) => url === LABOR_URL).length).toBeGreaterThan(0);
    }
  });

  it("in priority mode never tops up a Civil Code answer with Labor Law articles", async () => {
    const fetchImpl = routerFor({ [CIVIL_URL]: CIVIL_PAGE, [LABOR_URL]: LABOR_PAGE });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:priority:${Math.random()}`,
    });
    // Civil-only wording; the Civil Code page yields fewer than 3 matches.
    const question = "Захиалагч ажил гүйцэтгэх гэрээг цуцалж болох уу?";

    const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });

    expect(calledUrls(fetchImpl)).toEqual([CIVIL_URL]);
    if (result.kind === "retrieved") {
      expect(result.authorities.every((authority) => authority.sourceUrl === CIVIL_URL)).toBe(true);
    }
  });

  it("never falls through to the Labor Law for a civil question without employment vocabulary", async () => {
    const unrelatedCivilPage = legalInfoPage("299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "1", heading: "Зорилт", body: "Энэ хуулийн зорилт нь эд хөрөнгийн харилцааг зохицуулахад оршино." },
    ]);
    const fetchImpl = routerFor({ [CIVIL_URL]: unrelatedCivilPage, [LABOR_URL]: LABOR_PAGE });
    const retriever = new OfficialWebLegalCorpusRetriever({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      rateLimitKey: `test:no-fallthrough:${Math.random()}`,
    });
    // CIVIL with no labor signal → plan [Civil Code] only. The Labor Law page
    // would match ("татан буугдсан", "орон тоо") but is never consulted.
    const question = "Гэрээг цуцлах үндэслэл нь байгууллага татан буугдсан эсвэл орон тоо хасагдсан байж болох уу?";

    const result = await retriever.retrieveLegalQuestion({ question, query: question, locator: null });

    expect(calledUrls(fetchImpl)).toEqual([CIVIL_URL]);
    expect(result.authorities.every((authority) => authority.sourceUrl !== LABOR_URL)).toBe(true);
  });
});
