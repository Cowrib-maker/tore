import { prisma } from "@/infrastructure/database/prisma";
import type {
  LegalAiAssistantMessage,
  LegalAiCaseConversationSummary,
  LegalAiConversation,
  LegalAiConversationDocumentExtract,
  LegalAiConversationDocumentMeta,
  LegalAiMatterDocumentExtract,
  LegalAiOwnedDocumentByKey,
  LegalAiProvider,
  LegalAiRecentConversationSummary,
  LegalAiStore,
  LegalAiStoredMessage,
} from "@/application/ai/legal-ai.types";
import {
  toSafeLegalAiCitation,
  type LegalAiCitationPersistInput,
  type LegalAiSafeCitation,
} from "@/application/ai/legal-ai-citation";

function toConversation(row: {
  id: string;
  questionStatus: string;
  billedQuestionCount: number;
  caseFileId?: string | null;
  matterId?: string | null;
}): LegalAiConversation {
  return {
    id: row.id,
    questionStatus: row.questionStatus as LegalAiConversation["questionStatus"],
    billedQuestionCount: row.billedQuestionCount,
    caseFileId: row.caseFileId ?? null,
    matterId: row.matterId ?? null,
  };
}

export class PrismaLegalAiStore implements LegalAiStore {
  async countUserLegalAiQuestions(userId: string): Promise<number> {
    return prisma.aIMessage.count({
      where: {
        role: "USER",
        conversation: {
          userId,
        },
      },
    });
  }

    async findOwnedConversation(
    id: string,
    userId: string,
  ): Promise<LegalAiConversation | null> {
    const conversation = await prisma.aIConversation.findFirst({
      where: { id, userId },
      select: {
        id: true,
        questionStatus: true,
        billedQuestionCount: true,
        caseFileId: true,
        matterId: true,
      },
    });
    return conversation ? toConversation(conversation) : null;
  }

  async findAccessibleConversation(input: {
    id: string;
    userId?: string;
    guestSessionId?: string;
  }): Promise<LegalAiConversation | null> {
    const conversation = await prisma.aIConversation.findFirst({
      where: {
        id: input.id,
        OR: [
          input.userId ? { userId: input.userId } : undefined,
          input.guestSessionId
            ? { guestSessionId: input.guestSessionId }
            : undefined,
        ].filter(Boolean) as object[],
      },
      select: {
        id: true,
        questionStatus: true,
        billedQuestionCount: true,
        caseFileId: true,
        matterId: true,
      },
    });
    return conversation ? toConversation(conversation) : null;
  }

   async createConversation(input: {
    userId?: string;
    guestSessionId?: string;
    title: string;
    caseFileId?: string;
    matterId?: string;
  }): Promise<LegalAiConversation> {
    const created = await prisma.aIConversation.create({
      data: {
        userId: input.userId,
        guestSessionId: input.guestSessionId,
        title: input.title,
        caseFileId: input.caseFileId,
        matterId: input.matterId,
      },
      select: {
        id: true,
        questionStatus: true,
        billedQuestionCount: true,
      },
    });
    // matterId is already known from the input (just written above) — no
    // need to round-trip it through another select.
    return { ...toConversation(created), matterId: input.matterId ?? null };
  }

  async listOwnedCaseConversations(
    userId: string,
    caseFileId: string,
  ): Promise<LegalAiCaseConversationSummary[]> {
    return prisma.aIConversation.findMany({
      // General context only: a Matter-bound conversation never appears in
      // a case list (it is reachable only through its Matter).
      where: { userId, caseFileId, matterId: null },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async listOwnedRecentConversations(
    userId: string,
    take: number,
    scope: { matterId: string | null },
  ): Promise<LegalAiRecentConversationSummary[]> {
    return prisma.aIConversation.findMany({
      // Context filter in the query itself: null = general conversations
      // only, otherwise exactly one Matter's.
      where: { userId, matterId: scope.matterId },
      orderBy: { updatedAt: "desc" },
      take,
      select: {
        id: true,
        title: true,
        caseFileId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async updateQuestionThread(input: {
    conversationId: string;
    questionStatus: "NEW" | "CLARIFYING" | "ANSWERED";
    incrementBilledQuestion?: boolean;
  }): Promise<void> {
    await prisma.aIConversation.update({
      where: { id: input.conversationId },
      data: {
        questionStatus: input.questionStatus,
        ...(input.incrementBilledQuestion
          ? { billedQuestionCount: { increment: 1 } }
          : {}),
      },
    });
  }

  async countBilledQuestionsForUser(userId: string): Promise<number> {
    const aggregate = await prisma.aIConversation.aggregate({
      where: { userId },
      _sum: { billedQuestionCount: true },
    });
    return aggregate._sum.billedQuestionCount ?? 0;
  }

  async createUserMessage(input: {
    conversationId: string;
    content: string;
  }): Promise<void> {
    await prisma.aIMessage.create({
      data: {
        conversationId: input.conversationId,
        role: "USER",
        content: input.content,
      },
    });
  }

  async listMessages(
    conversationId: string,
    take: number,
  ): Promise<LegalAiStoredMessage[]> {
    const rows = await prisma.aIMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, role: true, content: true },
    });
    return rows;
  }

  async createAssistantMessage(input: {
    conversationId: string;
    content: string;
    provider?: LegalAiProvider;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
  }): Promise<LegalAiAssistantMessage> {
    const row = await prisma.aIMessage.create({
      data: {
        conversationId: input.conversationId,
        role: "ASSISTANT",
        content: input.content,
        provider: input.provider,
        model: input.model,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
      },
      select: { id: true, content: true },
    });
    return {
      id: row.id,
      role: "ASSISTANT",
      content: row.content,
    };
  }

  async recordUsage(input: {
    userId: string;
    provider: LegalAiProvider;
    model: string;
    inputTokens: number;
    outputTokens: number;
  }): Promise<void> {
    await prisma.aIUsage.create({
      data: {
        userId: input.userId,
        provider: input.provider,
        model: input.model,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
      },
    });
  }

  async createCitations(input: {
    messageId: string;
    citations: LegalAiCitationPersistInput[];
  }): Promise<LegalAiSafeCitation[]> {
    if (input.citations.length === 0) {
      return [];
    }
    // Single batched INSERT ... RETURNING instead of one round trip per
    // citation. Postgres returns rows for a single multi-row INSERT in the
    // same order as the VALUES list, so zipping by index against the
    // original (small, already-capped — see MAX_QUESTION_HITS) input array
    // is safe.
    const rows = await prisma.aICitation.createManyAndReturn({
      data: input.citations.map((citation) => ({
        messageId: input.messageId,
        title: citation.title,
        sourceType: citation.sourceType,
        sourceUrl: citation.sourceUrl ?? null,
        reference: citation.reference ?? null,
        excerpt: citation.excerpt ?? null,
      })),
      select: { id: true },
    });
    return rows.map((row, index) =>
      toSafeLegalAiCitation(row.id, input.citations[index]!),
    );
  }

  async listOwnedMatterDocumentExtracts(
    matterId: string,
    userId: string,
  ): Promise<LegalAiMatterDocumentExtract[]> {
    return prisma.matterDocument.findMany({
      where: { matterId, matter: { ownerId: userId } },
      orderBy: { createdAt: "asc" },
      select: { fileName: true, extractedText: true, extractStatus: true },
    });
  }

  async listOwnedDocumentExtracts(
    conversationId: string,
    userId: string,
  ): Promise<LegalAiConversationDocumentExtract[]> {
    return prisma.aIConversationDocument.findMany({
      where: { conversationId, userId },
      orderBy: { createdAt: "asc" },
      select: { fileName: true, extractedText: true, extractStatus: true },
    });
  }

  async listOwnedDocumentMetas(
    conversationId: string,
    userId: string,
  ): Promise<LegalAiConversationDocumentMeta[]> {
    return prisma.aIConversationDocument.findMany({
      where: { conversationId, userId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        extractStatus: true,
        pageCount: true,
      },
    });
  }

  async findDocumentByStorageKey(
    storageKey: string,
  ): Promise<{ userId: string } | null> {
    return prisma.aIConversationDocument.findFirst({
      where: { storageKey },
      select: { userId: true },
    });
  }

  async findOwnedDocumentByStorageKey(
    storageKey: string,
    userId: string,
  ): Promise<LegalAiOwnedDocumentByKey | null> {
    const row = await prisma.aIConversationDocument.findFirst({
      where: { storageKey, userId },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        extractStatus: true,
        pageCount: true,
        conversationId: true,
        conversation: { select: { caseFileId: true, matterId: true } },
      },
    });
    if (!row) return null;
    const { conversation, ...meta } = row;
    return {
      ...meta,
      conversationCaseFileId: conversation.caseFileId ?? null,
      conversationMatterId: conversation.matterId ?? null,
    };
  }

  async deleteEmptyOwnedConversation(
    conversationId: string,
    userId: string,
  ): Promise<void> {
    // One conditional statement: the emptiness check and the delete are
    // atomic, so a message or document written concurrently keeps the
    // conversation alive.
    await prisma.aIConversation.deleteMany({
      where: {
        id: conversationId,
        userId,
        messages: { none: {} },
        documents: { none: {} },
      },
    });
  }

  async createConversationDocument(input: {
    conversationId: string;
    userId: string;
    storageKey: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    extractedText: string;
    pageCount: number | null;
    extractStatus: LegalAiConversationDocumentMeta["extractStatus"];
  }): Promise<LegalAiConversationDocumentMeta> {
    const row = await prisma.aIConversationDocument.create({
      data: {
        conversationId: input.conversationId,
        userId: input.userId,
        storageKey: input.storageKey,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        extractedText: input.extractedText,
        pageCount: input.pageCount,
        extractStatus: input.extractStatus,
      },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        sizeBytes: true,
        extractStatus: true,
        pageCount: true,
      },
    });
    return row;
  }
}
