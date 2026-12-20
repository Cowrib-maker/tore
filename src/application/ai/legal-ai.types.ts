import type {
  LegalAiCitationPersistInput,
  LegalAiSafeCitation,
} from "@/application/ai/legal-ai-citation";
import type { PromptTurnKind, UserTypeContext } from "@/engine/gateway";
import { type UserRole, LegalQuestionStatus } from "@/domain/enums";
import type { LegalAiCapability } from "@/application/ai/legal-ai-capability";
import type { LegalAiTaskType } from "@/application/ai/legal-ai-task";

export type { LegalAiSafeCitation } from "@/application/ai/legal-ai-citation";
export { LegalQuestionStatus };

export type LegalAiMessageRole = "USER" | "ASSISTANT" | "SYSTEM";

/** Mirrors the Prisma AIProvider enum (OPENAI, CLAUDE). */
export type LegalAiProvider = "OPENAI" | "CLAUDE";

export type LegalAiStoredMessage = {
  /** Persisted AIMessage id. Optional because in-flight history entries
   * (the current, not-yet-stored USER turn) have none. Never sent to a
   * model — toModelHistory maps role/content only. */
  id?: string;
  role: LegalAiMessageRole;
  content: string;
};

export type LegalAiConversation = {
  id: string;
  questionStatus: LegalQuestionStatus;
  billedQuestionCount: number;
  caseFileId?: string | null;
  /** Set when this conversation belongs to a Matter — used to also load that
   * Matter's persistent MatterDocument files into the AI document context
   * (see LegalAiService's document-context loading). */
  matterId?: string | null;
};

export type LegalAiAssistantMessage = {
  id: string;
  role: "ASSISTANT";
  content: string;
  citations?: LegalAiSafeCitation[];
};

export type LegalAiMode = "CITIZEN" | "PROFESSIONAL";

export type LegalAiCreateTurnInput = {
  userId?: string;
  guestSessionId?: string;
  actorRole?: UserRole;
  message: string;
  conversationId?: string;
  /** Set only after the HTTP layer verifies CaseFile.ownerLawyerId === userId. */
  caseFileId?: string;
  /** Set only after the HTTP layer verifies Matter.ownerId === userId.
   * Unlike caseFileId this is not restricted to LAWYER actors — Matter is a
   * generic, any-role container. For a brand-new conversation it becomes
   * the persisted link. For an existing conversation it is a REQUIRED
   * binding: the persisted matterId must equal it exactly (a general
   * conversation never matches), otherwise the turn fails with 404 before
   * any quota, provider call or write. It never re-links a conversation. */
  matterId?: string;
  /** TORE Matter Legal Research V1 — set only by researchMatterForActor
   * after requireOwnedMatter has verified the actor owns `matterId`. Never
   * accepted from client input directly. When true, skips the ordinary
   * clarification/intent-routing branches entirely and always produces a
   * grounded, cited research answer (see legal-ai.service.ts's
   * completeMatterResearch) — a Research question is already explicit, so
   * it is never treated as ambiguous chit-chat needing a follow-up. */
  researchMode?: boolean;
  userContext?: UserTypeContext;
  /**
   * @deprecated Ignored for authorization. Capability is derived from
   * {@link actorRole}. Kept so old clients sending `mode` do not fail JSON parse.
   */
  mode?: LegalAiMode;
  /** Forwarded to the completion port's `onDelta` for real token streaming.
   * Omitting it keeps createTurn's fully non-streaming behavior unchanged. */
  onDelta?: (delta: string) => void;
  /** Forwarded to the completion port so an aborted HTTP request (client
   * disconnect, Stop button) cancels the underlying provider call instead
   * of letting it run to completion unobserved. */
  signal?: AbortSignal;
};

export type LegalAiCreateTurnResult = {
  conversationId: string;
  message: LegalAiAssistantMessage;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
  turnKind: PromptTurnKind;
  capability: LegalAiCapability;
  taskType?: LegalAiTaskType;
  retrievalInvoked?: boolean;
};

export type LegalAiDocumentExtractStatus =
  | "OK"
  | "EMPTY"
  | "FAILED"
  | "NEEDS_OCR";

export type LegalAiConversationDocumentExtract = {
  fileName: string;
  extractedText: string;
  extractStatus: LegalAiDocumentExtractStatus;
};

/** Same shape as LegalAiConversationDocumentExtract — kept as a separate
 * type for readability at call sites that merge both sources, not because
 * the shapes differ. */
export type LegalAiMatterDocumentExtract = {
  fileName: string;
  extractedText: string;
  extractStatus: LegalAiDocumentExtractStatus;
};

export type LegalAiConversationDocumentMeta = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  extractStatus: LegalAiDocumentExtractStatus;
  pageCount: number | null;
};

/** An existing document found by its storage key, for idempotent uploads. */
export type LegalAiOwnedDocumentByKey = LegalAiConversationDocumentMeta & {
  conversationId: string;
  conversationCaseFileId: string | null;
  conversationMatterId: string | null;
};

export type LegalAiCaseConversationSummary = {
  id: string;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type LegalAiRecentConversationSummary = {
  id: string;
  title: string | null;
  caseFileId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type LegalAiStore = {
  countUserLegalAiQuestions(
    userId: string,
  ): Promise<number>;
  findOwnedConversation(
    id: string,
    userId: string,
  ): Promise<LegalAiConversation | null>;
  findAccessibleConversation(input: {
    id: string;
    userId?: string;
    guestSessionId?: string;
  }): Promise<LegalAiConversation | null>;
  createConversation(input: {
    userId?: string;
    guestSessionId?: string;
    title: string;
    caseFileId?: string;
    /** Set only after the caller has verified Matter.ownerId === userId
     * (see assertOwnedMatterForAi). Mirrors caseFileId's own contract. */
    matterId?: string;
  }): Promise<LegalAiConversation>;
  /** General-context conversations of a CaseFile (Matter-bound ones are
   * never listed here — they belong to their Matter's context only). */
  listOwnedCaseConversations(
    userId: string,
    caseFileId: string,
  ): Promise<LegalAiCaseConversationSummary[]>;
  /** Scoped by persisted context: `matterId: null` lists general
   * conversations only; a matterId lists only that Matter's. Required, so
   * every caller states which context it is listing. */
  listOwnedRecentConversations(
    userId: string,
    take: number,
    scope: { matterId: string | null },
  ): Promise<LegalAiRecentConversationSummary[]>;
  updateQuestionThread(input: {
    conversationId: string;
    questionStatus: LegalQuestionStatus;
    incrementBilledQuestion?: boolean;
  }): Promise<void>;
  countBilledQuestionsForUser(userId: string): Promise<number>;
  createUserMessage(input: {
    conversationId: string;
    content: string;
  }): Promise<void>;
  listMessages(
    conversationId: string,
    take: number,
  ): Promise<LegalAiStoredMessage[]>;
  createAssistantMessage(input: {
    conversationId: string;
    content: string;
    provider?: LegalAiProvider;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
  }): Promise<LegalAiAssistantMessage>;
  recordUsage(input: {
    userId: string;
    provider: LegalAiProvider;
    model: string;
    inputTokens: number;
    outputTokens: number;
  }): Promise<void>;
  createCitations(input: {
    messageId: string;
    citations: LegalAiCitationPersistInput[];
  }): Promise<LegalAiSafeCitation[]>;
  listOwnedDocumentExtracts(
    conversationId: string,
    userId: string,
  ): Promise<LegalAiConversationDocumentExtract[]>;
  /** Persistent MatterDocument extracts for a Matter already verified as
   * owned by this caller — see assertOwnedMatterForAi. Scoped by matterId
   * AND the Matter's own ownerId in the same query, mirroring
   * listOwnedDocumentExtracts's own (conversationId, userId) double scope. */
  listOwnedMatterDocumentExtracts(
    matterId: string,
    userId: string,
  ): Promise<LegalAiMatterDocumentExtract[]>;
  listOwnedDocumentMetas(
    conversationId: string,
    userId: string,
  ): Promise<LegalAiConversationDocumentMeta[]>;
  findDocumentByStorageKey(
    storageKey: string,
  ): Promise<{ userId: string } | null>;
  /**
   * Idempotent-upload lookup: the caller's own document stored under
   * exactly this key, with its conversation and that conversation's
   * Case/Matter context. Scoped by userId. Required only when an upload
   * carries an idempotency key.
   */
  findOwnedDocumentByStorageKey?(
    storageKey: string,
    userId: string,
  ): Promise<LegalAiOwnedDocumentByKey | null>;
  /**
   * Deletes this user's conversation only if it has no messages and no
   * documents: cleanup for a conversation an upload created and then
   * could not use. Never touches a conversation with content.
   */
  deleteEmptyOwnedConversation?(
    conversationId: string,
    userId: string,
  ): Promise<void>;
  createConversationDocument(input: {
    conversationId: string;
    userId: string;
    storageKey: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    extractedText: string;
    pageCount: number | null;
    extractStatus: LegalAiDocumentExtractStatus;
  }): Promise<LegalAiConversationDocumentMeta>;
};

export type LegalAiCompletionResult = {
  content: string;
  model: string;
  provider: LegalAiProvider;
  inputTokens: number;
  outputTokens: number;
};

export type LegalAiCompletionInput = {
  systemPrompt: string;
  messages: Array<{
    role: "user" | "assistant" | "system";
    content: string;
  }>;
  /**
   * When provided, the port streams incremental text chunks as they arrive
   * from the provider instead of only resolving once at the end. The
   * resolved LegalAiCompletionResult is unchanged either way — `content` is
   * always the full accumulated text, so every existing caller that omits
   * this keeps working exactly as before (fully non-streaming).
   */
  onDelta?: (delta: string) => void;
  /** Lets the caller cancel an in-flight request (client disconnect, stop
   * button). Providers must abort their underlying HTTP call, not just stop
   * reading it, so a cancelled request doesn't keep billing/consuming
   * provider-side resources after the caller has moved on. */
  signal?: AbortSignal;
};

export type LegalAiCompletionPort = {
  isConfigured(): boolean;
  complete(input: LegalAiCompletionInput): Promise<LegalAiCompletionResult>;
};
