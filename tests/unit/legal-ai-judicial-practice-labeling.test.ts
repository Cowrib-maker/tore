import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { LegalAiSafeCitation } from "@/application/ai/legal-ai-citation";
import { LegalAiCitationList } from "@/components/legal-ai/legal-ai-citation-list";
import {
  COURT_DECISION_SOURCE_TYPE,
  isJudicialPracticeSource,
  legalSourceKind,
} from "@/domain/legal-ai/legal-source-kind";
import { PromptBuilderService } from "@/engine/gateway/prompt-builder.service";
import { DomainLabel, UserType, type VerifiedLegalAuthority } from "@/engine/gateway/types";
import { COURT_LEGAL_SOURCE_TYPE } from "@/infrastructure/ai/court-decision-legal-corpus-retriever";

/**
 * Legal AI source policy: legislation is the primary source; court decisions
 * are a separately labelled "Шүүхийн практик" source, never presented as
 * legislation, and their metadata is shown only as stored — never invented.
 */

const statute: VerifiedLegalAuthority = {
  title: "Иргэний хууль",
  locator: "art-227",
  excerpt: "Гэрээний үүргийг зохих ёсоор биелүүлнэ.",
  documentId: "law-1",
  documentVersionId: "law-1",
  nodeId: "law-1-227",
  effectiveFrom: "2002-09-01",
  effectiveTo: null,
  sourceVersion: "v2024",
  sourceType: "legal-data-engine",
};

const courtDecision: VerifiedLegalAuthority = {
  title: "Улаанбаатар хотын Иргэний хэргийн давж заалдах шатны шүүхийн магадлал",
  locator: "209/МА2026/00036",
  excerpt: "Шүүх гэрээний үүргийг зөрчсөн гэж дүгнэв.",
  documentId: "judgment-1",
  documentVersionId: "judgment-1",
  nodeId: "judgment-1-0",
  effectiveFrom: "2026-03-14",
  effectiveTo: null,
  sourceVersion: "209/МА2026/00036",
  sourceUrl: "https://shuukh.mn/example",
  sourceType: COURT_DECISION_SOURCE_TYPE,
};

function buildPrompt(authorities: VerifiedLegalAuthority[]): string {
  const bundle = new PromptBuilderService().build({
    message: "Гэрээний үүрэг зөрчсөн тохиолдолд яах вэ?",
    userType: UserType.PUBLIC,
    domain: DomainLabel.LEGAL,
    corpusAvailable: true,
    verifiedAuthorities: authorities,
  });
  return bundle.systemPrompt;
}

function citation(overrides: Partial<LegalAiSafeCitation>): LegalAiSafeCitation {
  return {
    id: "c",
    sourceType: "legal-data-engine",
    title: "Иргэний хууль",
    article: "227",
    paragraph: null,
    sourceUrl: null,
    sourceVersion: null,
    validFrom: null,
    validTo: null,
    ...overrides,
  };
}

describe("legalSourceKind", () => {
  it("classifies only the court-decision tier as judicial practice", () => {
    expect(legalSourceKind(COURT_DECISION_SOURCE_TYPE)).toBe("JUDICIAL_PRACTICE");
    expect(legalSourceKind(" Court-Decision ")).toBe("JUDICIAL_PRACTICE");
    expect(legalSourceKind("legal-data-engine")).toBe("LEGISLATION");
    expect(legalSourceKind(undefined)).toBe("LEGISLATION");
    expect(isJudicialPracticeSource(null)).toBe(false);
  });

  it("is the same tag the court-decision retriever emits", () => {
    expect(COURT_LEGAL_SOURCE_TYPE).toBe(COURT_DECISION_SOURCE_TYPE);
  });
});

describe("prompt: court decisions are labelled judicial practice, not legislation", () => {
  it("tags each verified source with its kind and court metadata labels", () => {
    const prompt = buildPrompt([statute, courtDecision]);

    expect(prompt).toContain(
      "[1] Иргэний хууль\nsourceKind: LEGISLATION (Хууль тогтоомж — primary legal source)",
    );
    expect(prompt).toContain(
      `[2] ${courtDecision.title}\nsourceKind: JUDICIAL_PRACTICE (Шүүхийн практик — court decision, NOT legislation)`,
    );
    expect(prompt).toContain("caseNumber: 209/МА2026/00036");
    expect(prompt).toContain("decisionDate: 2026-03-14");
    // A judgment's date is not statute validity.
    expect(prompt).not.toContain("validFrom: 2026-03-14");
    expect(prompt).toContain("validFrom: 2002-09-01");
  });

  it("adds the source-kind rules only when judicial practice is present", () => {
    const mixed = buildPrompt([statute, courtDecision]);
    expect(mixed).toContain("SOURCE KINDS");
    expect(mixed).toContain("Never present a court decision as legislation.");
    expect(mixed).toContain('"Шүүхийн практик" гэж тусад нь шошгол');

    const statuteOnly = buildPrompt([statute]);
    expect(statuteOnly).not.toContain("SOURCE KINDS");
    expect(statuteOnly).not.toContain("JUDICIAL_PRACTICE");
  });

  it("never fabricates court metadata that the source does not carry", () => {
    const prompt = buildPrompt([
      { ...courtDecision, sourceVersion: null, effectiveFrom: null, sourceUrl: null },
    ]);
    expect(prompt).not.toContain("caseNumber:");
    expect(prompt).not.toContain("decisionDate:");
    expect(prompt).not.toContain("sourceUrl:");
  });
});

describe("citation UI: separate Шүүхийн практик section", () => {
  const legislationCitation = citation({
    id: "law",
    sourceVersion: "v2024",
    validFrom: "2002-09-01",
  });
  const courtCitation = citation({
    id: "court",
    sourceType: COURT_DECISION_SOURCE_TYPE,
    title: courtDecision.title,
    article: null,
    sourceVersion: "209/МА2026/00036",
    validFrom: "2026-03-14",
    sourceUrl: "https://shuukh.mn/example",
  });

  it("lists legislation first and court decisions in their own labelled section", () => {
    const html = renderToStaticMarkup(
      createElement(LegalAiCitationList, { citations: [courtCitation, legislationCitation] }),
    );

    const legislationAt = html.indexOf('aria-label="Хууль тогтоомж"');
    const practiceAt = html.indexOf('aria-label="Шүүхийн практик"');
    expect(legislationAt).toBeGreaterThan(-1);
    expect(practiceAt).toBeGreaterThan(legislationAt);

    const practice = html.slice(practiceAt);
    expect(practice).toContain(courtDecision.title);
    expect(practice).toContain("Хэрэг/шийдвэрийн дугаар: 209/МА2026/00036");
    expect(practice).toContain("Шийдвэрийн огноо: 2026-03-14");
    expect(practice).toContain("хууль тогтоомж биш");
    // Statute-only labels must not be applied to a judgment.
    expect(practice).not.toContain("Хүчинтэй:");
    expect(practice).not.toContain("Хувилбар:");
    expect(practice).not.toContain("дүгээр зүйл");

    const legislation = html.slice(legislationAt, practiceAt);
    expect(legislation).toContain("227 дүгээр зүйл");
    expect(legislation).not.toContain(courtDecision.title);
  });

  it("shows only the court metadata that is present", () => {
    const html = renderToStaticMarkup(
      createElement(LegalAiCitationList, {
        citations: [{ ...courtCitation, sourceVersion: null, validFrom: null, sourceUrl: null }],
      }),
    );
    expect(html).toContain("Шүүхийн практик");
    expect(html).not.toContain("Хэрэг/шийдвэрийн дугаар");
    expect(html).not.toContain("Шийдвэрийн огноо");
    expect(html).not.toContain("<a ");
  });

  it("keeps the legislation-only rendering without section headings", () => {
    const html = renderToStaticMarkup(
      createElement(LegalAiCitationList, { citations: [legislationCitation] }),
    );
    expect(html).not.toContain("Шүүхийн практик");
    expect(html).toContain("Хувилбар: v2024");
    expect(html).toContain("Хүчинтэй: 2002-09-01");
  });
});
