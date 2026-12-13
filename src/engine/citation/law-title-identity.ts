import { stripLegalHtmlTags } from "@/engine/knowledge/repository/article-search";

/**
 * Statute identity helpers shared by the local corpus tier and the
 * official-web tier: title normalization, classification of "satellite"
 * acts (repealing / implementing / amending acts whose titles embed another
 * law's title), and the canonical-law identity check used before any
 * article is presented as a provision of a specific, named law.
 *
 * Measured against the 947-title LegalInfo discovery manifest
 * (2026-12-13): 232 repealing, 126 implementing, 1 standalone amending act,
 * 1 Constitution, 587 other. Satellite acts are ~38% of the corpus, so they
 * are NEVER excluded wholesale — only when they relate to the specific law
 * being cited or searched (see {@link isRelatedActOf}).
 */

export type ActKind = "REPEALING" | "IMPLEMENTING" | "AMENDING" | "CONSTITUTION" | "LAW";

export type ActClassification = {
  kind: ActKind;
  /**
   * Normalized title of the law the act repeals / implements / amends,
   * unwrapped through nested satellite acts ("X хуулийг дагаж мөрдөх журмын
   * тухай хууль хүчингүй болсонд тооцох тухай" → X). Null for ordinary laws
   * and for satellite acts whose title names no law (e.g. 22 manifest titles
   * read only "хууль хүчингүй болсонд тооцох тухай").
   */
  rootSubject: string | null;
};

/** Trailing tokens that are grammatical noise on a title or citation hint. */
const LAW_SUFFIX_WORD = /^(?:хууль|хуулийн|хуулийг|хуулиар|хуультай|хуульд|тухай)$/u;

function lowerTitle(value: string): string {
  return stripLegalHtmlTags(value)
    .toLocaleLowerCase("mn-MN")
    .replace(/[«»"'’“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Stable identity key for a law title or a citation's title hint. Same
 * algorithm as the official-web tier's canonicalizeLawTitle (kept in step
 * by tests), plus HTML stripping: lowercased, bracketed revision notes such
 * as "/Шинэчилсэн найруулга/" removed, punctuation folded, and trailing
 * "хууль"/"тухай"-family tokens stripped, so "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн
 * найруулга/", "Хөдөлмөрийн тухай хууль" and a citation's "Хөдөлмөрийн
 * тухай" all normalize to "хөдөлмөрийн". A satellite act keeps its longer
 * title and never compares equal to the law it names.
 */
export function normalizeLawTitle(value: string): string {
  let normalized = lowerTitle(value)
    .replace(/\s*\/[^/]*\/\s*$/u, "")
    .replace(/[,.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  for (;;) {
    const words = normalized.split(" ");
    const last = words[words.length - 1];
    if (words.length <= 1 || !last || !LAW_SUFFIX_WORD.test(last)) {
      break;
    }
    words.pop();
    normalized = words.join(" ");
  }
  return normalized;
}

// Anchored at the END of the title, so a title that merely mentions repeal
// in passing ("...хууль, тогтоол хүчингүй болсонтой холбогдуулан ... дэгийн
// тухай") is not a repealing act.
const REPEALING_SUFFIX = /^(.*?)\s*хүчингүй\s+болсонд\s+тооцох\s+тухай(?:\s*\/[^/]*\/)?$/u;
const IMPLEMENTING_SUFFIX =
  /^(.*?)\s*дагаж\s+мөрдө(?:х|хөд\s+шилжих)\s+журмын\s+тухай(?:\s+хууль)?(?:\s*\/[^/]*\/)?$/u;
const AMENDING_MARKER = /^(.*?)\s+(?:хуульд|хуулиудад)\s+(?:оруулсан\s+)?(?:нэмэлт|өөрчлөлт)/u;

/** Satellite-act wording anywhere in free text (a question or a citation hint). */
const SATELLITE_ACT_WORDING =
  /хүчингүй\s+болсонд\s+тооц|дагаж\s+мөрдө(?:х|хөд\s+шилжих)\s+журм|(?:хуульд|хуулиудад)\s+(?:оруулсан\s+)?(?:нэмэлт|өөрчлөлт)(?:\s*,\s*(?:нэмэлт|өөрчлөлт))?\s+оруулах/u;

/** Subject phrases that name no specific law. */
const SUBJECTLESS = /^(?:хууль|хуулиуд|зарлиг|тогтоол)?$/u;

function subjectFromPrefix(prefix: string): string | null {
  const cleaned = prefix
    // "/шинэчилсэн найруулга/-ийг" → " ийг": drop the note and the hyphen
    // that attaches a case suffix to it (other hyphens, as in place names,
    // are kept).
    .replace(/\/[^/]*\/\s*-?/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+(?:хуулийн|хуулиудын)\s+зарим\s+заалтыг$/u, "")
    .replace(/\s+(?:хууль|хуулийг|хуулиуд|хуулиудыг|ийг|ыг)$/u, "")
    .replace(/\s+(?:хууль|хуулийг|хуулиуд|хуулиудыг)$/u, "")
    .trim();
  return SUBJECTLESS.test(cleaned) ? null : cleaned;
}

function rootOf(subject: string | null, depth: number): string | null {
  if (!subject) return null;
  if (depth > 4) return normalizeLawTitle(subject);
  const nested = classifyActTitleInner(subject, depth + 1);
  if (nested.kind === "REPEALING" || nested.kind === "IMPLEMENTING" || nested.kind === "AMENDING") {
    return nested.rootSubject;
  }
  return normalizeLawTitle(subject);
}

function classifyActTitleInner(title: string, depth: number): ActClassification {
  const lowered = lowerTitle(title);

  const repealing = REPEALING_SUFFIX.exec(lowered);
  if (repealing) {
    return { kind: "REPEALING", rootSubject: rootOf(subjectFromPrefix(repealing[1] ?? ""), depth) };
  }
  const implementing = IMPLEMENTING_SUFFIX.exec(lowered);
  if (implementing) {
    return { kind: "IMPLEMENTING", rootSubject: rootOf(subjectFromPrefix(implementing[1] ?? ""), depth) };
  }
  const amending = AMENDING_MARKER.exec(lowered);
  if (amending) {
    return { kind: "AMENDING", rootSubject: rootOf(subjectFromPrefix(amending[1] ?? ""), depth) };
  }
  if (normalizeLawTitle(lowered) === "монгол улсын үндсэн") {
    return { kind: "CONSTITUTION", rootSubject: null };
  }
  return { kind: "LAW", rootSubject: null };
}

export function classifyActTitle(title: string): ActClassification {
  return classifyActTitleInner(title, 0);
}

export function isSatelliteActTitle(title: string): boolean {
  const { kind } = classifyActTitle(title);
  return kind === "REPEALING" || kind === "IMPLEMENTING" || kind === "AMENDING";
}

/**
 * True when `actTitle` is a repealing, implementing or amending act OF the
 * law titled `targetTitle` — e.g. "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД
 * ТООЦОХ ТУХАЙ" for the Labor Law. An act about a different law ("ХӨДӨЛМӨР
 * ЭРХЛЭЛТИЙГ ДЭМЖИХ ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ...") is not related.
 */
export function isRelatedActOf(actTitle: string, targetTitle: string): boolean {
  const classification = classifyActTitle(actTitle);
  if (classification.kind !== "REPEALING" && classification.kind !== "IMPLEMENTING" && classification.kind !== "AMENDING") {
    return false;
  }
  const target = normalizeLawTitle(targetTitle);
  return Boolean(target && classification.rootSubject && classification.rootSubject === target);
}

/** Whether a question or citation hint itself names a satellite act (the user asked for one). */
export function namesSatelliteAct(text: string): boolean {
  return SATELLITE_ACT_WORDING.test(lowerTitle(text));
}

export type CanonicalLawRef = {
  lawId: string;
  /** Official title(s) the law is published under; compared via normalizeLawTitle. */
  acceptedTitles: readonly string[];
};

export type LawIdentityVerdict =
  | { ok: true; via: "law_id" }
  | {
      ok: false;
      reason:
        | "related_act"
        | "satellite_act"
        | "identity_unproven"
        | "law_id_mismatch"
        | "title_conflict";
    };

/**
 * Whether a stored document is provably the canonical law `entry`:
 * 1. a satellite act is never the law itself — rejected, whatever its lawId;
 * 2. no lawId → `identity_unproven`. A matching title is NOT enough: titles
 *    repeat across versions (two "ЭРҮҮГИЙН ХУУЛЬ" rows; 1999 lawId 565 and
 *    the 2021 revision both normalize to "хөдөлмөрийн"), and in-force status
 *    is not persisted (no source_status column; an empty valid_to proves
 *    nothing);
 * 3. a different lawId → `law_id_mismatch`;
 * 4. the right lawId with a different title → `title_conflict` (mis-tagged
 *    row; never trust one signal against the other).
 */
export function documentIsCanonicalLaw(
  doc: { lawId?: string | null; title: string },
  entry: CanonicalLawRef,
): LawIdentityVerdict {
  const anyAcceptedTitle = entry.acceptedTitles[0] ?? "";
  if (isSatelliteActTitle(doc.title)) {
    return {
      ok: false,
      reason: isRelatedActOf(doc.title, anyAcceptedTitle) ? "related_act" : "satellite_act",
    };
  }
  const lawId = doc.lawId?.trim() ?? "";
  if (!lawId) {
    return { ok: false, reason: "identity_unproven" };
  }
  if (lawId !== entry.lawId) {
    return { ok: false, reason: "law_id_mismatch" };
  }
  const title = normalizeLawTitle(doc.title);
  if (!entry.acceptedTitles.some((accepted) => normalizeLawTitle(accepted) === title)) {
    return { ok: false, reason: "title_conflict" };
  }
  return { ok: true, via: "law_id" };
}

/**
 * Combines per-law ranked result lists for a question spanning several
 * laws: first the best item of each law, in plan order (so no law that has
 * a match is crowded out), then the remaining slots by score across all
 * laws (so a law with only weak matches cannot take most slots), ties
 * broken by plan order. Each inner list must already be sorted best-first.
 */
export function rankAcrossLawsRoundRobin<T>(
  groups: ReadonlyArray<ReadonlyArray<{ item: T; score: number }>>,
  max: number,
): T[] {
  const out: T[] = [];
  const rest: { item: T; score: number; group: number; index: number }[] = [];
  groups.forEach((group, groupIndex) => {
    group.forEach((entry, index) => {
      if (index === 0) {
        if (out.length < max) out.push(entry.item);
        else rest.push({ ...entry, group: groupIndex, index });
      } else {
        rest.push({ ...entry, group: groupIndex, index });
      }
    });
  });
  rest.sort((a, b) => b.score - a.score || a.group - b.group || a.index - b.index);
  for (const entry of rest) {
    if (out.length >= max) break;
    out.push(entry.item);
  }
  return out;
}
