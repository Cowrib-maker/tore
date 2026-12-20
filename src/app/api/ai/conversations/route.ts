import { NextResponse } from "next/server";

import { getLegalAiService } from "@/application/ai/create-legal-ai-service";
import { requireActor } from "@/application/common/require-actor";
import { assertOwnedMatterForAi } from "@/application/use-cases/matters/matter-conversation";
import { DomainError } from "@/domain/errors/domain-error";

const RECENT_CONVERSATIONS_LIMIT = 20;

/**
 * Recent-conversation list for reopening a prior Legal AI thread. Any
 * authenticated, active user (citizen or lawyer) — scoped to their own
 * conversations only via listRecentConversations -> store.userId filter.
 * The lawyer workbench already gets an equivalent list server-rendered via
 * loadLawyerAiWorkbench; this route exists so the citizen chat UI (which
 * has no such server-rendered history today) can fetch the same data
 * client-side without a full page navigation.
 *
 * Context-scoped on the server (the query filters by persisted matterId):
 * - no `matterId` param: general Legal AI conversations only -- a
 *   Matter-bound conversation is never listed as a general chat;
 * - `?matterId=A`: only Matter A's conversations, after verifying the
 *   actor's access to A (an unowned or unknown Matter is the same 404, so
 *   no Matter or conversation metadata can be discovered through it).
 */
export async function GET(request: Request) {
  try {
    const actor = await requireActor();
    const requested = new URL(request.url).searchParams.get("matterId");
    const matterId = requested?.trim() ? requested.trim() : null;
    if (matterId) {
      await assertOwnedMatterForAi(actor, matterId);
    }
    const conversations = await getLegalAiService().listRecentConversations(
      actor.userId,
      RECENT_CONVERSATIONS_LIMIT,
      matterId,
    );
    return NextResponse.json({
      conversations: conversations.map((item) => ({
        id: item.id,
        title: item.title,
        updatedAt: item.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof DomainError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }
    console.error("Failed to list recent Legal AI conversations:", error);
    return NextResponse.json(
      { error: "Яриануудыг ачаалахад алдаа гарлаа." },
      { status: 500 },
    );
  }
}
