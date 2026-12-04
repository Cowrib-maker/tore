import { notFound } from "next/navigation";

import { getLegalAiService } from "@/application/ai/create-legal-ai-service";
import type { ActorContext } from "@/application/common/actor-context";
import { requirePageSession } from "@/application/common/session";
import { requireOwnedMatter } from "@/application/use-cases/matters/assert-access";
import { matterRepository } from "@/infrastructure/repositories";
import { LegalAiChat } from "@/components/legal-ai/legal-ai-chat";
import { UserRole } from "@/domain/enums";
import { DomainError } from "@/domain/errors/domain-error";
import { getDashboardPath } from "@/domain/services/rbac";
import { getDictionary } from "@/i18n/get-dictionary";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Matter-context Legal AI — reuses LegalAiChat/useLegalAiChatSession's
 * existing streaming, citations, entitlement and document-upload behavior
 * unchanged; the only new behavior is the `matterContext` prop (a visible
 * "Хэрэг: ..." banner) and the matterId sent with EVERY turn and upload
 * (the server verifies Matter access and, for an existing conversation,
 * its exact Matter binding — see matter-conversation-binding.ts). Rendering
 * this page creates nothing and consumes no entitlement — the underlying
 * AIConversation row is created lazily on first send, exactly like every
 * other Legal AI conversation.
 *
 * Deliberately does not use LawyerWorkspaceFrame/LawyerAiWorkbench even for
 * a LAWYER actor (unlike /legal-ai's own role branching) — one Matter-AI
 * code path for every role keeps this V1 slice small. A lawyer's Matter-AI
 * session therefore looks like the citizen LegalAiChat, not their usual
 * workbench; documented here as a known V1 limitation, not an oversight.
 */
export default async function MatterAiPage({
  params,
  searchParams,
}: {
  params: Promise<{ matterId: string }>;
  searchParams: SearchParams;
}) {
  const [{ matterId }, search, dict] = await Promise.all([
    params,
    searchParams,
    getDictionary(),
  ]);
  const session = await requirePageSession();
  const actor: ActorContext = {
    userId: session.user.id,
    role: session.user.role as UserRole,
  };

  let matter;
  try {
    matter = await requireOwnedMatter(actor, matterId, matterRepository);
  } catch (error) {
    if (error instanceof DomainError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) {
      notFound();
    }
    throw error;
  }

  const conversationId =
    typeof search.conversationId === "string" ? search.conversationId : undefined;

  let initialMessages: { id?: string; role: "USER" | "ASSISTANT"; content: string }[] = [];
  let initialAttachedDocuments: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    extractStatus: "OK" | "EMPTY" | "FAILED" | "NEEDS_OCR";
    pageCount: number | null;
  }[] = [];
  let ownedConversationId: string | undefined;
  if (conversationId) {
    try {
      // Owned by this user AND bound to exactly this Matter, checked once
      // before any message or document metadata is loaded. A general
      // conversation, another Matter's conversation, or someone else's all
      // fall back to the empty state below without revealing which.
      const view = await getLegalAiService().getMatterConversationView(
        session.user.id,
        matter.id,
        conversationId,
      );
      initialMessages = view.messages
        .filter((item) => item.role === "USER" || item.role === "ASSISTANT")
        .map((item) => ({
          // The id only enables "Хэрэгт хадгалах" on reopened answers; the
          // save API re-verifies the message belongs to this Matter.
          id: item.id,
          role: item.role as "USER" | "ASSISTANT",
          content: item.content,
        }));
      initialAttachedDocuments = view.documents;
      ownedConversationId = conversationId;
    } catch {
      // Missing, not owned, or not bound to this Matter — empty state.
    }
  }

  const dashboardHref = getDashboardPath(actor.role);

  return (
    <LegalAiChat
      initialConversationId={ownedConversationId}
      initialMessages={initialMessages}
      initialAttachedDocuments={initialAttachedDocuments}
      documentUploadEnabled={
        actor.role === UserRole.CLIENT || actor.role === UserRole.ADMIN
      }
      dashboardHref={dashboardHref}
      displayName={session.user.name?.trim() || session.user.email}
      signInLabel={dict.common.signIn}
      getStartedLabel={dict.common.getStarted}
      dashboardLabel={dict.dashboard.navDashboard}
      matterContext={{ id: matter.id, title: matter.title }}
    />
  );
}
