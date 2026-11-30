import type { MatterWorkProductStatus } from "@/domain/entities/matter-work-product";

/**
 * The only allowed Work Product status transitions (TORE NEXT M1).
 *
 *   DRAFT    → REVIEWED  (mark reviewed)
 *   REVIEWED → DRAFT     (reopen for review)
 *   DRAFT    → ARCHIVED
 *   REVIEWED → ARCHIVED
 *   ARCHIVED → DRAFT     (restore; review must happen again)
 *
 * ARCHIVED → REVIEWED is deliberately not allowed: a restored finding has
 * to be reviewed again. Same-status "transitions" are rejected too, so a
 * PATCH can never silently re-stamp reviewedAt.
 */
const ALLOWED_TRANSITIONS: Record<MatterWorkProductStatus, readonly MatterWorkProductStatus[]> = {
  DRAFT: ["REVIEWED", "ARCHIVED"],
  REVIEWED: ["DRAFT", "ARCHIVED"],
  ARCHIVED: ["DRAFT"],
};

export const MATTER_WORK_PRODUCT_STATUSES: readonly MatterWorkProductStatus[] = [
  "DRAFT",
  "REVIEWED",
  "ARCHIVED",
];

export function canTransitionMatterWorkProduct(
  from: MatterWorkProductStatus,
  to: MatterWorkProductStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function allowedMatterWorkProductTransitions(
  from: MatterWorkProductStatus,
): readonly MatterWorkProductStatus[] {
  return ALLOWED_TRANSITIONS[from];
}

/** Archived work products are read-only (no rename) until restored. */
export function canRenameMatterWorkProduct(status: MatterWorkProductStatus): boolean {
  return status !== "ARCHIVED";
}
