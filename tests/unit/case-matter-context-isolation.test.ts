import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertConversationUsable,
  assertSingleConversationContext,
} from "@/application/ai/matter-conversation-binding";
import type { LegalAiCaseContextLoader } from "@/application/ai/legal-ai-case-context";
import type { LegalAiStore } from "@/application/ai/legal-ai.types";
import type { LegalQuestionAccessPort } from "@/application/legal-ai/legal-question-access";
import { attachConversationDocumentUseCase } from "@/application/use-cases/ai/attach-conversation-document";
import { LegalQuestionStatus, UserRole } from "@/domain/enums";
import type { FileStorage } from "@/domain/ports/file-storage";
import type { LegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";

import {
  createCompletion,
  createService,
  createStore,
  paidLegalQuestionAccess,
} from "./support/legal-ai-service-fixtures";

/**
 * Single-context invariant (PR #19 security pass, final guard).
 *
 * A conversation belongs to exactly one context: general (no ids), Case
 * (caseFileId only) or Matter (matterId only). Before this guard a crafted
 * API request could persist BOTH, and a LAWYER turn in such a conversation
 * loaded the Case facts and the Matter documents into one prompt. Numbers
 * refer to the task's regression plan.
 */

const LEGAL_QUESTION = "Хөдөлмөрийн гэрээг ажил олгогч хэзээ цуцлах эрхтэй вэ?";
const CONFLICT_400 = { statusCode: 400, code: "CONVERSATION_CONTEXT_CONFLICT" };
const CONFLICT_409 = { statusCode: 409, code: "CONVERSATION_CONTEXT_CONFLICT" };

async function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

function caseLoader() {
  const loadOwned = vi.fn<LegalAiCaseContextLoader["loadOwned"]>(async (input) => ({
    caseId: input.caseFileId,
    title: "Хөдөлмөрийн маргаан",
    legalDomain: "CIVIL",
    description: "Ажилтан халагдсан",
    analysisStatus: "NOT_ANALYZED",
    applicableAt: "2026-01-01",
    facts: [],
    evidence: [],
    issues: [],
    knownRules: [],
    previousAnalysis: null,
  }));
  return { loadOwned } satisfies LegalAiCaseContextLoader;
}

function harness() {
  const store = createStore();
  const completion = createCompletion();
  const assertCanStartNewLegalQuestion = vi.fn(async () => ({ kind: "none" as const }));
  const access: LegalQuestionAccessPort = paidLegalQuestionAccess({ assertCanStartNewLegalQuestion });
  const loader = caseLoader();
  const { service } = createService({
    store,
    completion,
    legalQuestionAccess: access,
    caseContextLoader: loader,
  });
  const snapshot = () => ({
    conversations: store.conversations.size,
    user: store.userMessages.length,
    assistant: store.assistantMessages.length,
    usage: store.usageCount,
  });
  return { store, completion, assertCanStartNewLegalQuestion, loader, service, snapshot };
}

describe("shared rule", () => {
  it("allows general, Case-only and Matter-only; rejects both with a 400", () => {
    expect(() => assertSingleConversationContext({})).not.toThrow();
    expect(() => assertSingleConversationContext({ caseFileId: "c" })).not.toThrow();
    expect(() => assertSingleConversationContext({ matterId: "m" })).not.toThrow();
    expect(() => assertSingleConversationContext({ caseFileId: " ", matterId: "m" })).not.toThrow();
    expect(() => assertSingleConversationContext({ caseFileId: "c", matterId: "m" })).toThrow(
      expect.objectContaining(CONFLICT_400),
    );
  });

  it("an existing row bound to both is unusable (409); single-context rows are fine", () => {
    expect(() => assertConversationUsable({ caseFileId: null, matterId: null })).not.toThrow();
    expect(() => assertConversationUsable({ caseFileId: "c", matterId: null })).not.toThrow();
    expect(() => assertConversationUsable({ caseFileId: null, matterId: "m" })).not.toThrow();
    expect(() => assertConversationUsable({ caseFileId: "c", matterId: "m" })).toThrow(
      expect.objectContaining(CONFLICT_409),
    );
  });
});

describe("LegalAiService — new conversations", () => {
  it("1. general conversation creation works", async () => {
    const h = harness();
    const result = await h.service.createTurn({ userId: "user-1", actorRole: UserRole.CLIENT, message: LEGAL_QUESTION });
    const row = h.store.conversations.get(result.conversationId);
    expect(row?.caseFileId).toBeUndefined();
    expect(row?.matterId).toBeUndefined();
    expect(h.loader.loadOwned).not.toHaveBeenCalled();
  });

  it("2. Case-only conversation creation works and loads the Case context", async () => {
    const h = harness();
    const result = await h.service.createTurn({
      userId: "lawyer-1",
      actorRole: UserRole.LAWYER,
      caseFileId: "case-1",
      message: LEGAL_QUESTION,
    });
    const row = h.store.conversations.get(result.conversationId);
    expect(row?.caseFileId).toBe("case-1");
    expect(row?.matterId).toBeUndefined();
    expect(h.loader.loadOwned).toHaveBeenCalledWith({ userId: "lawyer-1", caseFileId: "case-1" });
  });

  it("3. Matter-only conversation creation works", async () => {
    const h = harness();
    const result = await h.service.createTurn({
      userId: "user-1",
      actorRole: UserRole.CLIENT,
      matterId: "matter-A",
      message: LEGAL_QUESTION,
    });
    const row = h.store.conversations.get(result.conversationId);
    expect(row?.matterId).toBe("matter-A");
    expect(row?.caseFileId).toBeUndefined();
  });

  it("5/6/7/8. service rejects both ids (bypassing the route): no conversation, message, provider call or quota", async () => {
    const h = harness();
    const existing = await h.store.createConversation({ userId: "lawyer-1", title: "t", matterId: "matter-A" });
    const before = h.snapshot();
    const attempts = [
      { userId: "lawyer-1", actorRole: UserRole.LAWYER },
      { userId: "user-1", actorRole: UserRole.CLIENT },
      { userId: "lawyer-1", actorRole: UserRole.LAWYER, conversationId: existing.id },
    ];
    for (const attempt of attempts) {
      expect(
        await rejection(
          h.service.createTurn({ ...attempt, caseFileId: "case-1", matterId: "matter-A", message: LEGAL_QUESTION }),
        ),
      ).toMatchObject(CONFLICT_400);
    }
    expect(h.snapshot()).toEqual(before);
    expect(h.completion.complete).not.toHaveBeenCalled();
    expect(h.assertCanStartNewLegalQuestion).not.toHaveBeenCalled();
    expect(h.loader.loadOwned).not.toHaveBeenCalled();
  });
});

describe("LegalAiService — existing conversations", () => {
  it("9. an existing Case-only conversation still continues with its Case context", async () => {
    const h = harness();
    const row = await h.store.createConversation({ userId: "lawyer-1", title: "t", caseFileId: "case-1" });
    const result = await h.service.createTurn({
      userId: "lawyer-1",
      actorRole: UserRole.LAWYER,
      conversationId: row.id,
      message: LEGAL_QUESTION,
    });
    expect(result.conversationId).toBe(row.id);
    expect(h.loader.loadOwned).toHaveBeenCalledWith({ userId: "lawyer-1", caseFileId: "case-1" });
    expect(h.completion.complete).toHaveBeenCalled();
  });

  it("10. an existing Matter-only conversation still continues in its Matter", async () => {
    const h = harness();
    const row = await h.store.createConversation({ userId: "lawyer-1", title: "t", matterId: "matter-A" });
    const result = await h.service.createTurn({
      userId: "lawyer-1",
      actorRole: UserRole.LAWYER,
      conversationId: row.id,
      matterId: "matter-A",
      message: LEGAL_QUESTION,
    });
    expect(result.conversationId).toBe(row.id);
    expect(h.loader.loadOwned).not.toHaveBeenCalled();
  });

  it("11. an existing dual-context conversation cannot take a turn: 409 in its Matter, 404 elsewhere; nothing loaded, written or billed; row untouched", async () => {
    const h = harness();
    const dual = await h.store.createConversation({
      userId: "lawyer-1",
      title: "t",
      caseFileId: "case-1",
      matterId: "matter-A",
    });
    h.store.matterDocumentExtracts.set("matter-A", [
      { ownerId: "lawyer-1", fileName: "m.pdf", extractedText: "Matter doc" },
    ]);
    const before = h.snapshot();
    const turn = (extra: { matterId?: string }) =>
      rejection(
        h.service.createTurn({
          userId: "lawyer-1",
          actorRole: UserRole.LAWYER,
          conversationId: dual.id,
          message: LEGAL_QUESTION,
          ...extra,
        }),
      );
    expect(await turn({ matterId: "matter-A" })).toMatchObject(CONFLICT_409);
    expect(await turn({})).toMatchObject({ statusCode: 404 });
    expect(await turn({ matterId: "matter-B" })).toMatchObject({ statusCode: 404 });
    expect(h.snapshot()).toEqual(before);
    expect(h.completion.complete).not.toHaveBeenCalled();
    expect(h.assertCanStartNewLegalQuestion).not.toHaveBeenCalled();
    expect(h.loader.loadOwned).not.toHaveBeenCalled();
    expect(h.store.conversations.get(dual.id)).toMatchObject({ caseFileId: "case-1", matterId: "matter-A" });

    // Pre-stream route check: same 409 in its Matter, same 404 elsewhere.
    expect(await rejection(h.service.assertConversationTurnContext("lawyer-1", dual.id, "matter-A"))).toMatchObject(
      CONFLICT_409,
    );
    expect(await rejection(h.service.assertConversationTurnContext("lawyer-1", dual.id, null))).toMatchObject({
      statusCode: 404,
    });
    // Another user's dual row is the plain 404, never the 409.
    expect(await rejection(h.service.assertConversationTurnContext("user-2", dual.id, "matter-A"))).toMatchObject({
      statusCode: 404,
    });

    // Still readable by its owner inside its Matter (no silent repair, no data loss).
    const view = await h.service.getMatterConversationView("lawyer-1", "matter-A", dual.id);
    expect(view).toEqual({ messages: [], documents: [] });
  });
});

// ---------------------------------------------------------------------------
// Upload use case
// ---------------------------------------------------------------------------

function uploadHarness(existing: { caseFileId: string | null; matterId: string | null } | null = null) {
  const created: unknown[] = [];
  const store = {
    async createConversation(input: unknown) {
      created.push(input);
      return { id: "conv-new", questionStatus: LegalQuestionStatus.NEW, billedQuestionCount: 0 };
    },
    async findOwnedConversation(id: string, userId: string) {
      return existing && id === "conv-1" && userId === "user-1"
        ? { id, questionStatus: LegalQuestionStatus.NEW, billedQuestionCount: 0, ...existing }
        : null;
    },
    createConversationDocument: vi.fn(),
  } as unknown as LegalAiStore;
  const fileStorage = { upload: vi.fn(), delete: vi.fn() } as unknown as FileStorage;
  const extractor = { extract: vi.fn() } as unknown as LegalAiDocumentExtractor;
  const assertMatterAccess = vi.fn(async () => undefined);
  return { created, store, fileStorage, extractor, assertMatterAccess };
}

const upload = {
  userId: "user-1",
  fileName: "note.txt",
  contentType: "text/plain",
  body: new TextEncoder().encode("Гэрээний текст"),
};

describe("attachConversationDocumentUseCase — single context", () => {
  it("an upload naming both a Case and a Matter is a 400 before access, extraction, storage or records", async () => {
    const h = uploadHarness();
    expect(
      await rejection(attachConversationDocumentUseCase({ ...upload, caseFileId: "case-1", matterId: "matter-A" }, h)),
    ).toMatchObject(CONFLICT_400);
    expect(h.assertMatterAccess).not.toHaveBeenCalled();
    expect(h.extractor.extract).not.toHaveBeenCalled();
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
  });

  it("an existing dual-context conversation takes no new document (409); nothing stored", async () => {
    const h = uploadHarness({ caseFileId: "case-1", matterId: "matter-A" });
    expect(
      await rejection(attachConversationDocumentUseCase({ ...upload, conversationId: "conv-1", matterId: "matter-A" }, h)),
    ).toMatchObject(CONFLICT_409);
    expect(h.extractor.extract).not.toHaveBeenCalled();
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
    expect(h.store.createConversationDocument).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// HTTP: POST /api/ai/chat
// ---------------------------------------------------------------------------

const http = vi.hoisted(() => ({
  role: "CLIENT" as string,
  assertOwnedMatterForAi: vi.fn(),
  assertOwnedCaseFileForAi: vi.fn(),
  assertConversationTurnContext: vi.fn(),
  createTurn: vi.fn(),
}));

vi.mock("@/application/common/session", () => ({
  lookupAuthSession: async () => ({ replaced: false, session: { user: { id: "user-1" } } }),
}));
vi.mock("@/application/common/require-actor", () => ({
  requireActor: async () => ({ userId: "user-1", role: http.role }),
}));
vi.mock("@/application/common/require-verified-email", () => ({ assertEmailVerified: async () => undefined }));
vi.mock("@/application/common/guard-lawyer-ai-http", () => ({ guardLawyerAiHttp: async () => undefined }));
vi.mock("@/application/legal-ai/resolve-guest-session", () => ({ resolveGuestSession: async () => null }));
vi.mock("@/application/use-cases/case-review", () => ({
  assertOwnedCaseFileForAi: (...args: unknown[]) => http.assertOwnedCaseFileForAi(...args),
}));
vi.mock("@/application/use-cases/matters/matter-conversation", () => ({
  assertOwnedMatterForAi: (...args: unknown[]) => http.assertOwnedMatterForAi(...args),
}));
vi.mock("@/infrastructure/security/rate-limiter", () => ({
  consumeRateLimit: async () => ({ ok: true }),
  LEGAL_AI_CHAT_RATE_LIMIT: { limit: 10, windowMs: 1000 },
  legalAiChatRateLimitKey: (id: string) => id,
}));
vi.mock("@/application/ai/create-legal-ai-service", () => ({
  getLegalAiService: () => ({
    assertConversationTurnContext: (...args: unknown[]) => http.assertConversationTurnContext(...args),
    createTurn: (...args: unknown[]) => http.createTurn(...args),
  }),
}));

function chat(body: Record<string, unknown>) {
  return new Request("http://localhost/api/ai/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  http.role = "CLIENT";
  http.assertOwnedMatterForAi.mockReset().mockResolvedValue(undefined);
  http.assertOwnedCaseFileForAi.mockReset().mockResolvedValue(undefined);
  http.assertConversationTurnContext.mockReset().mockResolvedValue(undefined);
  http.createTurn.mockReset().mockResolvedValue({
    conversationId: "conv-1",
    message: { id: "m1", role: "ASSISTANT", content: "ok", citations: [] },
  });
});

describe("POST /api/ai/chat — single context", () => {
  it("1. general turn passes neither id", async () => {
    const { POST } = await import("@/app/api/ai/chat/route");
    await (await POST(chat({ message: "q" }))).text();
    expect(http.createTurn).toHaveBeenCalledWith(
      expect.objectContaining({ caseFileId: undefined, matterId: undefined }),
    );
  });

  it("2. a lawyer's Case-only turn passes only caseFileId", async () => {
    http.role = "LAWYER";
    const { POST } = await import("@/app/api/ai/chat/route");
    await (await POST(chat({ message: "q", caseFileId: "case-1" }))).text();
    expect(http.assertOwnedCaseFileForAi).toHaveBeenCalled();
    expect(http.createTurn).toHaveBeenCalledWith(
      expect.objectContaining({ caseFileId: "case-1", matterId: undefined }),
    );
  });

  it("3. a Matter-only turn passes only matterId", async () => {
    const { POST } = await import("@/app/api/ai/chat/route");
    await (await POST(chat({ message: "q", matterId: "matter-A" }))).text();
    expect(http.createTurn).toHaveBeenCalledWith(
      expect.objectContaining({ caseFileId: undefined, matterId: "matter-A" }),
    );
  });

  it("4. both ids are a 400 before any ownership lookup or createTurn (lawyer, client, new or existing)", async () => {
    const { POST } = await import("@/app/api/ai/chat/route");
    for (const role of ["LAWYER", "CLIENT"]) {
      http.role = role;
      for (const extra of [{}, { conversationId: "conv-1" }]) {
        const response = await POST(chat({ message: "q", caseFileId: "case-1", matterId: "matter-A", ...extra }));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: "CONVERSATION_CONTEXT_CONFLICT" });
      }
    }
    expect(http.assertOwnedCaseFileForAi).not.toHaveBeenCalled();
    expect(http.assertOwnedMatterForAi).not.toHaveBeenCalled();
    expect(http.assertConversationTurnContext).not.toHaveBeenCalled();
    expect(http.createTurn).not.toHaveBeenCalled();
  });

  it("11. continuing an existing dual-context conversation is a 409 before the stream opens", async () => {
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    http.assertConversationTurnContext.mockRejectedValueOnce(
      new LegalAiError("x", 409, "CONVERSATION_CONTEXT_CONFLICT"),
    );
    const { POST } = await import("@/app/api/ai/chat/route");
    const response = await POST(chat({ message: "q", conversationId: "conv-dual", matterId: "matter-A" }));
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).not.toContain("text/event-stream");
    expect(http.assertConversationTurnContext).toHaveBeenCalledWith("user-1", "conv-dual", "matter-A");
    expect(http.createTurn).not.toHaveBeenCalled();
  });
});
