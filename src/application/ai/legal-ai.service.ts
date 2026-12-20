import { MAX_DOCUMENT_EXTRACT_CHARS } from "@/application/ai/legal-ai-document.constants";
import { wrapUntrustedDocumentAttachments } from "@/application/ai/untrusted-document-text";
import {
  nullIfBlank,
  type LegalAiSafeCitation,
} from "@/application/ai/legal-ai-citation";
import { LegalAiError } from "@/application/ai/legal-ai.errors";
import {
  assertConversationContext,
  assertConversationUsable,
  assertSingleConversationContext,
} from "@/application/ai/matter-conversation-binding";
import type { LegalCorpusRetriever } from "@/application/ai/legal-corpus";
import {
  LegalAiCapability,
  resolveLegalAiCapability,
} from "@/application/ai/legal-ai-capability";
import type { LegalAiCaseContextLoader } from "@/application/ai/legal-ai-case-context";
import { formatLegalAiCaseContextBlock } from "@/application/ai/legal-ai-case-context";
import {
  classifyLegalAiTask,
  stagesForTask,
} from "@/application/ai/legal-ai-task";
import { detectForeignLegalScope } from "@/engine/relevance";
import type { AsyncGraphRepository, ConflictFinding } from "@/engine/graph";
import { formatAuthorityConflictBlock } from "@/application/ai/legal-ai-authority-conflict-block";
import { formatTemporalValidityBlock } from "@/application/ai/legal-ai-temporal-validity-block";
import { guardUngroundedCitations } from "@/application/ai/ungrounded-citation-guard";
import {
  missingSourceUserMessage,
  resolveLegalAuthorities,
  type ResolvedLegalAuthority,
} from "@/application/ai/resolve-legal-authorities";
import type {
  LegalAiCompletionPort,
  LegalAiConversation,
  LegalAiCreateTurnInput,
  LegalAiCreateTurnResult,
  LegalAiConversationDocumentMeta,
  LegalAiRecentConversationSummary,
  LegalAiStore,
  LegalAiStoredMessage,
} from "@/application/ai/legal-ai.types";
import {
  DomainLabel,
  PromptTurnKind,
  type IDomainFilter,
  type IPromptBuilder,
  type IUserTypeService,
} from "@/engine/gateway";
import { detectExactCitation } from "@/engine/citation";
import type { IntentClassification, IntentService } from "@/engine/intent";
import { IntentType } from "@/engine/intent";
import type { ReasoningPlan, ReasoningService } from "@/engine/reasoning";
import {
  LegalRelevance,
  analyzeLegalFactContext,
  hasFirstPersonProblemNarrative,
  type LegalIssueFamily,
  type LegalRelevanceService,
} from "@/engine/relevance";
import { LegalQuestionStatus, UserRole } from "@/domain/enums";
import {
  decideLegalQuestionThreadAction,
  threadReservesEntitlement,
} from "@/domain/legal-ai/legal-question-thread";
import {
  allowAllLegalQuestionAccess,
  type LegalQuestionAccessPort,
  type LegalQuestionReservation,
  type LegalQuestionSubject,
} from "@/application/legal-ai/legal-question-access";

const HISTORY_LIMIT = 30;
const INTENT_CONFIDENCE_FLOOR = 0.5;
const VERIFIED_SOURCE_TYPE = "legal-data-engine";

export type LegalAiServiceDependencies = {
  domainFilter: IDomainFilter;
  userTypeService: IUserTypeService;
  promptBuilder: IPromptBuilder;
  intent: IntentService;
  reasoning: ReasoningService;
  legalRelevance: LegalRelevanceService;
  store: LegalAiStore;
  completion: LegalAiCompletionPort;
  corpusRetriever: LegalCorpusRetriever;
  legalQuestionAccess?: LegalQuestionAccessPort;
  caseContextLoader?: LegalAiCaseContextLoader;
  /**
   * Optional: enables deterministic, evidence-based conflict detection
   * among this turn's verified authorities (src/engine/graph). Omitting
   * it is always safe — resolveLegalAuthorities degrades to an empty
   * conflicts list, identical to today's behavior.
   */
  graphRepository?: AsyncGraphRepository;
};

/**
 * Application adapter for TORE Legal AI chat.
 *
 * Orchestrates gateway classification, exact-citation corpus lookup,
 * official citation verification, prompt construction, OpenAI
 * completion, and persistence.
 */
export class LegalAiService {
  private readonly legalQuestionAccess: LegalQuestionAccessPort;

  constructor(private readonly dependencies: LegalAiServiceDependencies) {
    this.legalQuestionAccess =
      dependencies.legalQuestionAccess ?? allowAllLegalQuestionAccess();
  }

  async createTurn(
    input: LegalAiCreateTurnInput,
  ): Promise<LegalAiCreateTurnResult> {
    const message = input.message.trim();
    if (!message) {
      throw new LegalAiError("Асуултаа оруулна уу.", 400);
    }
    // Single-context invariant, enforced here independently of the HTTP
    // route: a turn naming both a Case and a Matter is rejected before any
    // lookup, classification, quota reservation, provider call or write.
    assertSingleConversationContext(input);

    const capability = resolveLegalAiCapability({
      actorRole: input.actorRole,
    });
    const subject = this.requireSubject(input);

    let priorMessages: LegalAiStoredMessage[] = [];
    let conversationState: {
      id?: string;
      questionStatus: LegalQuestionStatus;
      caseFileId?: string | null;
    } = { questionStatus: LegalQuestionStatus.NEW };

    if (input.conversationId) {
      const existing = await this.dependencies.store.findAccessibleConversation({
        id: input.conversationId,
        userId: input.userId,
        guestSessionId: input.guestSessionId,
      });
      if (!existing) {
        throw new LegalAiError("Яриа олдсонгүй.", 404);
      }
      // Context invariant: the conversation's persisted matterId must match
      // the request's context exactly -- a Matter conversation needs that
      // same matterId (omitting it never downgrades it to general chat) and
      // a general conversation never runs inside a Matter. Checked before
      // relevance classification, quota reservation, the provider call and
      // any message write; a mismatch fails like a missing conversation.
      assertConversationContext(existing, input.matterId ?? null);
      // A legacy row bound to BOTH a Case and a Matter never takes a new
      // turn (it would mix both contexts in one prompt): 409, same point in
      // the flow -- before classification, quota or the provider call.
      assertConversationUsable(existing);
      conversationState = {
        id: existing.id,
        questionStatus: existing.questionStatus ?? LegalQuestionStatus.NEW,
        caseFileId: existing.caseFileId,
      };
      priorMessages = await this.dependencies.store.listMessages(
        existing.id,
        HISTORY_LIMIT,
      );
    }

    const relevance = await this.dependencies.legalRelevance.classify({
      message,
      conversationContext: priorMessages.map((item) => ({
        role: item.role,
        content: item.content,
      })),
      questionStatus: conversationState.questionStatus,
      audience:
        capability === LegalAiCapability.LAWYER ? "LAWYER" : "CITIZEN",
    });

    const thread = decideLegalQuestionThreadAction({
      status: conversationState.questionStatus,
      relevance: relevance.relevance,
    });

    // Topic-blind: a general (non-legal) question reserves the same
    // one-question entitlement a legal question does — see
    // threadReservesEntitlement's doc for why this isn't `=== "START_NEW"`.
    const startingNewQuestion = threadReservesEntitlement(thread);
    // Authorization IS the atomic quota reservation now (see
    // legal-question-access.ts's P0-3 fix) — guest/paid/unpaid-citizen
    // quota is incremented inside this call, not after a successful
    // reply, and the returned reservation carries the exact row that was
    // incremented (never re-derived from `subject` later — see
    // LegalQuestionReservation's doc for why that distinction matters).
    // If anything downstream throws (AI failure, persistence failure,
    // etc.), the catch below releases that exact reservation so a failed
    // turn still never permanently consumes quota, matching the
    // pre-existing "only successful replies are billed" behavior.
    //
    // Known limitation: this release is in-process. A process crash or
    // platform-level timeout between a successful reservation and this
    // catch block running would leave the reservation permanently
    // consumed with no compensating release — there is no durable
    // saga/outbox here (deliberately out of scope for this milestone).
    let reservation: LegalQuestionReservation = { kind: "none" };
    if (startingNewQuestion) {
      reservation =
        await this.legalQuestionAccess.assertCanStartNewLegalQuestion(subject);
    }

    try {
      return await this.continueAuthorizedTurn({
        input,
        message,
        capability,
        subject,
        priorMessages,
        conversationState,
        relevance,
        thread,
        reservation,
      });
    } catch (error) {
      if (startingNewQuestion) {
        await this.legalQuestionAccess
          .releaseNewLegalQuestion(reservation)
          .catch((releaseError: unknown) => {
            console.error(
              "Failed to release legal-question reservation after a failed turn.",
              releaseError,
            );
          });
      }
      throw error;
    }
  }

  private async continueAuthorizedTurn(ctx: {
    input: LegalAiCreateTurnInput;
    message: string;
    capability: LegalAiCapability;
    subject: LegalQuestionSubject;
    priorMessages: LegalAiStoredMessage[];
    conversationState: {
      id?: string;
      questionStatus: LegalQuestionStatus;
      caseFileId?: string | null;
    };
    relevance: Awaited<ReturnType<LegalRelevanceService["classify"]>>;
    thread: ReturnType<typeof decideLegalQuestionThreadAction>;
    reservation: LegalQuestionReservation;
  }): Promise<LegalAiCreateTurnResult> {
    const {
      input,
      message,
      capability,
      subject,
      priorMessages,
      conversationState,
      relevance,
      thread,
      reservation,
    } = ctx;

    // LegalRelevance is a ROUTING signal now, not a hard access gate — every
    // relevance outcome (LEGAL, POSSIBLY_LEGAL, NON_LEGAL) ends up calling
    // the model, so configuration is required unconditionally. The
    // free-question/paid-entitlement decision already happened up front in
    // createTurn() (assertCanStartNewLegalQuestion), before relevance was
    // even classified — that gate is topic-blind by design and unchanged.
    if (!this.dependencies.completion.isConfigured()) {
      console.error("OPENAI_API_KEY is not configured.");
      throw new LegalAiError(
        "AI үйлчилгээний тохиргоо хийгдээгүй байна.",
        503,
        "AI_NOT_CONFIGURED",
      );
    }

    const conversation = await this.resolveConversation(
      input,
      message,
      capability,
    );

    await this.dependencies.store.createUserMessage({
      conversationId: conversation.id,
      content: message,
    });

    const afterReply = async <T extends LegalAiCreateTurnResult>(
      result: T,
      overrides?: {
        questionStatus?: LegalQuestionStatus;
        /**
         * False for a safe, system-generated no-answer (e.g. an exact legal
         * citation that could not be verified against any tier — see the
         * `authorities.kind === "refused"` call site below): the turn
         * completed without throwing, so this is the only place that can
         * still give the reservation back. A no-answer must never
         * permanently consume the one-question entitlement, and must never
         * bump the legal-question audit counter either — as far as billing
         * and thread progression are concerned, it is as if the question
         * was never asked (the message pair is still persisted, honestly,
         * for chat history). Defaults to true — every other call site is
         * a genuine, substantive answer and keeps today's behavior exactly.
         */
        consumesEntitlement?: boolean;
      },
    ): Promise<T> => {
      const consumesEntitlement = overrides?.consumesEntitlement ?? true;
      await this.dependencies.store.updateQuestionThread({
        conversationId: conversation.id,
        questionStatus: overrides?.questionStatus ?? thread.nextStatus,
        // Legal-question-specific audit counter — a general question still
        // consumes the entitlement (see threadReservesEntitlement above)
        // but never bumps this field, unchanged from before this task. A
        // refunded no-answer never bumps it either.
        incrementBilledQuestion: consumesEntitlement && thread.type === "START_NEW",
      });
      if (!threadReservesEntitlement(thread)) {
        return result;
      }
      if (consumesEntitlement) {
        await this.legalQuestionAccess.consumeNewLegalQuestion(subject);
      } else {
        await this.legalQuestionAccess
          .releaseNewLegalQuestion(reservation)
          .catch((releaseError: unknown) => {
            console.error(
              "Failed to release legal-question reservation after a safe no-answer turn.",
              releaseError,
            );
          });
      }
      return result;
    };

    // Matter Legal Research V1 — an explicit research question (never set by
    // ordinary chat input, only by researchMatterForActor) always goes
    // straight to grounded authority resolution. It never enters the
    // clarification/intent-routing branches below: the user already framed
    // a specific research question through a dedicated entry point, so
    // treating it as ambiguous chit-chat needing a follow-up would be wrong.
    if (input.researchMode) {
      const { result, override } = await this.completeMatterResearch({
        conversation,
        message,
        capability,
        input,
        priorMessages,
        conversationState,
      });
      return afterReply(result, override);
    }

    if (relevance.relevance === LegalRelevance.NON_LEGAL) {
      // Every subject who reached this point already passed the topic-blind
      // entitlement gate above (a reserved free question or an active paid
      // slot) — a non-legal topic no longer requires a SECOND, paid-only
      // access check on top of that. It gets a real answer just like a
      // legal question would, and still consumes exactly one question.
      return afterReply(
        await this.completeGeneralAnswer({
          conversationId: conversation.id,
          matterId: conversation.matterId,
          message,
          userContext: input.userContext,
          userId: input.userId,
          capability,
          onDelta: input.onDelta,
          signal: input.signal,
        }),
      );
    }

    if (
      relevance.relevance === LegalRelevance.POSSIBLY_LEGAL &&
      capability !== LegalAiCapability.LAWYER
    ) {
      return afterReply(
        await this.completeClarificationAnswer({
          conversationId: conversation.id,
          message,
          issueFamily: relevance.issueFamily,
          userContext: input.userContext,
          userId: input.userId,
          actorRole: input.actorRole,
          capability,
          // No onDelta here deliberately: this path can rewrite the model's
          // output after the fact (duplicate-clarification detection below)
          // — tokens already streamed to the client can't be un-sent, so
          // this turn kind stays non-streaming. Abort still works.
          signal: input.signal,
        }),
        { questionStatus: LegalQuestionStatus.CLARIFYING },
      );
    }

    const history: LegalAiStoredMessage[] = [
      ...priorMessages,
      { role: "USER", content: message },
    ];

    const analysisText = relevance.analysisText || message;

    const userType = this.dependencies.userTypeService.resolve({
      ...input.userContext,
      role: input.actorRole ?? input.userContext?.role,
    });
    await this.dependencies.domainFilter.classify(analysisText);
    const pipelineDomain = DomainLabel.LEGAL;
    const intent = await this.dependencies.intent.classify(analysisText);

    if (
      shouldUseCitizenIntake({
        capability,
        history,
        message,
        relevance: relevance.relevance,
        intentConfidence: intent.confidence,
        intentType: intent.intent,
      })
    ) {
      return afterReply(
        await this.completeClarificationAnswer({
          conversationId: conversation.id,
          message,
          issueFamily: relevance.issueFamily,
          userContext: input.userContext,
          userId: input.userId,
          actorRole: input.actorRole,
          capability,
          // No onDelta here deliberately: this path can rewrite the model's
          // output after the fact (duplicate-clarification detection below)
          // — tokens already streamed to the client can't be un-sent, so
          // this turn kind stays non-streaming. Abort still works.
          signal: input.signal,
        }),
        { questionStatus: LegalQuestionStatus.CLARIFYING },
      );
    }

    if (
      capability === LegalAiCapability.CITIZEN &&
      conversationState.questionStatus === LegalQuestionStatus.CLARIFYING &&
      relevance.relevance === LegalRelevance.LEGAL &&
      !isSubstantiveLegalFollowUp(message, history)
    ) {
      return afterReply(
        await this.completeClarificationAnswer({
          conversationId: conversation.id,
          message,
          issueFamily: relevance.issueFamily,
          userContext: input.userContext,
          userId: input.userId,
          actorRole: input.actorRole,
          capability,
          // No onDelta here deliberately: this path can rewrite the model's
          // output after the fact (duplicate-clarification detection below)
          // — tokens already streamed to the client can't be un-sent, so
          // this turn kind stays non-streaming. Abort still works.
          signal: input.signal,
        }),
        { questionStatus: LegalQuestionStatus.CLARIFYING },
      );
    }

    const foreignLegalScope =
      capability === LegalAiCapability.LAWYER
        ? detectForeignLegalScope(message)
        : null;
    const turnKind =
      foreignLegalScope || capability === LegalAiCapability.LAWYER
        ? PromptTurnKind.LEGAL
        : resolveTurnKind(pipelineDomain, intent);

    // Defense in depth for the single-context invariant: a Matter-bound
    // conversation never loads Case context into its prompt.
    const ownedCaseFileId =
      capability === LegalAiCapability.LAWYER && !conversation.matterId
        ? (conversation.caseFileId ??
          conversationState.caseFileId ??
          input.caseFileId)
        : undefined;

    const [documents, authorities, loadedCase] = await Promise.all([
      this.loadDocumentContext(conversation.id, input.userId, conversation.matterId),
      resolveLegalAuthorities({
        question: message,
        retriever: this.dependencies.corpusRetriever,
        requireRetrieval:
          !foreignLegalScope || foreignLegalScope.comparativeWithMn,
        graphRepository: this.dependencies.graphRepository,
      }),
      capability === LegalAiCapability.LAWYER &&
      ownedCaseFileId &&
      input.userId &&
      this.dependencies.caseContextLoader
        ? this.dependencies.caseContextLoader.loadOwned({
            userId: input.userId,
            caseFileId: ownedCaseFileId,
          })
        : Promise.resolve(null),
    ]);

    const documentContextBlock = wrapUntrustedDocumentAttachments(
      documents,
      MAX_DOCUMENT_EXTRACT_CHARS,
    );
    const hasDocumentText = documents.some(
      (item) => item.extractStatus === "OK" && item.extractedText,
    );

    let caseContextBlock: string | undefined;
    if (loadedCase) {
      caseContextBlock = formatLegalAiCaseContextBlock(loadedCase);
    }

    const taskType = classifyLegalAiTask({
      capability,
      intent: intent.intent,
      hasCaseContext: Boolean(caseContextBlock),
      hasDocument: hasDocumentText,
      message,
    });
    const reasoningStages = stagesForTask(capability, taskType, {
      hasCaseContext: Boolean(caseContextBlock),
      hasDocument: hasDocumentText,
    });

    if (authorities.kind === "refused") {
      // A safe "cannot verify this citation" reply is not a substantive
      // answer — refund the reservation instead of consuming it, and leave
      // the question-thread status exactly where it was (this exchange
      // didn't move the thread forward either).
      return afterReply(
        await this.persistSafeReply({
          conversationId: conversation.id,
          content: authorities.message,
          turnKind,
          capability,
          taskType,
          retrievalInvoked: authorities.retrievalInvoked,
        }),
        {
          questionStatus: conversationState.questionStatus,
          consumesEntitlement: false,
        },
      );
    }

    const verifiedAuthorities =
      authorities.kind === "verified" ? authorities.authorities : undefined;
    const authorityConflicts: ConflictFinding[] =
      authorities.kind === "verified" ? authorities.conflicts : [];
    const authorityConflictBlock = formatAuthorityConflictBlock(authorityConflicts);
    const temporalValidityBlock = verifiedAuthorities
      ? formatTemporalValidityBlock(verifiedAuthorities)
      : undefined;
    const missingLegalSourceMessage =
      foreignLegalScope && !foreignLegalScope.comparativeWithMn
        ? undefined
        : authorities.kind === "empty" && authorities.retrievalInvoked
          ? missingSourceUserMessage(authorities) ?? undefined
          : undefined;

    const reasoningPlan = this.prepareReasoningPlan(
      message,
      intent,
      verifiedAuthorities,
    );

    const prompt = this.dependencies.promptBuilder.build({
      message,
      userType,
      domain: pipelineDomain,
      turnKind,
      capability,
      taskType,
      reasoningStages,
      intentType: intent.intent,
      intentConfidence: intent.confidence,
      missingInformation: verifiedAuthorities?.length
        ? undefined
        : reasoningPlan?.missingInformation,
      missingLegalSourceMessage,
      corpusAvailable: Boolean(verifiedAuthorities?.length),
      verifiedAuthorities,
      caseContextBlock,
      authorityConflictBlock,
      temporalValidityBlock,
      documentContextBlock,
      hasReadableDocumentText: documents.length > 0 ? hasDocumentText : undefined,
      foreignLegalScope,
    });

    const completion = await this.dependencies.completion.complete({
      systemPrompt: prompt.systemPrompt,
      messages: toModelHistory(history),
      onDelta: input.onDelta,
      signal: input.signal,
    });

    const assistantMessage =
      await this.dependencies.store.createAssistantMessage({
        conversationId: conversation.id,
        content:
          guardUngroundedCitations(
          completion.content.trim() || "Хариу боловсруулах явцад алдаа гарлаа.",
          verifiedAuthorities,
        ).content,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });

    if (input.userId) {
      await this.dependencies.store.recordUsage({
        userId: input.userId,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });
    }

    let citations: LegalAiSafeCitation[] = [];
    if (verifiedAuthorities?.length) {
      citations = await this.dependencies.store.createCitations({
        messageId: assistantMessage.id,
        citations: verifiedAuthorities.map((authority) => ({
          title: authority.title,
          sourceType: authority.sourceType ?? VERIFIED_SOURCE_TYPE,
          sourceUrl: nullIfBlank(authority.sourceUrl),
          reference: [
            authority.locator,
            authority.documentId,
            authority.documentVersionId,
            authority.nodeId,
          ].join(" | "),
          excerpt: authority.excerpt,
          article: nullIfBlank(authority.article),
          paragraph: nullIfBlank(authority.paragraph),
          sourceVersion: nullIfBlank(authority.sourceVersion),
          validFrom: nullIfBlank(authority.effectiveFrom),
          validTo: nullIfBlank(authority.effectiveTo),
        })),
      });
    }

    return afterReply({
      conversationId: conversation.id,
      message: {
        ...assistantMessage,
        citations,
      },
      usage: {
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      },
      turnKind,
      capability,
      taskType,
      retrievalInvoked: authorities.retrievalInvoked,
    });
  }

  /** General-context read: a Matter-bound conversation is a 404 here. */
  async getConversationMessages(
    userId: string,
    conversationId: string,
  ): Promise<LegalAiStoredMessage[]> {
    await this.assertConversationInContext(userId, conversationId, null);
    return this.dependencies.store.listMessages(conversationId, HISTORY_LIMIT);
  }

  /** General-context read: a Matter-bound conversation is a 404 here. */
  async getConversationDocumentMetas(
    userId: string,
    conversationId: string,
  ): Promise<LegalAiConversationDocumentMeta[]> {
    await this.assertConversationInContext(userId, conversationId, null);
    return this.dependencies.store.listOwnedDocumentMetas(
      conversationId,
      userId,
    );
  }

  /**
   * Throws the uniform 404 unless `conversationId` is owned by `userId` AND
   * its persisted context equals `context` (null = general Legal AI, else
   * that exact matterId). Read-only. Used by the chat route before it opens
   * its stream and by every conversation read.
   */
  async assertConversationInContext(
    userId: string,
    conversationId: string,
    context: string | null,
  ): Promise<void> {
    const conversation = await this.dependencies.store.findOwnedConversation(
      conversationId,
      userId,
    );
    assertConversationContext(conversation, context);
  }

  /**
   * {@link assertConversationInContext} plus the single-context invariant
   * for a conversation about to take a new turn: a legacy row bound to both
   * a Case and a Matter fails with a 409 (it stays readable, untouched).
   * Used by the chat route before it opens its stream.
   */
  async assertConversationTurnContext(
    userId: string,
    conversationId: string,
    context: string | null,
  ): Promise<void> {
    const conversation = await this.dependencies.store.findOwnedConversation(
      conversationId,
      userId,
    );
    assertConversationContext(conversation, context);
    if (conversation) assertConversationUsable(conversation);
  }

  /**
   * The persisted context of a conversation the caller owns -- ONLY its
   * matterId (null for general chat), never messages, documents or titles.
   * Lets the general /legal-ai page route a Matter conversation to its
   * Matter page before anything is loaded. null when missing / not owned.
   */
  async getOwnedConversationContext(
    userId: string,
    conversationId: string,
  ): Promise<{ matterId: string | null } | null> {
    const conversation = await this.dependencies.store.findOwnedConversation(
      conversationId,
      userId,
    );
    return conversation ? { matterId: conversation.matterId ?? null } : null;
  }

  /**
   * Matter-scoped read of one conversation (the Matter AI page). The
   * conversation must be owned by `userId` AND bound to exactly `matterId`;
   * a general conversation (matterId null) or one from another Matter
   * fails like a missing one. Messages and document metadata are loaded
   * only after that single check. The caller must already have verified
   * the actor's access to the Matter itself.
   */
  async getMatterConversationView(
    userId: string,
    matterId: string,
    conversationId: string,
  ): Promise<{
    messages: LegalAiStoredMessage[];
    documents: LegalAiConversationDocumentMeta[];
  }> {
    if (!matterId) throw new LegalAiError("Яриа олдсонгүй.", 404);
    await this.assertConversationInContext(userId, conversationId, matterId);
    const [messages, documents] = await Promise.all([
      this.dependencies.store.listMessages(conversationId, HISTORY_LIMIT),
      this.dependencies.store.listOwnedDocumentMetas(conversationId, userId),
    ]);
    return { messages, documents };
  }

  /**
   * Recent conversation list for reopening a prior thread — the same
   * underlying store method lawyer flows already use
   * (listOwnedRecentConversations), exposed here so citizen routes go
   * through this service instead of reaching into the store directly.
   * Scoped by context in the query itself: `matterId` null (default) lists
   * only general conversations; a matterId lists only that Matter's. The
   * caller must have verified access to that Matter.
   */
  async listRecentConversations(
    userId: string,
    take = 20,
    matterId: string | null = null,
  ): Promise<LegalAiRecentConversationSummary[]> {
    return this.dependencies.store.listOwnedRecentConversations(userId, take, {
      matterId,
    });
  }

  private async completeGeneralAnswer(input: {
    conversationId: string;
    matterId?: string | null;
    message: string;
    userContext: LegalAiCreateTurnInput["userContext"];
    userId?: string;
    capability: LegalAiCapability;
    onDelta?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<LegalAiCreateTurnResult> {
    const history = await this.dependencies.store.listMessages(
      input.conversationId,
      HISTORY_LIMIT,
    );
    const userType = this.dependencies.userTypeService.resolve(
      input.userContext,
    );
    const documents = await this.loadDocumentContext(
      input.conversationId,
      input.userId,
      input.matterId,
    );
    const hasReadableDocumentText = documents.some(
      (item) => item.extractStatus === "OK" && item.extractedText,
    );
    const prompt = this.dependencies.promptBuilder.build({
      message: input.message,
      userType,
      domain: DomainLabel.NON_LEGAL,
      turnKind: PromptTurnKind.GENERAL,
      capability: input.capability,
      corpusAvailable: false,
      documentContextBlock: wrapUntrustedDocumentAttachments(
        documents,
        MAX_DOCUMENT_EXTRACT_CHARS,
      ),
      hasReadableDocumentText: documents.length > 0 ? hasReadableDocumentText : undefined,
    });
    const completion = await this.dependencies.completion.complete({
      systemPrompt: prompt.systemPrompt,
      messages: toModelHistory(history),
      onDelta: input.onDelta,
      signal: input.signal,
    });
    const assistantMessage =
      await this.dependencies.store.createAssistantMessage({
        conversationId: input.conversationId,
        content: guardUngroundedCitations(
          completion.content.trim() || "Хариу боловсруулах явцад алдаа гарлаа.",
          undefined,
        ).content,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });
    if (input.userId) {
      await this.dependencies.store.recordUsage({
        userId: input.userId,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });
    }
    return {
      conversationId: input.conversationId,
      message: {
        ...assistantMessage,
        citations: [],
      },
      usage: {
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      },
      turnKind: PromptTurnKind.GENERAL,
      capability: input.capability,
      retrievalInvoked: false,
    };
  }

  /**
   * TORE Matter Legal Research V1 — grounded, cited research answer for an
   * explicit Matter research question (see researchMatterForActor). Mirrors
   * the main createTurn/continueAuthorizedTurn grounded-answer path
   * (document context → authority resolution → prompt → completion →
   * citations) but deliberately omits CaseFile context and foreign-legal-
   * scope handling — Matter Research never touches CaseFile architecture
   * and is always scoped to TORE's Mongolian legal corpus. `requireRetrieval`
   * is always true: an explicit research question always attempts grounding,
   * never conditionally skips it.
   */
  private async completeMatterResearch(ctx: {
    conversation: LegalAiConversation;
    message: string;
    capability: LegalAiCapability;
    input: LegalAiCreateTurnInput;
    priorMessages: LegalAiStoredMessage[];
    conversationState: { questionStatus: LegalQuestionStatus };
  }): Promise<{
    result: LegalAiCreateTurnResult;
    override?: { questionStatus?: LegalQuestionStatus; consumesEntitlement?: boolean };
  }> {
    const { conversation, message, capability, input, priorMessages, conversationState } = ctx;
    const history: LegalAiStoredMessage[] = [
      ...priorMessages,
      { role: "USER", content: message },
    ];
    const userType = this.dependencies.userTypeService.resolve({
      ...input.userContext,
      role: input.actorRole ?? input.userContext?.role,
    });

    const documents = await this.loadDocumentContext(
      conversation.id,
      input.userId,
      conversation.matterId,
    );
    const documentContextBlock = wrapUntrustedDocumentAttachments(
      documents,
      MAX_DOCUMENT_EXTRACT_CHARS,
    );
    const hasDocumentText = documents.some(
      (item) => item.extractStatus === "OK" && item.extractedText,
    );

    const intent = await this.dependencies.intent.classify(message);
    const taskType = classifyLegalAiTask({
      capability,
      intent: intent.intent,
      hasCaseContext: false,
      hasDocument: hasDocumentText,
      message,
    });
    const reasoningStages = stagesForTask(capability, taskType, {
      hasCaseContext: false,
      hasDocument: hasDocumentText,
    });

    const authorities = await resolveLegalAuthorities({
      question: message,
      retriever: this.dependencies.corpusRetriever,
      requireRetrieval: true,
      graphRepository: this.dependencies.graphRepository,
    });

    if (authorities.kind === "refused") {
      return {
        result: await this.persistSafeReply({
          conversationId: conversation.id,
          content: authorities.message,
          turnKind: PromptTurnKind.LEGAL,
          capability,
          taskType,
          retrievalInvoked: authorities.retrievalInvoked,
        }),
        override: {
          questionStatus: conversationState.questionStatus,
          consumesEntitlement: false,
        },
      };
    }

    const verifiedAuthorities =
      authorities.kind === "verified" ? authorities.authorities : undefined;
    const authorityConflicts: ConflictFinding[] =
      authorities.kind === "verified" ? authorities.conflicts : [];
    const authorityConflictBlock = formatAuthorityConflictBlock(authorityConflicts);
    const temporalValidityBlock = verifiedAuthorities
      ? formatTemporalValidityBlock(verifiedAuthorities)
      : undefined;
    const missingLegalSourceMessage =
      authorities.kind === "empty" && authorities.retrievalInvoked
        ? missingSourceUserMessage(authorities) ?? undefined
        : undefined;

    const reasoningPlan = this.prepareReasoningPlan(message, intent, verifiedAuthorities);

    const prompt = this.dependencies.promptBuilder.build({
      message,
      userType,
      domain: DomainLabel.LEGAL,
      turnKind: PromptTurnKind.LEGAL,
      capability,
      taskType,
      reasoningStages,
      intentType: intent.intent,
      intentConfidence: intent.confidence,
      missingInformation: verifiedAuthorities?.length
        ? undefined
        : reasoningPlan?.missingInformation,
      missingLegalSourceMessage,
      corpusAvailable: Boolean(verifiedAuthorities?.length),
      verifiedAuthorities,
      authorityConflictBlock,
      temporalValidityBlock,
      documentContextBlock,
      hasReadableDocumentText: documents.length > 0 ? hasDocumentText : undefined,
      researchOutput: true,
    });

    const completion = await this.dependencies.completion.complete({
      systemPrompt: prompt.systemPrompt,
      messages: toModelHistory(history),
      onDelta: input.onDelta,
      signal: input.signal,
    });

    const assistantMessage = await this.dependencies.store.createAssistantMessage({
      conversationId: conversation.id,
      content: guardUngroundedCitations(
          completion.content.trim() || "Хариу боловсруулах явцад алдаа гарлаа.",
          verifiedAuthorities,
        ).content,
      provider: completion.provider,
      model: completion.model,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
    });

    if (input.userId) {
      await this.dependencies.store.recordUsage({
        userId: input.userId,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });
    }

    let citations: LegalAiSafeCitation[] = [];
    if (verifiedAuthorities?.length) {
      citations = await this.dependencies.store.createCitations({
        messageId: assistantMessage.id,
        citations: verifiedAuthorities.map((authority) => ({
          title: authority.title,
          sourceType: authority.sourceType ?? VERIFIED_SOURCE_TYPE,
          sourceUrl: nullIfBlank(authority.sourceUrl),
          reference: [
            authority.locator,
            authority.documentId,
            authority.documentVersionId,
            authority.nodeId,
          ].join(" | "),
          excerpt: authority.excerpt,
          article: nullIfBlank(authority.article),
          paragraph: nullIfBlank(authority.paragraph),
          sourceVersion: nullIfBlank(authority.sourceVersion),
          validFrom: nullIfBlank(authority.effectiveFrom),
          validTo: nullIfBlank(authority.effectiveTo),
        })),
      });
    }

    return {
      result: {
        conversationId: conversation.id,
        message: {
          ...assistantMessage,
          citations,
        },
        usage: {
          inputTokens: completion.inputTokens,
          outputTokens: completion.outputTokens,
        },
        turnKind: PromptTurnKind.LEGAL,
        capability,
        taskType,
        retrievalInvoked: authorities.retrievalInvoked,
      },
    };
  }

  private async completeClarificationAnswer(input: {
    conversationId: string;
    message: string;
    issueFamily?: LegalIssueFamily;
    userContext: LegalAiCreateTurnInput["userContext"];
    userId?: string;
    actorRole?: LegalAiCreateTurnInput["actorRole"];
    capability: LegalAiCapability;
    onDelta?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<LegalAiCreateTurnResult> {
    const history = await this.dependencies.store.listMessages(
      input.conversationId,
      HISTORY_LIMIT,
    );
    const lastAssistant = [...history]
      .reverse()
      .find((item) => item.role === "ASSISTANT");

    const userType = this.dependencies.userTypeService.resolve({
      ...input.userContext,
      role: input.actorRole ?? input.userContext?.role,
    });

    const prompt = this.dependencies.promptBuilder.build({
      message: input.message,
      userType,
      domain: DomainLabel.LEGAL,
      turnKind: PromptTurnKind.AMBIGUOUS,
      capability: input.capability,
      intakeClarification: true,
      issueFamilyHint: input.issueFamily,
      corpusAvailable: false,
      priorAssistantSummary: lastAssistant?.content,
    });

    const completion = await this.dependencies.completion.complete({
      systemPrompt: prompt.systemPrompt,
      messages: toModelHistory(history),
      onDelta: input.onDelta,
      signal: input.signal,
    });

    let content =
      guardUngroundedCitations(
          completion.content.trim() || "Хариу боловсруулах явцад алдаа гарлаа.",
          undefined,
        ).content;
    if (
      lastAssistant?.content &&
      content.trim() === lastAssistant.content.trim()
    ) {
      content =
        "Ойлголоо. Та нөхцөл байдлаа өөр үгээр бага зэрэг тодруулж өгч болох уу?";
    }

    const assistantMessage =
      await this.dependencies.store.createAssistantMessage({
        conversationId: input.conversationId,
        content,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });

    if (input.userId) {
      await this.dependencies.store.recordUsage({
        userId: input.userId,
        provider: completion.provider,
        model: completion.model,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      });
    }

    return {
      conversationId: input.conversationId,
      message: {
        ...assistantMessage,
        citations: [],
      },
      usage: {
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
      },
      turnKind: PromptTurnKind.AMBIGUOUS,
      capability: input.capability,
      retrievalInvoked: false,
    };
  }

  private async persistSafeReply(input: {
    conversationId: string;
    content: string;
    turnKind: PromptTurnKind;
    capability: LegalAiCapability;
    taskType?: LegalAiCreateTurnResult["taskType"];
    retrievalInvoked?: boolean;
  }): Promise<LegalAiCreateTurnResult> {
    const assistantMessage =
      await this.dependencies.store.createAssistantMessage({
        conversationId: input.conversationId,
        content: input.content,
      });

    return {
      conversationId: input.conversationId,
      message: {
        ...assistantMessage,
        citations: [],
      },
      usage: {
        inputTokens: 0,
        outputTokens: 0,
      },
      turnKind: input.turnKind,
      capability: input.capability,
      taskType: input.taskType,
      retrievalInvoked: input.retrievalInvoked ?? false,
    };
  }

  private requireSubject(input: LegalAiCreateTurnInput): LegalQuestionSubject {
    if (input.userId) {
      return {
        kind: "user",
        userId: input.userId,
        role: input.actorRole ?? UserRole.CLIENT,
      };
    }
    if (input.guestSessionId) {
      return { kind: "guest", guestSessionId: input.guestSessionId };
    }
    throw new LegalAiError("Асуултаа оруулна уу.", 400);
  }

  /**
   * One controlled, bounded document-context source for a turn: this
   * conversation's own AIConversationDocument attachments PLUS (when the
   * conversation belongs to a Matter) that Matter's persistent
   * MatterDocument files — merged into a single array before the existing
   * wrapUntrustedDocumentAttachments/MAX_DOCUMENT_EXTRACT_CHARS ceiling is
   * applied, so the total prompt budget is unchanged, not doubled.
   * Conversation attachments are ordered first (unchanged priority from
   * before Matter documents existed); Matter documents fill the remaining
   * budget. Guests (no userId) never see either source, matching the
   * existing conversation-document behavior.
   */
  private async loadDocumentContext(
    conversationId: string,
    userId: string | undefined,
    matterId: string | null | undefined,
  ) {
    if (!userId) {
      return [];
    }
    const [conversationDocuments, matterDocuments] = await Promise.all([
      this.dependencies.store.listOwnedDocumentExtracts(conversationId, userId),
      matterId
        ? this.dependencies.store.listOwnedMatterDocumentExtracts(matterId, userId)
        : Promise.resolve([]),
    ]);
    return [...conversationDocuments, ...matterDocuments];
  }

  private async resolveConversation(
    input: LegalAiCreateTurnInput,
    message: string,
    capability: LegalAiCapability,
  ) {
    const caseFileId =
      capability === LegalAiCapability.LAWYER && input.userId
        ? input.caseFileId
        : undefined;
    // Unlike caseFileId, matterId is not gated to LAWYER — Matter is a
    // generic, any-role container. Ownership was already verified by the
    // HTTP layer (assertOwnedMatterForAi) before this input reached here.
    const matterId = input.userId ? input.matterId : undefined;
    if (!input.conversationId) {
      // Re-checked on the exact values about to be persisted.
      assertSingleConversationContext({ caseFileId, matterId });
      return this.dependencies.store.createConversation({
        userId: input.userId,
        guestSessionId: input.guestSessionId,
        title: message.slice(0, 80),
        caseFileId,
        matterId,
      });
    }

    const existing = await this.dependencies.store.findAccessibleConversation({
      id: input.conversationId,
      userId: input.userId,
      guestSessionId: input.guestSessionId,
    });
    if (!existing) {
      throw new LegalAiError("Яриа олдсонгүй.", 404);
    }
    // Re-asserted on this second read (createTurn checked the first one) so
    // the context invariant holds for the row the turn is written to.
    assertConversationContext(existing, input.matterId ?? null);
    assertConversationUsable(existing);
    return existing;
  }

  /**
   * Feeds the same already-verified authorities used for the answer prompt
   * into the reasoning engine's citation model, so its authority/gap
   * assessment (ReasoningContext.missingInformation etc.) reflects what was
   * actually resolved instead of a permanently-empty input.
   *
   * documents/graphNeighbors are deliberately left empty, not fabricated:
   * user-uploaded document extracts are evidence, not legal authorities —
   * conflating the two here would blur exactly the authoritative-vs-uploaded
   * distinction the product must preserve — and TORE does not yet consume
   * LegalRelation graph traversal at all, so there is nothing real to report.
   */
  private prepareReasoningPlan(
    message: string,
    intent: IntentClassification,
    verifiedAuthorities: ResolvedLegalAuthority[] | undefined,
  ): ReasoningPlan {
    return this.dependencies.reasoning.prepare({
      question: message,
      intent: {
        type: intent.intent,
        confidence: intent.confidence,
      },
      citations: (verifiedAuthorities ?? []).map((authority) => ({
        query: authority.article ?? authority.locator,
        resolved: true,
        nodeId: authority.nodeId,
        documentId: authority.documentId,
        canonical: authority.title,
        kind: "ARTICLE",
      })),
      documents: [],
      graphNeighbors: [],
    });
  }
}

export function resolveTurnKind(
  domain: DomainLabel,
  intent: Pick<IntentClassification, "intent" | "confidence">,
): PromptTurnKind {
  if (domain === DomainLabel.NON_LEGAL) {
    return PromptTurnKind.GENERAL;
  }
  if (
    intent.intent === IntentType.UNKNOWN ||
    intent.confidence < INTENT_CONFIDENCE_FLOOR
  ) {
    return PromptTurnKind.AMBIGUOUS;
  }
  return PromptTurnKind.LEGAL;
}

function shouldUseCitizenIntake(input: {
  capability: LegalAiCapability;
  history: LegalAiStoredMessage[];
  message: string;
  relevance: LegalRelevance;
  intentType?: string;
  intentConfidence?: number;
}): boolean {
  if (input.capability !== LegalAiCapability.CITIZEN) {
    return false;
  }
  if (input.history.some((item) => item.role === "ASSISTANT")) {
    return false;
  }
  if (detectExactCitation(input.message)) {
    return false;
  }
  if (input.relevance !== LegalRelevance.LEGAL) {
    return false;
  }
  if (
    input.intentType &&
    input.intentType !== IntentType.UNKNOWN &&
    (input.intentConfidence ?? 0) >= INTENT_CONFIDENCE_FLOOR
  ) {
    return false;
  }

  const factContext = analyzeLegalFactContext(input.message);
  if (factContext.situations.length > 0 && factContext.livedInvolvement) {
    return true;
  }
  return hasFirstPersonProblemNarrative(input.message);
}

function isSubstantiveLegalFollowUp(
  message: string,
  history: LegalAiStoredMessage[],
): boolean {
  const priorUsers = history
    .filter((item) => item.role === "USER")
    .map((item) => item.content.trim())
    .filter(Boolean);
  const normalized = message.normalize("NFC").toLowerCase().trim();
  if (isVagueContinuationMessage(normalized)) {
    return false;
  }

  const priorSituationIds = new Set(
    analyzeLegalFactContext(priorUsers.join("\n")).situations.map((hit) => hit.id),
  );
  const combined = analyzeLegalFactContext(
    [...priorUsers.slice(-3), message].join("\n"),
  );
  const addedSituations = combined.situations.filter(
    (hit) => !priorSituationIds.has(hit.id),
  );
  if (addedSituations.length > 0 && combined.livedInvolvement) {
    return true;
  }

  if (
    priorUsers.length >= 1 &&
    normalized.length >= 32 &&
    !isVagueContinuationMessage(normalized)
  ) {
    return true;
  }

  if (priorUsers.length >= 2 && normalized.length >= 55) {
    return true;
  }
  return normalized.length >= 100;
}

function isVagueContinuationMessage(normalized: string): boolean {
  if (
    normalized.length < 28 &&
    /^(тийм|за|ok|yes|яг тэр|зөв|үнэн|тийм ээ)[.!?,]?\s*$/i.test(normalized)
  ) {
    return true;
  }
  if (
    normalized.length < 70 &&
    /^(харин тэр|яг тэр|тэр асуудал|chin bn|asuudal)/i.test(normalized)
  ) {
    return true;
  }
  if (
    normalized.length < 55 &&
    /(асуудал чинь байна|asuudal chin bn|тэр асуудал|харин тэр)/i.test(
      normalized,
    )
  ) {
    return true;
  }
  return false;
}

function toModelHistory(
  history: LegalAiStoredMessage[],
): Array<{ role: "user" | "assistant" | "system"; content: string }> {
  return history.map((item) => ({
    role: item.role.toLowerCase() as "user" | "assistant" | "system",
    content: item.content,
  }));
}
