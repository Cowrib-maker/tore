import { LegalAiError } from "@/application/ai/legal-ai.errors";

/**
 * Conversation context invariant. A conversation's PERSISTED matterId (set
 * once at creation, never updated) decides the only context it may be used
 * in -- never the request:
 *
 *   conversation.matterId == null -> general Legal AI context only
 *   conversation.matterId === "A" -> Matter A context only
 *
 * `context` is the request's context: null (or undefined) for general
 * Legal AI, a matterId for a Matter. A Matter conversation is therefore
 * never downgraded to a general one because the request omitted matterId,
 * and a general conversation is never accepted inside a Matter.
 *
 * Every failure -- missing, not owned (ownership is applied by the caller's
 * lookup), wrong Matter, wrong context -- is the same 404 as a missing
 * conversation, so nothing about the conversation or its Matter leaks.
 */
export function assertConversationContext(
  conversation: { matterId?: string | null } | null | undefined,
  context: string | null | undefined,
): void {
  if (!conversation) {
    throw notFound();
  }
  const bound = conversation.matterId ?? null;
  if (context === null || context === undefined) {
    if (bound !== null) throw notFound();
    return;
  }
  if (!context || typeof bound !== "string" || bound !== context) {
    throw notFound();
  }
}

/** Matter-context form of {@link assertConversationContext}. */
export function assertConversationInMatter(
  conversation: { matterId?: string | null } | null | undefined,
  matterId: string,
): void {
  if (!matterId) throw notFound();
  assertConversationContext(conversation, matterId);
}

/**
 * Single-context invariant for a NEW conversation (or any request that
 * names a context): general (neither id), Case (caseFileId only) or Matter
 * (matterId only). Naming both is rejected with a 400 -- never resolved by
 * silently dropping one of them. Pure; call it before any lookup, quota
 * reservation, provider call, storage write or record.
 */
export function assertSingleConversationContext(input: {
  caseFileId?: string | null;
  matterId?: string | null;
}): void {
  if (hasId(input.caseFileId) && hasId(input.matterId)) {
    throw new LegalAiError(
      "Нэг яриа зөвхөн нэг ажлын хүрээнд (хэрэг эсвэл Matter) хамаарна.",
      400,
      "CONVERSATION_CONTEXT_CONFLICT",
    );
  }
}

/**
 * Existing conversations persisted with BOTH caseFileId and matterId (an
 * earlier API allowed it) cannot take a new AI turn or a new document:
 * either would mix Case and Matter context. Fails closed with a 409; the
 * row is left untouched (no automatic repair) and stays readable by its
 * owner. Call it AFTER the ownership and context checks, so a foreign or
 * wrong-context conversation still gets the uniform 404 first.
 */
export function assertConversationUsable(
  conversation: { caseFileId?: string | null; matterId?: string | null },
): void {
  if (hasId(conversation.caseFileId) && hasId(conversation.matterId)) {
    throw new LegalAiError(
      "Энэ яриа хэрэг болон Matter-ийн аль алинд холбогдсон тул үргэлжлүүлэх боломжгүй. Шинэ яриа эхлүүлнэ үү.",
      409,
      "CONVERSATION_CONTEXT_CONFLICT",
    );
  }
}

function hasId(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function notFound(): LegalAiError {
  return new LegalAiError("Яриа олдсонгүй.", 404);
}
