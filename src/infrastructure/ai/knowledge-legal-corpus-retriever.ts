import type {
  LegalCitationVerifyResult,
  LegalCorpusAuthority,
  LegalCorpusRetriever,
  LegalCorpusRetrieveInput,
  LegalCorpusRetrieveResult,
  LegalCorpusVerifyInput,
} from "@/application/ai/legal-corpus";
import {
  CitationVerificationStatus,
  verifyHintFromRetrieved,
} from "@/application/ai/legal-corpus";
import { detectExactCitation } from "@/engine/citation";
import {
  canonicalLawEntryById,
  candidateLawPlanForQuestion,
  CIVIL_CODE_LAW_ID,
  LABOR_LAW_LAW_ID,
  lawIdlessExclusionTitles,
  REPEALED_LABOR_LAW_ID,
  resolveCanonicalLawIdentity,
} from "@/engine/citation/canonical-law-titles";
import {
  documentIsCanonicalLaw,
  isRelatedActOf,
  normalizeLawTitle,
  rankAcrossLawsRoundRobin,
} from "@/engine/citation/law-title-identity";
import { extractConstitutionParagraph } from "@/engine/knowledge/repository/constitution-paragraph";
import type { DetectedExactCitation } from "@/engine/citation";
import {
  evaluateVersionForTemporalQuery,
  parseLegalTemporalQueryIntent,
  type LegalTemporalExplicitRelation,
  type LegalTemporalQueryIntent,
} from "@/engine/knowledge";
import {
  inferLegalDomainFromText,
  MIN_OPEN_QUESTION_CITATION_SCORE,
  stripLegalHtmlTags,
} from "@/engine/knowledge/repository/article-search";
import { KnowledgeMatchKind } from "@/engine/knowledge/types";
import type {
  IKnowledgeRepository,
  KnowledgeArticleHit,
  StoredKnowledgeDocument,
} from "@/engine/knowledge/types";

export const LOCAL_LEGAL_SOURCE_TYPE = "legal-knowledge";
const MAX_OPEN_QUESTION_AUTHORITIES = 3;

type LookupHitsResult =
  | {
      kind: "hits";
      hits: Array<{ hit: KnowledgeArticleHit; authority: LegalCorpusAuthority }>;
    }
  | { kind: "as_of_unavailable" };

function unavailableNotFound(): LegalCorpusRetrieveResult {
  return {
    kind: "unavailable",
    reason: "not_found",
    authorities: [],
    retrievedAt: null,
  };
}

function asOfUnavailable(): LegalCorpusRetrieveResult {
  return {
    kind: "as_of_unavailable",
    authorities: [],
    retrievedAt: null,
  };
}

function hasVerifiedProvenance(
  document: StoredKnowledgeDocument | null,
): document is StoredKnowledgeDocument {
  const sha = document?.provenance?.sha256?.trim();
  const archiveId = document?.provenance?.archiveId?.trim();
  return Boolean(sha && archiveId);
}

function titleMatchesHint(title: string, hint: string): boolean {
  return title.toLowerCase().includes(hint.toLowerCase().trim());
}

type OpenQuestionContext = {
  intent: LegalTemporalQueryIntent;
  nowIsoDate: string;
  explicitRelations: readonly LegalTemporalExplicitRelation[];
};

type OpenQuestionGroup = {
  /** Verified authorities of one law/domain, best first. */
  verified: Array<{ item: LegalCorpusAuthority; score: number }>;
  /** Some candidate had archive provenance (drives as_of_unavailable). */
  hadProvenancedCandidate: boolean;
};

const LABOR_LAW_TITLE = canonicalLawEntryById(LABOR_LAW_LAW_ID)?.title ?? "";
const CIVIL_CODE_TITLE = canonicalLawEntryById(CIVIL_CODE_LAW_ID)?.title ?? "";

/**
 * A CIVIL question without employment vocabulary is never answered from
 * the Labor Law (any version) or from an act repealing / implementing /
 * amending the Labor Law or the Civil Code.
 */
function isAllowedForCivilOnlyQuestion(hit: KnowledgeArticleHit): boolean {
  const lawId = hit.lawId?.trim() ?? "";
  if (lawId === LABOR_LAW_LAW_ID || lawId === REPEALED_LABOR_LAW_ID) {
    return false;
  }
  if (normalizeLawTitle(hit.documentTitle) === normalizeLawTitle(LABOR_LAW_TITLE)) {
    return false;
  }
  return (
    !isRelatedActOf(hit.documentTitle, LABOR_LAW_TITLE) &&
    !isRelatedActOf(hit.documentTitle, CIVIL_CODE_TITLE)
  );
}

/**
 * Whether an exact-citation candidate may answer the cited law:
 * - strict canonical law: documentIsCanonicalLaw (lawId AND title, never a
 *   satellite act, never a row without lawId). This also re-checks every
 *   row the unscoped fallback search returns, so the fallback can never
 *   switch to a different law.
 * - non-strict canonical law (Criminal Code): previous lawId / title-hint
 *   rule, plus the related-act guard.
 * - no canonical law: title hint, plus the related-act guard (a citation
 *   of "Эрүүл мэндийн тухай хууль" never resolves to its repealing or
 *   amending act). When the hint itself names a satellite act, that act is
 *   what was asked for and isRelatedActOf does not reject it.
 */
function exactCitationCandidateAllowed(
  hit: KnowledgeArticleHit,
  citation: DetectedExactCitation,
  identity: ReturnType<typeof resolveCanonicalLawIdentity>,
): boolean {
  const entry = identity.entry;
  if (entry?.strictIdentity) {
    return documentIsCanonicalLaw({ lawId: hit.lawId, title: hit.documentTitle }, entry).ok;
  }
  const relatedTo = entry?.title ?? citation.titleHint;
  if (isRelatedActOf(hit.documentTitle, relatedTo)) {
    return false;
  }
  return (
    titleMatchesHint(hit.documentTitle, citation.titleHint) ||
    identity.preferredLawIds.includes(hit.lawId ?? "")
  );
}

function wantedArticleNumbers(citation: DetectedExactCitation): string[] {
  const dotted = citation.paragraph
    ? `${citation.article}.${citation.paragraph}`
    : citation.article;
  if (citation.paragraph && dotted !== citation.article) {
    return [dotted, citation.article];
  }
  return [citation.article];
}

function articleNumberOf(hit: KnowledgeArticleHit): string {
  return (hit.articleNumber ?? "").trim();
}

function preferDottedHits(
  hits: KnowledgeArticleHit[],
  citation: DetectedExactCitation,
): KnowledgeArticleHit[] {
  if (!citation.paragraph) {
    return hits;
  }
  const dotted = `${citation.article}.${citation.paragraph}`;
  const exactDotted = hits.filter((hit) => articleNumberOf(hit) === dotted);
  return exactDotted.length > 0 ? exactDotted : hits;
}

function uniqueByArticleId(hits: KnowledgeArticleHit[]): KnowledgeArticleHit[] {
  const seen = new Set<string>();
  const out: KnowledgeArticleHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.articleId)) {
      continue;
    }
    seen.add(hit.articleId);
    out.push(hit);
  }
  return out;
}

function isoDateFromClock(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function versionIsProven(
  document: StoredKnowledgeDocument,
  intent: LegalTemporalQueryIntent,
  nowIsoDate: string,
  explicitRelations: readonly LegalTemporalExplicitRelation[],
): boolean {
  return evaluateVersionForTemporalQuery(
    {
      validFrom: document.metadata.validFrom ?? null,
      validTo: document.metadata.validTo ?? null,
      lawId: document.provenance?.lawId ?? null,
      sourceStatus: document.metadata.sourceStatus ?? null,
      explicitRelations,
      title: document.title,
    },
    intent,
    nowIsoDate,
  ).proven;
}

/**
 * Exact title + article lookup over {@link IKnowledgeRepository}.
 * No embeddings, no semantic RAG, no invented statute text.
 *
 * Historical/current questions are filtered with
 * {@link evaluateVersionForTemporalQuery}. UNKNOWN is never grounded as
 * verified applicable law. Unspecified questions still require provenance
 * but do not treat the latest scrape as current force.
 */
export class KnowledgeLegalCorpusRetriever implements LegalCorpusRetriever {
  constructor(
    private readonly knowledge: IKnowledgeRepository,
    private readonly options: {
      now?: () => Date;
    } = {},
  ) {}

  async retrieveExactCitation(
    input: LegalCorpusRetrieveInput,
  ): Promise<LegalCorpusRetrieveResult> {
    const hits = await this.lookupVerifiedHits({
      question: input.question,
      query: input.query || input.question,
      explicitRelations: input.explicitRelations ?? [],
    });
    return this.hitsToRetrieveResult(hits);
  }

  /**
   * Single-pass combination of retrieveExactCitation + verifyCitation for
   * this in-process retriever. resolve-legal-authorities.ts previously
   * called both methods back to back with the same effective inputs, which
   * ran the full lookupVerifiedHits search (including its DB round-trips)
   * twice for one exact-citation question. Here the search runs once and
   * both outputs are derived from that single result — the verification
   * logic itself (VALID/CONFLICT/UNRESOLVED derivation, nodeId hint check)
   * is unchanged, just no longer re-fetched from scratch.
   */
  async retrieveAndVerifyExactCitation(input: LegalCorpusRetrieveInput): Promise<{
    retrieved: LegalCorpusRetrieveResult;
    verification: LegalCitationVerifyResult;
  }> {
    const hits = await this.lookupVerifiedHits({
      question: input.question,
      query: input.query || input.question,
      explicitRelations: input.explicitRelations ?? [],
    });
    const retrieved = this.hitsToRetrieveResult(hits);
    const hint =
      retrieved.kind === "retrieved"
        ? verifyHintFromRetrieved(retrieved.authorities)
        : {};
    const verification = this.hitsToVerifyResult(hits, {
      query: input.query,
      nodeId: hint.nodeId ?? null,
    });
    return { retrieved, verification };
  }

  private hitsToRetrieveResult(
    hits: LookupHitsResult,
  ): LegalCorpusRetrieveResult {
    if (hits.kind === "as_of_unavailable") {
      return asOfUnavailable();
    }
    if (hits.hits.length === 0) {
      return unavailableNotFound();
    }
    return {
      kind: "retrieved",
      status: "ok",
      authorities: hits.hits.map((item) => item.authority),
      retrievedAt: new Date().toISOString(),
    };
  }
  async retrieveLegalQuestion(
    input: LegalCorpusRetrieveInput,
  ): Promise<LegalCorpusRetrieveResult> {
    const temporalText = [input.question, input.query]
      .filter((part) => part?.trim())
      .join(" ");
    const questionText = (input.question || input.query || "").trim();
    const domain = inferLegalDomainFromText(questionText);
    // Same law plan as the official-web tier (candidateLawPlanForQuestion):
    // employment-only → Labor Law (by lawId), CIVIL without employment
    // vocabulary → never the Labor Law, both → each law ranked separately.
    const plan = candidateLawPlanForQuestion(domain, questionText);

    const ctx: OpenQuestionContext = {
      intent: parseLegalTemporalQueryIntent(temporalText),
      nowIsoDate: isoDateFromClock(this.options.now?.() ?? new Date()),
      explicitRelations: input.explicitRelations ?? [],
    };

    const groups: OpenQuestionGroup[] = [];
    if (plan.topic === "labor" || plan.topic === "mixed") {
      groups.push(await this.collectLaborLawGroup(questionText, ctx));
    }
    if (plan.topic === "civil" || plan.topic === "mixed") {
      groups.push(
        await this.collectOpenQuestionGroup(
          // Labor Law rows are dropped in the store query — by lawId, and
          // lawId-less rows by exact Labor Law title — so they can never
          // fill the candidate window; isAllowedForCivilOnlyQuestion still
          // catches other title forms and the Labor Law's satellite acts.
          {
            text: questionText,
            domain: "CIVIL",
            excludeLawIds: [LABOR_LAW_LAW_ID, REPEALED_LABOR_LAW_ID],
            excludeLawIdlessTitles: lawIdlessExclusionTitles(LABOR_LAW_LAW_ID),
          },
          MIN_OPEN_QUESTION_CITATION_SCORE,
          isAllowedForCivilOnlyQuestion,
          ctx,
        ),
      );
    }
    if (plan.topic === "other") {
      // Prefer no citations over unrelated Article-1 noise from weak OR search.
      const minScore = domain
        ? MIN_OPEN_QUESTION_CITATION_SCORE
        : Math.max(MIN_OPEN_QUESTION_CITATION_SCORE, 0.8);
      groups.push(
        await this.collectOpenQuestionGroup(
          { text: questionText, domain },
          minScore,
          () => true,
          ctx,
        ),
      );
    }

    const authorities =
      plan.mode === "round_robin"
        ? rankAcrossLawsRoundRobin(
            groups.map((group) => group.verified),
            MAX_OPEN_QUESTION_AUTHORITIES,
          )
        : (groups[0]?.verified ?? [])
            .slice(0, MAX_OPEN_QUESTION_AUTHORITIES)
            .map((entry) => entry.item);

    if (authorities.length === 0) {
      const requiresProof =
        ctx.intent.kind === "HISTORICAL" || ctx.intent.kind === "CURRENT";
      if (requiresProof && groups.some((group) => group.hadProvenancedCandidate)) {
        return asOfUnavailable();
      }
      return unavailableNotFound();
    }

    return {
      kind: "retrieved",
      status: "ok",
      authorities,
      retrievedAt: new Date().toISOString(),
    };
  }

  /**
   * Labor Law articles for an open question, scoped by lawId (not by a
   * title ILIKE, which also matches the Labor Safety, Minimum Wage and
   * repealing acts) and re-checked with documentIsCanonicalLaw. Searched
   * with domain CIVIL as well, so Labor Law articles get the same +0.12
   * domain bonus the Civil Code group gets ("хөдөлмөр" is a CIVIL title
   * hint): without it, title-only matches fell under the citation floor and
   * a mixed answer's score-ranked slots always favoured the Civil Code.
   */
  private collectLaborLawGroup(
    questionText: string,
    ctx: OpenQuestionContext,
  ): Promise<OpenQuestionGroup> {
    const laborLaw = canonicalLawEntryById(LABOR_LAW_LAW_ID);
    return this.collectOpenQuestionGroup(
      { text: questionText, domain: "CIVIL", lawId: LABOR_LAW_LAW_ID },
      MIN_OPEN_QUESTION_CITATION_SCORE,
      (hit) =>
        Boolean(laborLaw) &&
        documentIsCanonicalLaw(
          { lawId: hit.lawId, title: hit.documentTitle },
          laborLaw!,
        ).ok,
      ctx,
    );
  }

  /**
   * One law's (or one domain's) open-question candidates, verified the same
   * way as before: score floor, provenance, temporal proof. `accept` drops
   * hits that belong to the wrong law before verification.
   */
  private async collectOpenQuestionGroup(
    scope: {
      text: string;
      domain?: string | null;
      lawId?: string;
      excludeLawIds?: readonly string[];
      excludeLawIdlessTitles?: readonly string[];
    },
    minScore: number,
    accept: (hit: KnowledgeArticleHit) => boolean,
    ctx: OpenQuestionContext,
  ): Promise<OpenQuestionGroup> {
    const hits = await this.knowledge.searchArticles({
      text: scope.text,
      ...(scope.domain ? { domain: scope.domain } : {}),
      ...(scope.lawId ? { lawId: scope.lawId } : {}),
      ...(scope.excludeLawIds ? { excludeLawIds: scope.excludeLawIds } : {}),
      ...(scope.excludeLawIdlessTitles ? { excludeLawIdlessTitles: scope.excludeLawIdlessTitles } : {}),
      jurisdiction: "MN",
      officialSourceKinds: "all",
      limit: 12,
    });

    const uniqueHits = uniqueByArticleId(hits).filter(
      (hit) => hit.score >= minScore && accept(hit),
    );

    const documents = await Promise.all(
      uniqueHits.map((hit) => this.knowledge.findById(hit.documentId)),
    );
    const documentById = new Map(
      documents
        .filter((document): document is StoredKnowledgeDocument =>
          Boolean(document),
        )
        .map((document) => [document.id, document] as const),
    );

    const verified: OpenQuestionGroup["verified"] = [];
    for (const hit of uniqueHits) {
      if (verified.length >= MAX_OPEN_QUESTION_AUTHORITIES) {
        break;
      }
      const document = documentById.get(hit.documentId);
      if (!document || !hasVerifiedProvenance(document)) {
        continue;
      }
      if (!versionIsProven(document, ctx.intent, ctx.nowIsoDate, ctx.explicitRelations)) {
        continue;
      }
      verified.push({
        item: toLocalAuthority(
          hit,
          document,
          {
            article: articleNumberOf(hit),
            paragraph: null,
            locator: articleNumberOf(hit),
            titleHint: hit.documentTitle,
          } as DetectedExactCitation,
        ),
        score: hit.score,
      });
    }

    return {
      verified,
      hadProvenancedCandidate: uniqueHits.some((hit) =>
        hasVerifiedProvenance(documentById.get(hit.documentId) ?? null),
      ),
    };
  }
  async verifyCitation(
    input: LegalCorpusVerifyInput,
  ): Promise<LegalCitationVerifyResult> {
    const hits = await this.lookupVerifiedHits({
      question: input.question,
      query: input.query,
      explicitRelations: input.explicitRelations ?? [],
    });
    return this.hitsToVerifyResult(hits, {
      query: input.query,
      nodeId: input.nodeId ?? null,
    });
  }

  private hitsToVerifyResult(
    hits: LookupHitsResult,
    input: { query: string; nodeId: string | null | undefined },
  ): LegalCitationVerifyResult {
    if (hits.kind === "as_of_unavailable") {
      return {
        ok: true,
        verdict: {
          query: input.query,
          status: CitationVerificationStatus.UNRESOLVED,
          nodeId: null,
          documentVersionId: null,
          locator: null,
          reasons: ["temporal_applicability_unknown"],
        },
      };
    }
    if (hits.hits.length === 0) {
      return {
        ok: true,
        verdict: {
          query: input.query,
          status: CitationVerificationStatus.UNRESOLVED,
          nodeId: null,
          documentVersionId: null,
          locator: null,
          reasons: ["citation_not_in_local_corpus"],
        },
      };
    }

    if (hits.hits.length > 1) {
      return {
        ok: true,
        verdict: {
          query: input.query,
          status: CitationVerificationStatus.CONFLICT,
          nodeId: null,
          documentVersionId: null,
          locator: null,
          reasons: ["citation_conflict"],
        },
      };
    }

    const [hit] = hits.hits;
    if (input.nodeId && hit && hit.authority.nodeId !== input.nodeId) {
      return {
        ok: true,
        verdict: {
          query: input.query,
          status: CitationVerificationStatus.UNRESOLVED,
          nodeId: null,
          documentVersionId: null,
          locator: null,
          reasons: ["citation_unresolved"],
        },
      };
    }

    return {
      ok: true,
      verdict: {
        query: input.query,
        status: CitationVerificationStatus.VALID,
        nodeId: hit?.authority.nodeId ?? null,
        documentVersionId: hit?.authority.documentVersionId ?? null,
        locator: hit?.authority.locator ?? null,
        reasons: ["citation_unique", "local_provenance"],
      },
    };
  }

  private async lookupVerifiedHits(input: {
    question?: string;
    query: string;
    explicitRelations: readonly LegalTemporalExplicitRelation[];
  }): Promise<LookupHitsResult> {
    const temporalText = [input.question, input.query]
      .filter((part) => part?.trim())
      .join(" ");
    const citation =
      detectExactCitation(input.query) ??
      (input.question ? detectExactCitation(input.question) : null) ??
      detectExactCitation(temporalText);
    if (!citation) {
      return { kind: "hits", hits: [] };
    }

    const intent = parseLegalTemporalQueryIntent(temporalText);
    const nowIsoDate = isoDateFromClock(this.options.now?.() ?? new Date());
    const explicitRelations = input.explicitRelations;

    const identity = resolveCanonicalLawIdentity(citation);
    const collected: KnowledgeArticleHit[] = [];

    for (const articleNumber of wantedArticleNumbers(citation)) {
      const baseQuery = {
        text: citation.titleHint,
        articleNumber,
        paragraphNumber: citation.paragraph,
        jurisdiction: "MN" as const,
        titleTerms: identity.titleTerms,
        excludeTitleTerms: identity.excludeTitleTerms,
        officialSourceKinds: "all" as const,
        limit: 20,
      };

      // Canonical law ids eliminate the global article-number candidate trap.
      if (identity.preferredLawIds.length === 1) {
        const scoped = await this.knowledge.searchArticles({
          ...baseQuery,
          lawId: identity.preferredLawIds[0],
        });
        collected.push(
          ...(scoped.length > 0
            ? scoped
            : await this.knowledge.searchArticles(baseQuery)),
        );
      } else {
        collected.push(...(await this.knowledge.searchArticles(baseQuery)));
      }
    }

    // Every candidate — scoped or from the unscoped fallback — is re-checked
    // against the cited law's identity; nothing left means not_found, never
    // an article of a different law.
    const exact = uniqueByArticleId(collected).filter(
      (hit) =>
        hit.matchKind === KnowledgeMatchKind.ARTICLE_NUMBER &&
        exactCitationCandidateAllowed(hit, citation, identity),
    );
    const preferred = preferDottedHits(exact, citation);

    // Batched hydration instead of one findById round-trip per hit —
    // preferred.length is typically small but each findById was a
    // sequential DB round-trip; findByIds does it in one query, and
    // documentById restores the per-hit lookup preferred's loop needs.
    const preferredDocuments = await this.knowledge.findByIds(
      preferred.map((hit) => hit.documentId),
    );
    const preferredDocumentById = new Map(
      preferredDocuments.map((document) => [document.id, document] as const),
    );

    const verified: Array<{
      hit: KnowledgeArticleHit;
      authority: LegalCorpusAuthority;
    }> = [];

    for (const hit of preferred) {
      const document = preferredDocumentById.get(hit.documentId) ?? null;
      if (!hasVerifiedProvenance(document)) {
        continue;
      }
      if (!versionIsProven(document, intent, nowIsoDate, explicitRelations)) {
        continue;
      }
      const excerpt =
        citation.paragraph && hit.lawId === "367" && citation.article === "1"
          ? extractConstitutionParagraph(hit.articleText, citation.paragraph)
          : null;

      verified.push({
        hit,
        authority: toLocalAuthority(
          hit,
          document,
          citation,
          excerpt ?? undefined,
        ),
      });
    }

    const requiresProof =
      intent.kind === "HISTORICAL" || intent.kind === "CURRENT";
    if (
      requiresProof &&
      preferred.length > 0 &&
      verified.length === 0 &&
      preferred.some((hit) =>
        hasVerifiedProvenance(preferredDocumentById.get(hit.documentId) ?? null),
      )
    ) {
      return { kind: "as_of_unavailable" };
    }

    return { kind: "hits", hits: verified };
  }
}

function toLocalAuthority(
  hit: KnowledgeArticleHit,
  document: StoredKnowledgeDocument,
  citation: DetectedExactCitation,
  excerptOverride?: string,
): LegalCorpusAuthority {
  const dotted = citation.paragraph
    ? `${citation.article}.${citation.paragraph}`
    : citation.article;
  const articleNumber = articleNumberOf(hit) || dotted;
  const sourceUrl =
    document.provenance?.originalUrl?.trim() ||
    hit.officialUrl?.trim() ||
    hit.sourceUrl?.trim() ||
    "";
  const sha = document.provenance?.sha256 ?? "";
  const archiveId = document.provenance?.archiveId ?? "";
  const sourceVersion = hit.sourceVersion?.trim() || null;
  const documentVersionId = sourceVersion || document.id;

  return {
    nodeId: hit.articleId,
    documentId: hit.documentId,
    documentVersionId,
    locator: citation.locator,
    title: stripLegalHtmlTags(hit.documentTitle),
    excerpt: excerptOverride ?? hit.articleText,
    contentHash: sha,
    sourceContentHash: sha,
    parserId: LOCAL_LEGAL_SOURCE_TYPE,
    archiveRecordId: archiveId,
    effectiveFrom: hit.validFrom,
    effectiveTo: hit.validTo,
    sourceUrl: sourceUrl || null,
    sourceVersion,
    article: articleNumber || null,
    paragraph: citation.paragraph,
    sourceType: LOCAL_LEGAL_SOURCE_TYPE,
  };
}
