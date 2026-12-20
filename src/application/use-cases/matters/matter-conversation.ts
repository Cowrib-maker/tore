import type { ActorContext } from "@/application/common/actor-context";
import { ForbiddenError, NotFoundError } from "@/domain/errors/domain-error";
import type { MatterRepository } from "@/domain/repositories/matter-repository";
import { matterRepository } from "@/infrastructure/repositories";

import { requireOwnedMatter } from "./assert-access";

/**
 * Server-side gate for attaching an AI conversation to a Matter — called
 * from /api/ai/chat before any matterId from the client is trusted. Unlike
 * assertOwnedCaseFileForAi this has no LAWYER-only restriction: Matter is a
 * generic, any-role container. The actual conversation-creation write
 * (with matterId persisted) happens lazily inside legal-ai.service.ts's
 * resolveConversation, exactly like every other new conversation — opening
 * a Matter's AI page creates nothing and consumes no entitlement until the
 * user's first message actually reaches that path.
 *
 * Used by /api/ai/chat and /api/ai/documents, which map DomainError codes
 * straight to HTTP. An unowned Matter is therefore reported exactly like a
 * missing one (NotFoundError -> 404, same message), so a client-supplied
 * matterId never reveals that someone else's Matter exists. The Matter
 * pages and work-product API already collapse both cases to 404.
 */
export async function assertOwnedMatterForAi(
  actor: ActorContext,
  matterId: string,
  repository: MatterRepository = matterRepository,
): Promise<void> {
  try {
    await requireOwnedMatter(actor, matterId, repository);
  } catch (error) {
    if (error instanceof ForbiddenError) {
      throw new NotFoundError("Matter", matterId);
    }
    throw error;
  }
}
