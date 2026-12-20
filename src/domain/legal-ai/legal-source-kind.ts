/**
 * Legal AI source policy: legislation is the primary legal source; court
 * decisions are a separately labelled "judicial practice" source and must
 * never be presented as legislation.
 *
 * Every retrieved authority / persisted citation carries a free-form
 * `sourceType`. The court-decision tier tags its results with
 * {@link COURT_DECISION_SOURCE_TYPE}; everything else that reaches a
 * verified-authority list is statute/legislation material.
 *
 * Shared by the prompt builder (src/engine) and the citation UI, so both
 * draw the line in exactly the same place.
 */

export const COURT_DECISION_SOURCE_TYPE = "court-decision";

export type LegalSourceKind = "LEGISLATION" | "JUDICIAL_PRACTICE";

export function legalSourceKind(sourceType: string | null | undefined): LegalSourceKind {
  return sourceType?.trim().toLowerCase() === COURT_DECISION_SOURCE_TYPE
    ? "JUDICIAL_PRACTICE"
    : "LEGISLATION";
}

export function isJudicialPracticeSource(sourceType: string | null | undefined): boolean {
  return legalSourceKind(sourceType) === "JUDICIAL_PRACTICE";
}

/** User-facing section label for court decisions. */
export const JUDICIAL_PRACTICE_LABEL = "Шүүхийн практик";
/** User-facing section label for statutes and other legislation. */
export const LEGISLATION_LABEL = "Хууль тогтоомж";
