import { describe, expect, it } from "vitest";

import { candidateLawPlanForQuestion, LABOR_LAW_LAW_ID } from "@/engine/citation/canonical-law-titles";
import { KnowledgeDocumentKind } from "@/engine/knowledge";
import { inferLegalDomainFromText } from "@/engine/knowledge/repository/article-search";
import { InMemoryKnowledgeRepository } from "@/engine/knowledge/repository";
import type { StoredKnowledgeDocument } from "@/engine/knowledge/types";
import { KnowledgeLegalCorpusRetriever } from "@/infrastructure/ai/knowledge-legal-corpus-retriever";

/**
 * Open questions in the local corpus tier: employment-only questions are
 * answered from the 2021 Labor Law only (D1), civil-only questions never
 * from the Labor Law or the Labor Law / Civil Code satellite acts (D2, D3),
 * and questions spanning both laws rank each law separately and combine
 * them round-robin (M1–M6). Every fixture is documentType "LAW", as real
 * ingestion stores it, so only lawId and title separate the laws.
 *
 * Scoring used to shape the fixtures (article-search.ts scoreHit): an
 * article containing 2+ question terms scores 0.78, exactly one term of 5+
 * letters 0.72; both law searches run with domain CIVIL, so the Civil Code
 * ("иргэний") and the Labor Law ("хөдөлмөр") titles both get the same +0.12
 * domain bonus and compete on equal terms.
 */
type ArticleSpec = { number: string; text: string };

function law(id: string, lawId: string, title: string, articles: ArticleSpec[]): StoredKnowledgeDocument {
  const url = `https://legalinfo.mn/mn/detail?lawId=${lawId}`;
  return {
    id,
    sourceId: "legalinfo",
    sourceUrl: url,
    title,
    kind: KnowledgeDocumentKind.HTML,
    metadata: {
      title,
      language: "mn",
      jurisdiction: "MN",
      documentType: "LAW",
      sourceUrl: url,
      articleCount: articles.length,
      validFrom: null,
      validTo: null,
      sourceVersion: null,
    },
    articles: articles.map((article, order) => ({
      id: `${id}-art-${article.number}`,
      articleNumber: article.number,
      title: `${article.number} дүгээр зүйл`,
      text: article.text,
      order,
    })),
    chunks: [],
    ingestedAt: new Date("2026-01-01T00:00:00.000Z"),
    provenance: { archiveId: `arch-${id}`, sha256: `sha256-${id}`, originalUrl: url, lawId },
  };
}

const LABOR_URL = `https://legalinfo.mn/mn/detail?lawId=${LABOR_LAW_LAW_ID}`;
const CIVIL_URL = "https://legalinfo.mn/mn/detail?lawId=299";
const OLD_LABOR_URL = "https://legalinfo.mn/mn/detail?lawId=565";
const LABOR_REPEALING_URL = "https://legalinfo.mn/mn/detail?lawId=16230709584961";
const CIVIL_IMPLEMENTING_URL = "https://legalinfo.mn/mn/detail?lawId=300";

async function ask(documents: StoredKnowledgeDocument[], question: string) {
  const knowledge = new InMemoryKnowledgeRepository();
  for (const document of documents) await knowledge.save(document);
  const retriever = new KnowledgeLegalCorpusRetriever(knowledge);
  return retriever.retrieveLegalQuestion({ question, query: question, locator: null });
}

function ranked(result: Awaited<ReturnType<typeof ask>>): string[] {
  return result.kind === "retrieved"
    ? result.authorities.map((authority) => `${authority.sourceUrl}#${authority.article}`)
    : [];
}

const urlsOf = (result: Awaited<ReturnType<typeof ask>>) => ranked(result).map((entry) => entry.split("#")[0]);

// Same wording in every Labor Law version / satellite act, so only identity separates them.
const DISMISSAL_TEXT = "Ажил олгогч дараах үндэслэлээр хөдөлмөрийн гэрээг цуцалж болно: байгууллага татан буугдсан, орон тоо хасагдсан.";

const revisedLaborLaw = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/", [
  { number: "80", text: DISMISSAL_TEXT },
]);
const repealedLaborLaw = law("labor-1999", "565", "ХӨДӨЛМӨРИЙН ТУХАЙ", [{ number: "40", text: DISMISSAL_TEXT }]);
const laborRepealingAct = law("labor-repealing", "16230709584961", "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", [
  { number: "1", text: DISMISSAL_TEXT },
]);

describe("domain separation (D)", () => {
  it("D1. an employment-only question is answered from the 2021 Labor Law only", async () => {
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "310", text: "Тал гэрээг цуцалж болох бөгөөд хуульд заасан үндэслэлээр ажил гүйцэтгэх гэрээг цуцална." },
    ]);
    const question = "Хөдөлмөрийн гэрээг ажил олгогч ямар үндэслэлээр цуцалж болох вэ?";
    expect(candidateLawPlanForQuestion(inferLegalDomainFromText(question), question).topic).toBe("labor");

    const result = await ask([civil, repealedLaborLaw, laborRepealingAct, revisedLaborLaw], question);

    expect(ranked(result)).toEqual([`${LABOR_URL}#80`]);
  });

  it("D2. a civil-only question never takes Labor Law articles — any version, or its repealing act", async () => {
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "308", text: "Гэрээг цуцлах үндэслэлийг талууд гэрээнд тохиролцоно." },
    ]);
    const question = "Гэрээг цуцлах үндэслэл нь байгууллага татан буугдсан эсвэл орон тоо хасагдсан байж болох уу?";
    expect(candidateLawPlanForQuestion(inferLegalDomainFromText(question), question).topic).toBe("civil");

    const result = await ask([civil, revisedLaborLaw, repealedLaborLaw, laborRepealingAct], question);

    expect(urlsOf(result)).toEqual([CIVIL_URL]);
  });

  it("D3. a civil-only question never takes the Civil Code's own implementing act", async () => {
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлийн гэрээгээр зээлдүүлэгч зээлдэгчид мөнгө шилжүүлнэ." },
    ]);
    const civilImplementing = law("civil-implementing", "300", "ИРГЭНИЙ ХУУЛИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ", [
      { number: "2", text: "Зээлийн гэрээгээр зээлдүүлэгч зээлдэгчид мөнгө шилжүүлэх харилцааг шинэ хуулиар зохицуулна." },
    ]);
    const result = await ask([civil, civilImplementing], "Зээлийн гэрээгээр зээлдүүлэгч ямар үүрэгтэй вэ?");

    expect(urlsOf(result)).toEqual([CIVIL_URL]);
    expect(urlsOf(result)).not.toContain(CIVIL_IMPLEMENTING_URL);
  });
});

describe("Labor Law search keeps the CIVIL domain bonus (M1)", () => {
  it("a Labor Law article matched only through its title still clears the citation floor", async () => {
    // No question term occurs in the article text; three occur in the title
    // (title score 0.70). Only with the CIVIL domain bonus (+0.12 for the
    // "хөдөлмөр" title) does it clear MIN_OPEN_QUESTION_CITATION_SCORE (0.72).
    const labor = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/", [
      { number: "5", text: "Энэ зүйлд тусгай журам тогтоосон." },
    ]);
    const question = "Хөдөлмөрийн тухай шинэчилсэн найруулга хэзээнээс мөрдөгдөх вэ?";
    expect(candidateLawPlanForQuestion(inferLegalDomainFromText(question), question).topic).toBe("labor");

    const result = await ask([labor], question);

    expect(ranked(result)).toEqual([`${LABOR_URL}#5`]);
  });
});

describe("questions spanning the Labor Law and the Civil Code (M)", () => {
  it("M1. both laws contribute to a mixed question", async () => {
    const labor = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
      { number: "122", text: "Ажил олгогч ажилтны цалингаас зээлийн төлбөр суутгах бол бичгээр зөвшөөрөл авна." },
    ]);
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлдэгч зээлийн төлбөр төлөх үүргээ биелүүлнэ." },
    ]);
    const question = "Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?";
    expect(candidateLawPlanForQuestion(inferLegalDomainFromText(question), question).mode).toBe("round_robin");

    const result = await ask([labor, civil], question);

    expect(ranked(result)).toEqual([`${LABOR_URL}#122`, `${CIVIL_URL}#451`]);
  });

  it("M2. after each law's best article, remaining slots go by score", async () => {
    const labor = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
      { number: "122", text: "Ажилтны цалингаас зээлийн төлбөр суутгана." },
      { number: "123", text: "Цалингаас зээлийн суутгал хийх хязгаар." },
    ]);
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлдэгч зээлийн төлбөр төлнө." },
      { number: "452", text: "Зээлийн төлбөр хугацаандаа төлөгдөөгүй бол алданги төлнө." },
    ]);
    const result = await ask([labor, civil], "Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?");

    // Every article contains two question terms and both laws get the same
    // domain bonus, so all four tie; the tie for the third slot goes to plan
    // order (Labor Law first). Before M1 the Labor Law search had no domain
    // bonus and the Civil Code's second article always took this slot.
    expect(ranked(result)).toEqual([`${LABOR_URL}#122`, `${CIVIL_URL}#451`, `${LABOR_URL}#123`]);
  });

  it("M3. a mixed question still answers from the Civil Code when the corpus has no Labor Law", async () => {
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлдэгч зээлийн төлбөр төлөх үүргээ биелүүлнэ." },
    ]);
    const result = await ask([civil], "Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?");

    expect(urlsOf(result)).toEqual([CIVIL_URL]);
  });

  it("M4. a civil-dominant mixed question: two strong Civil Code matches still outnumber one weak Labor Law match", async () => {
    // "Ажил олгогчоос авсан зээлээ цалингаас суутгуулж болох уу?" is mostly a
    // loan question. Labor Law articles each contain one question term
    // (0.72 + 0.12); Civil Code articles contain two (0.78 + 0.12).
    const labor = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
      { number: "122", text: "Цалингаас суутгал хийх журмыг дотоод журмаар тогтооно." },
      { number: "123", text: "Хөдөлмөрийн хөлсийг цалингаас бусад хэлбэрээр олгохгүй." },
    ]);
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлдэгч зээлээ хугацаанд нь төлөх ба зээлдүүлэгч зээлээ суутгуулж авах эрхтэй." },
      { number: "452", text: "Зээлээ авсан этгээд гэрээнд заасан хүүг төлнө." },
    ]);
    const question = "Ажил олгогчоос авсан зээлээ цалингаас суутгуулж болох уу?";
    expect(candidateLawPlanForQuestion(inferLegalDomainFromText(question), question).topic).toBe("mixed");

    const result = await ask([labor, civil], question);

    expect(urlsOf(result)).toEqual([LABOR_URL, CIVIL_URL, CIVIL_URL]);
    expect(ranked(result).slice(1).sort()).toEqual([`${CIVIL_URL}#451`, `${CIVIL_URL}#452`]);
  });

  it("M5. known limitation: the Labor Law always takes the first slot of a mixed answer, even when weaker", async () => {
    // Which law is the question's primary subject is not inferred yet
    // (future improvement). This pins today's behaviour so a change to it
    // is deliberate.
    const labor = law("labor-2021", LABOR_LAW_LAW_ID, "ХӨДӨЛМӨРИЙН ТУХАЙ", [
      { number: "122", text: "Цалингаас суутгал хийх журмыг дотоод журмаар тогтооно." },
    ]);
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [
      { number: "451", text: "Зээлдэгч зээлээ хугацаанд нь төлөх ба зээлдүүлэгч зээлээ суутгуулж авах эрхтэй." },
    ]);
    const result = await ask([labor, civil], "Ажил олгогчоос авсан зээлээ цалингаас суутгуулж болох уу?");

    expect(result.kind).toBe("retrieved");
    if (result.kind === "retrieved") {
      expect(result.authorities[0]?.sourceUrl).toBe(LABOR_URL);
      expect(result.authorities[1]?.sourceUrl).toBe(CIVIL_URL);
    }
  });

  it("M6. a mixed question never takes the repealed 1999 law or the Labor Law's repealing act", async () => {
    const loanText = "Ажил олгогч ажилтны цалингаас зээлийн төлбөр суутгах бол бичгээр зөвшөөрөл авна.";
    const civil = law("civil", "299", "ИРГЭНИЙ ХУУЛЬ", [{ number: "451", text: "Зээлдэгч зээлийн төлбөр төлнө." }]);
    const result = await ask(
      [
        law("labor-1999", "565", "ХӨДӨЛМӨРИЙН ТУХАЙ", [{ number: "50", text: loanText }]),
        law("labor-repealing", "16230709584961", "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ", [
          { number: "1", text: loanText },
        ]),
        civil,
      ],
      "Ажил олгогч цалингаас зээлийн төлбөр суутгаж болох уу?",
    );

    expect(urlsOf(result)).toEqual([CIVIL_URL]);
    expect(urlsOf(result)).not.toContain(OLD_LABOR_URL);
    expect(urlsOf(result)).not.toContain(LABOR_REPEALING_URL);
  });
});
