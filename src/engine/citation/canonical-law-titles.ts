import { inferLegalQuestionTopics } from "@/engine/knowledge/repository/article-search";
import { titleNormForStore } from "@/engine/knowledge/title-norm";

import { namesSatelliteAct, normalizeLawTitle, type CanonicalLawRef } from "./law-title-identity";
import type { DetectedExactCitation } from "./parse-exact-citation-query";

/** Иргэний хууль. */
export const CIVIL_CODE_LAW_ID = "299";
/**
 * Хөдөлмөрийн тухай хууль /Шинэчилсэн найруулга/ (2021). legalinfo lawId
 * 565 is the 1999 Labor Law, repealed with effect from 2022-01-01 — it must
 * never be fetched or cited as the Labor Law.
 */
export const LABOR_LAW_LAW_ID = "16230709635751";
/**
 * The 1999 Labor Law (legalinfo lawId 565), repealed from 2022-01-01. Not a
 * registry entry — never cited. Only used to keep its articles out of
 * civil-only answers when an older corpus still holds it.
 */
export const REPEALED_LABOR_LAW_ID = "565";

export type CanonicalLawEntry = CanonicalLawRef & {
  aliases: readonly string[];
  title: string;
  exclude: readonly string[];
  /**
   * true: an exact citation is only answered from a document that
   * documentIsCanonicalLaw proves is this law (lawId AND title). false:
   * the older lawId-preferred / title-hint behaviour is kept — used for the
   * Criminal Code, whose lawId (11634 vs 12172, both titled "ЭРҮҮГИЙН
   * ХУУЛЬ") has not been verified against the official source yet.
   */
  strictIdentity: boolean;
};

export type CanonicalLawIdentity = {
  preferredLawIds: string[];
  titleTerms: string[];
  excludeTitleTerms: string[];
  /** The matched registry entry, or null when the hint names no canonical law. */
  entry: CanonicalLawEntry | null;
};

const CANONICAL: readonly CanonicalLawEntry[] = [
  {
    aliases: ["монгол улсын үндсэн", "үндсэн хууль"],
    lawId: "367",
    title: "МОНГОЛ УЛСЫН ҮНДСЭН ХУУЛЬ",
    acceptedTitles: ["МОНГОЛ УЛСЫН ҮНДСЭН ХУУЛЬ"],
    exclude: ["цэц", "журам", "хавсралт", "нэмэлт"],
    strictIdentity: true,
  },
  {
    aliases: ["эрүүгийн"],
    // TODO: verify 11634 vs 12172 against legalinfo.mn before making strict.
    lawId: "11634",
    title: "ЭРҮҮГИЙН ХУУЛЬ",
    acceptedTitles: ["ЭРҮҮГИЙН ХУУЛЬ"],
    exclude: [],
    strictIdentity: false,
  },
  {
    aliases: ["хөдөлмөрийн"],
    lawId: LABOR_LAW_LAW_ID,
    title: "ХӨДӨЛМӨРИЙН ТУХАЙ",
    acceptedTitles: ["ХӨДӨЛМӨРИЙН ТУХАЙ"],
    exclude: [],
    strictIdentity: true,
  },
  {
    aliases: ["үндсэн хуулийн цэц"],
    lawId: "365",
    title: "МОНГОЛ УЛСЫН ҮНДСЭН ХУУЛИЙН ЦЭЦИЙН ТУХАЙ",
    acceptedTitles: ["МОНГОЛ УЛСЫН ҮНДСЭН ХУУЛИЙН ЦЭЦИЙН ТУХАЙ"],
    exclude: [],
    strictIdentity: true,
  },
  {
    aliases: ["иргэний"],
    lawId: CIVIL_CODE_LAW_ID,
    title: "ИРГЭНИЙ ХУУЛЬ",
    acceptedTitles: ["ИРГЭНИЙ ХУУЛЬ"],
    exclude: [],
    strictIdentity: true,
  },
];

const REVISED_EDITION_SUFFIX = " /Шинэчилсэн найруулга/";

/**
 * The exact title forms a registry law is stored under when its row carries
 * no lawId: each accepted title, bare and with "ХУУЛЬ", each with and without
 * the revised-edition suffix. Meant for case-insensitive equality in a store
 * query — never a substring — so another law, a repealing act or an
 * implementing act whose title merely starts with the same words is never
 * matched. Empty for ids outside the registry.
 */
export function lawIdlessExclusionTitles(lawId: string): readonly string[] {
  const entry = CANONICAL.find((candidate) => candidate.lawId === lawId);
  if (!entry) return [];
  const forms = new Set<string>();
  for (const accepted of entry.acceptedTitles) {
    const bases = /\sХУУЛЬ$/u.test(accepted) ? [accepted] : [accepted, `${accepted} ХУУЛЬ`];
    for (const base of bases) {
      forms.add(base);
      forms.add(`${base}${REVISED_EDITION_SUFFIX}`);
    }
  }
  return [...forms];
}

export { titleNormForStore };

/**
 * The lawIdlessExclusionTitles forms as title_norm values — what a store
 * query compares legal_knowledge_documents.title_norm against with exact
 * equality (IN), never LIKE.
 */
export function lawIdlessExclusionTitleNorms(lawId: string): readonly string[] {
  return [...new Set(lawIdlessExclusionTitles(lawId).map(titleNormForStore))];
}

export function canonicalLawEntryById(lawId: string): CanonicalLawEntry | null {
  return CANONICAL.find((entry) => entry.lawId === lawId) ?? null;
}

/**
 * Candidate law(s) for an open (non-exact-citation) legal question, keyed by
 * the coarse domain {@link inferLegalDomainFromText} infers from the
 * question text. Deliberately bounded to this same small, hand-verified
 * CANONICAL registry — never a free-text search — so a live official-source
 * lookup for an open question (see OfficialWebLegalCorpusRetriever) only
 * ever fetches one of these specific, known-good law pages. ADMINISTRATIVE
 * has no canonical entry yet, so it returns an empty list (an honest "no
 * candidate" rather than guessing at an unverified one). CIVIL is the Civil
 * Code only: the Labor Law is chosen by {@link candidateLawPlanForQuestion}
 * when the question is about employment, never added automatically.
 */
const DOMAIN_CANDIDATE_LAW_IDS: Record<string, readonly string[]> = {
  CRIMINAL: ["11634"],
  CIVIL: [CIVIL_CODE_LAW_ID],
  ADMINISTRATIVE: [],
};

export function candidateLawIdsForDomain(domain: string | null): readonly string[] {
  if (!domain) {
    return [];
  }
  return DOMAIN_CANDIDATE_LAW_IDS[domain.toUpperCase()] ?? [];
}

export type CandidateLawPlan = {
  /** Laws to search, in plan order. */
  lawIds: readonly string[];
  /**
   * single: take matches from the first law that has any; later laws are a
   *   fallback, never mixed in.
   * round_robin: the question spans these laws; each law is ranked on its
   *   own and they are combined with rankAcrossLawsRoundRobin.
   */
  mode: "single" | "round_robin";
  /**
   * labor: employment only → Labor Law. civil: CIVIL without employment
   * vocabulary → never the Labor Law. mixed: both. other: any other domain.
   */
  topic: "labor" | "civil" | "mixed" | "other";
};

/**
 * Which candidate laws an open question should be answered from — shared by
 * the local corpus tier and the official-web tier so both pick the same law:
 * - employment only → Labor Law alone. If it has no match the answer has no
 *   source, rather than Civil Code articles that merely share words like
 *   "гэрээ" and "цуцлах".
 * - employment + a specific Civil Code subject (loan, lease, sale,
 *   property) → both laws, each ranked separately (round_robin). Which of
 *   the two is the question's primary subject is NOT inferred yet — the
 *   Labor Law is always listed first (future improvement).
 * - CIVIL otherwise → the Civil Code only.
 */
export function candidateLawPlanForQuestion(
  domain: string | null,
  questionText: string,
): CandidateLawPlan {
  const base = candidateLawIdsForDomain(domain);
  if (domain?.toUpperCase() !== "CIVIL") {
    return { lawIds: base, mode: "single", topic: "other" };
  }
  const topics = inferLegalQuestionTopics(questionText);
  if (topics.labor && !topics.civilObligation) {
    return { lawIds: [LABOR_LAW_LAW_ID], mode: "single", topic: "labor" };
  }
  if (topics.labor && topics.civilObligation) {
    return { lawIds: [LABOR_LAW_LAW_ID, CIVIL_CODE_LAW_ID], mode: "round_robin", topic: "mixed" };
  }
  return { lawIds: base, mode: "single", topic: "civil" };
}

export function candidateLawIdsForQuestion(
  domain: string | null,
  questionText: string,
): readonly string[] {
  return candidateLawPlanForQuestion(domain, questionText).lawIds;
}

/**
 * Comparison key for a citation's title hint and for registry names: the
 * shared normalizeLawTitle, minus leading words that are never part of a
 * law's name but that the citation parser can leave on a hint:
 * - the cross-reference connector of a chained citation ("…17 дугаар
 *   зүйлд заасны дагуу Иргэний хуулийн 5…" → hint "заасны дагуу Иргэний");
 * - "Монгол Улсын" (and "МУ-ын", which the parser splits at the hyphen and
 *   passes on as "ын …"), so "Монгол Улсын Иргэний хууль" and "Иргэний
 *   хууль" are the same law.
 */
function canonicalKey(value: string): string {
  return normalizeLawTitle(value)
    .replace(/^(?:заасны\s+)?дагуу\s+/u, "")
    .replace(/^(?:монгол\s+улсын|му-?ын|ын)\s+/u, "")
    .trim();
}

/** Every exact name a registry entry answers to: aliases, title, accepted titles. */
function entryKeys(entry: CanonicalLawEntry): Set<string> {
  return new Set(
    [...entry.aliases, entry.title, ...entry.acceptedTitles].map(canonicalKey).filter(Boolean),
  );
}

const NO_CANONICAL: Omit<CanonicalLawIdentity, "titleTerms"> = {
  preferredLawIds: [],
  excludeTitleTerms: [],
  entry: null,
};

/**
 * Resolves a citation's title hint to a canonical law only when the hint IS
 * that law's name or alias (exact key match). A law whose name merely
 * contains an alias — "Иргэний хэрэг шүүхэд хянан шийдвэрлэх тухай",
 * "Иргэний бүртгэлийн тухай", "Эрүүгийн хэрэг хянан шийдвэрлэх тухай" — is a
 * different law and gets no canonical id, so neither tier binds it to the
 * Civil or Criminal Code.
 */
export function resolveCanonicalLawIdentity(
  citation: Pick<DetectedExactCitation, "titleHint">,
): CanonicalLawIdentity {
  const rawHint = citation.titleHint.trim();
  const titleTerms = rawHint ? [rawHint] : [];

  // "Хөдөлмөрийн тухай хууль хүчингүй болсонд тооцох тухай" names the
  // repealing act itself, not the Labor Law.
  if (namesSatelliteAct(rawHint)) {
    return { ...NO_CANONICAL, titleTerms };
  }

  const hint = canonicalKey(rawHint);
  const match = hint ? CANONICAL.find((entry) => entryKeys(entry).has(hint)) : undefined;

  if (!match) {
    return { ...NO_CANONICAL, titleTerms };
  }

  return {
    preferredLawIds: [match.lawId],
    titleTerms: [match.title],
    excludeTitleTerms: [...match.exclude],
    entry: match,
  };
}
