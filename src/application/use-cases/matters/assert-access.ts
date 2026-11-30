import type { ActorContext } from "@/application/common/actor-context";
import type { Matter } from "@/domain/entities/matter";
import type { MatterRepository } from "@/domain/repositories/matter-repository";
import { ForbiddenError, NotFoundError } from "@/domain/errors/domain-error";

/**
 * What an actor wants to do with a Matter. TORE NEXT M1 introduces the
 * action vocabulary so later milestones (organization-scoped matters,
 * per-matter roles) can widen access per action in ONE place without
 * touching callers. Today every action resolves to the same rule: the
 * actor must own the Matter.
 */
export type MatterAction =
  | "view"
  | "edit"
  | "use_ai"
  | "save_work_product"
  | "review_work_product";

/**
 * The single authorization seam for Matter access. Behavior is exactly the
 * pre-M1 owner-only rule for every action: a missing Matter fails with
 * NotFoundError and an unowned Matter with ForbiddenError (callers that
 * render pages map both to notFound(), so a guessed id never reveals that
 * a Matter exists). Never widen this without an organization/tenant check
 * — see docs/architecture/adr-009-matter-work-products.md.
 */
export async function authorizeMatter(
  actor: ActorContext,
  matterId: string,
  // Deliberately unused for now: every action is owner-only in M1.
  _action: MatterAction,
  repository: MatterRepository,
): Promise<Matter> {
  const matter = await repository.findById(matterId);
  if (!matter) {
    throw new NotFoundError("Matter", matterId);
  }
  if (matter.ownerId !== actor.userId) {
    throw new ForbiddenError("Та энэ хэргийг харах эрхгүй.");
  }
  return matter;
}

/**
 * Server-side ownership boundary for Matter — mirrors
 * case-review/assert-access.ts's requireOwnedCaseFile, but Matter is a
 * generic, any-role container (no LAWYER-only restriction). Kept as the
 * existing entry point for every pre-M1 caller; it is now a thin "view"
 * call into authorizeMatter with identical behavior.
 */
export async function requireOwnedMatter(
  actor: ActorContext,
  matterId: string,
  repository: MatterRepository,
): Promise<Matter> {
  return authorizeMatter(actor, matterId, "view", repository);
}
