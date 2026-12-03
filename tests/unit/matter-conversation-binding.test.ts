import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertConversationContext,
  assertConversationInMatter,
} from "@/application/ai/matter-conversation-binding";
import type { CaseFileRepository } from "@/domain/repositories/case-file-repository";
import type { LegalQuestionAccessPort } from "@/application/legal-ai/legal-question-access";
import { loadLawyerAiWorkbench } from "@/application/use-cases/ai/load-lawyer-ai-workbench";
import { UserRole } from "@/domain/enums";

import {
  createCompletion,
  createService,
  createStore,
  paidLegalQuestionAccess,
} from "./support/legal-ai-service-fixtures";

/**
 * Conversation context invariant (PR #19 security pass, R1 + R2).
 *
 * The PERSISTED matterId of a conversation decides the only context it may
 * be used in: null -> general Legal AI only; "A" -> Matter A only. Before
 * this pass a Matter conversation could be read, continued and listed as a
 * general chat (request omitted matterId), and another Matter's or a
 * general conversation could be used inside a Matter. Numbers refer to the
 * security-pass test plan.
 */

const LEGAL_QUESTION = "Хөдөлмөрийн гэрээг ажил олгогч хэзээ цуцлах эрхтэй вэ?";
const NOT_FOUND = { statusCode: 404, message: "Яриа олдсонгүй." };

async function seed() {
  const store = createStore();
  const own = (matterId?: string) =>
    store.createConversation({ userId: "user-1", title: "t", ...(matterId ? { matterId } : {}) });
  const inA = await own("matter-A");
  const inB = await own("matter-B");
  const general = await own();
  const foreign = await store.createConversation({ userId: "user-2", title: "t", matterId: "matter-A" });
  const foreignGeneral = await store.createConversation({ userId: "user-2", title: "t" });
  return { store, inA, inB, general, foreign, foreignGeneral };
}

function spyAccess() {
  const assertCanStartNewLegalQuestion = vi.fn(async () => ({ kind: "none" as const }));
  const access: LegalQuestionAccessPort = paidLegalQuestionAccess({ assertCanStartNewLegalQuestion });
  return { access, assertCanStartNewLegalQuestion };
}

async function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("assertConversationContext (shared rule)", () => {
  it("general context accepts only a general conversation", () => {
    expect(() => assertConversationContext({ matterId: null }, null)).not.toThrow();
    expect(() => assertConversationContext({}, undefined)).not.toThrow();
    expect(() => assertConversationContext({ matterId: "m1" }, null)).toThrow(
      expect.objectContaining(NOT_FOUND),
    );
  });

  it("Matter context accepts only that exact Matter", () => {
    expect(() => assertConversationContext({ matterId: "m1" }, "m1")).not.toThrow();
    for (const conversation of [{ matterId: "m2" }, { matterId: null }, {}, null, undefined]) {
      expect(() => assertConversationContext(conversation, "m1")).toThrow(
        expect.objectContaining(NOT_FOUND),
      );
    }
    expect(() => assertConversationContext({ matterId: "" }, "")).toThrow(
      expect.objectContaining(NOT_FOUND),
    );
    expect(() => assertConversationInMatter({ matterId: null }, "")).toThrow(
      expect.objectContaining(NOT_FOUND),
    );
  });
});

describe("conversation reads", () => {
  it("1/14. a general conversation reads normally in the general context", async () => {
    const { store, general } = await seed();
    store.documentExtracts.set(general.id, [{ userId: "user-1", fileName: "g.pdf", extractedText: "x" }]);
    const { service } = createService({ store });
    await expect(service.getConversationMessages("user-1", general.id)).resolves.toEqual([]);
    const docs = await service.getConversationDocumentMetas("user-1", general.id);
    expect(docs.map((d) => d.fileName)).toEqual(["g.pdf"]);
  });

  it("3/6. a Matter conversation is a 404 in the general context, loading no messages or documents", async () => {
    const { store, inA } = await seed();
    store.documentExtracts.set(inA.id, [{ userId: "user-1", fileName: "a.pdf", extractedText: "x" }]);
    const listMessages = vi.spyOn(store, "listMessages");
    const listMetas = vi.spyOn(store, "listOwnedDocumentMetas");
    const { service } = createService({ store });
    expect(await rejection(service.getConversationMessages("user-1", inA.id))).toMatchObject(NOT_FOUND);
    expect(await rejection(service.getConversationDocumentMetas("user-1", inA.id))).toMatchObject(NOT_FOUND);
    expect(listMessages).not.toHaveBeenCalled();
    expect(listMetas).not.toHaveBeenCalled();
  });

  it("4. Matter A conversation in Matter A returns messages and documents", async () => {
    const { store, inA } = await seed();
    store.documentExtracts.set(inA.id, [{ userId: "user-1", fileName: "a.pdf", extractedText: "x" }]);
    const { service } = createService({ store });
    const view = await service.getMatterConversationView("user-1", "matter-A", inA.id);
    expect(view.documents.map((d) => d.fileName)).toEqual(["a.pdf"]);
  });

  it("5/7/13. Matter B, general and another user's conversation are the same 404 in Matter A, loading nothing", async () => {
    const { store, inB, general, foreign } = await seed();
    const listMessages = vi.spyOn(store, "listMessages");
    const listMetas = vi.spyOn(store, "listOwnedDocumentMetas");
    const { service } = createService({ store });
    for (const id of [inB.id, general.id, foreign.id, "does-not-exist"]) {
      expect(await rejection(service.getMatterConversationView("user-1", "matter-A", id))).toMatchObject(NOT_FOUND);
    }
    expect(listMessages).not.toHaveBeenCalled();
    expect(listMetas).not.toHaveBeenCalled();
  });

  it("getOwnedConversationContext exposes only the persisted matterId, and nothing for a foreign conversation", async () => {
    const { store, inA, general, foreign } = await seed();
    const { service } = createService({ store });
    expect(await service.getOwnedConversationContext("user-1", inA.id)).toEqual({ matterId: "matter-A" });
    expect(await service.getOwnedConversationContext("user-1", general.id)).toEqual({ matterId: null });
    expect(await service.getOwnedConversationContext("user-1", foreign.id)).toBeNull();
    expect(await service.getOwnedConversationContext("user-1", "nope")).toBeNull();
  });
});

describe("chat turns (createTurn)", () => {
  it("4. a turn on a Matter A conversation with matterId A succeeds", async () => {
    const { store, inA } = await seed();
    const { service } = createService({ store });
    const result = await service.createTurn({
      userId: "user-1",
      actorRole: UserRole.CLIENT,
      conversationId: inA.id,
      matterId: "matter-A",
      message: LEGAL_QUESTION,
    });
    expect(result.conversationId).toBe(inA.id);
  });

  it("5/6/7/8/13. wrong Matter, MISSING matterId (general API), general-in-Matter and foreign: 404 with no message, quota or provider call", async () => {
    const { store, inA, inB, general, foreign } = await seed();
    const completion = createCompletion();
    const { access, assertCanStartNewLegalQuestion } = spyAccess();
    const { service } = createService({ store, completion, legalQuestionAccess: access });
    const before = {
      user: store.userMessages.length,
      assistant: store.assistantMessages.length,
      usage: store.usageCount,
    };
    const attempts: { conversationId: string; matterId?: string }[] = [
      { conversationId: inA.id, matterId: "matter-B" }, // 5. Matter A conv in Matter B
      { conversationId: inA.id }, // 6/8. Matter A conv, no matterId -> never downgraded
      { conversationId: general.id, matterId: "matter-A" }, // 7. general conv in Matter A
      { conversationId: foreign.id, matterId: "matter-A" }, // 13. another user's
      { conversationId: foreign.id }, // 13. another user's, general API
      { conversationId: inB.id, matterId: "matter-A" },
    ];
    for (const attempt of attempts) {
      expect(
        await rejection(
          service.createTurn({ userId: "user-1", actorRole: UserRole.CLIENT, message: LEGAL_QUESTION, ...attempt }),
        ),
      ).toMatchObject(NOT_FOUND);
    }
    expect(store.userMessages.length).toBe(before.user);
    expect(store.assistantMessages.length).toBe(before.assistant);
    expect(store.usageCount).toBe(before.usage);
    expect(assertCanStartNewLegalQuestion).not.toHaveBeenCalled();
    expect(completion.complete).not.toHaveBeenCalled();
    // Never re-linked.
    expect(store.conversations.get(inA.id)?.matterId).toBe("matter-A");
    expect(store.conversations.get(general.id)?.matterId).toBeUndefined();
  });

  it("14. general chat still starts and continues general conversations", async () => {
    const { store, general } = await seed();
    const { service } = createService({ store });
    const fresh = await service.createTurn({ userId: "user-1", actorRole: UserRole.CLIENT, message: LEGAL_QUESTION });
    expect(store.conversations.get(fresh.conversationId)?.matterId).toBeUndefined();
    const continued = await service.createTurn({
      userId: "user-1",
      actorRole: UserRole.CLIENT,
      conversationId: general.id,
      message: LEGAL_QUESTION,
    });
    expect(continued.conversationId).toBe(general.id);
  });
});

describe("conversation history is scoped by persisted context (server-side query)", () => {
  it("10. the general history never lists Matter-bound conversations", async () => {
    const { store, general } = await seed();
    const { service } = createService({ store });
    const ids = (await service.listRecentConversations("user-1")).map((c) => c.id);
    expect(ids).toEqual([general.id]);
  });

  it("11/12. Matter A history lists only Matter A's; Matter B history only Matter B's", async () => {
    const { store, inA, inB } = await seed();
    const { service } = createService({ store });
    expect((await service.listRecentConversations("user-1", 20, "matter-A")).map((c) => c.id)).toEqual([inA.id]);
    expect((await service.listRecentConversations("user-1", 20, "matter-B")).map((c) => c.id)).toEqual([inB.id]);
  });

  it("13. never lists another user's conversations, in any context", async () => {
    const { store, foreign, foreignGeneral } = await seed();
    const { service } = createService({ store });
    const all = [
      ...(await service.listRecentConversations("user-1")),
      ...(await service.listRecentConversations("user-1", 20, "matter-A")),
    ].map((c) => c.id);
    expect(all).not.toContain(foreign.id);
    expect(all).not.toContain(foreignGeneral.id);
  });

  it("case conversation lists exclude Matter-bound conversations", async () => {
    const store = createStore();
    const plain = await store.createConversation({ userId: "user-1", title: "t", caseFileId: "case-1" });
    await store.createConversation({ userId: "user-1", title: "t", caseFileId: "case-1", matterId: "matter-A" });
    expect((await store.listOwnedCaseConversations("user-1", "case-1")).map((c) => c.id)).toEqual([plain.id]);
  });

  it("the lawyer workbench (general /legal-ai) never opens or lists a Matter conversation", async () => {
    const { store, inA, general } = await seed();
    const repository = { listByOwnerLawyerId: async () => [] } as unknown as CaseFileRepository;
    const actor = { userId: "user-1", role: UserRole.LAWYER };
    const matterView = await loadLawyerAiWorkbench(actor, { conversationId: inA.id }, { store, repository });
    expect(matterView.conversationId).toBeUndefined();
    expect(matterView.history.map((h) => h.id)).toEqual([general.id]);
    const generalView = await loadLawyerAiWorkbench(actor, { conversationId: general.id }, { store, repository });
    expect(generalView.conversationId).toBe(general.id);
  });
});

// ---------------------------------------------------------------------------
// HTTP: POST /api/ai/chat and GET /api/ai/conversations
// ---------------------------------------------------------------------------

const http = vi.hoisted(() => ({
  assertOwnedMatterForAi: vi.fn(),
  assertConversationTurnContext: vi.fn(),
  listRecentConversations: vi.fn(),
  createTurn: vi.fn(),
  consumeRateLimit: vi.fn(),
}));

vi.mock("@/application/common/session", () => ({
  lookupAuthSession: async () => ({ replaced: false, session: { user: { id: "user-1" } } }),
}));
vi.mock("@/application/common/require-actor", () => ({
  requireActor: async () => ({ userId: "user-1", role: "CLIENT" }),
}));
vi.mock("@/application/common/require-verified-email", () => ({ assertEmailVerified: async () => undefined }));
vi.mock("@/application/common/guard-lawyer-ai-http", () => ({ guardLawyerAiHttp: async () => undefined }));
vi.mock("@/application/legal-ai/resolve-guest-session", () => ({ resolveGuestSession: async () => null }));
vi.mock("@/application/use-cases/case-review", () => ({ assertOwnedCaseFileForAi: async () => undefined }));
vi.mock("@/application/use-cases/matters/matter-conversation", () => ({
  assertOwnedMatterForAi: (...args: unknown[]) => http.assertOwnedMatterForAi(...args),
}));
vi.mock("@/infrastructure/security/rate-limiter", () => ({
  consumeRateLimit: (...args: unknown[]) => http.consumeRateLimit(...args),
  LEGAL_AI_CHAT_RATE_LIMIT: { limit: 10, windowMs: 1000 },
  legalAiChatRateLimitKey: (id: string) => id,
}));
vi.mock("@/application/ai/create-legal-ai-service", () => ({
  getLegalAiService: () => ({
    assertConversationTurnContext: (...args: unknown[]) => http.assertConversationTurnContext(...args),
    listRecentConversations: (...args: unknown[]) => http.listRecentConversations(...args),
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
  http.assertOwnedMatterForAi.mockReset().mockResolvedValue(undefined);
  http.assertConversationTurnContext.mockReset().mockResolvedValue(undefined);
  http.consumeRateLimit.mockReset().mockResolvedValue({ ok: true });
  http.listRecentConversations.mockReset().mockResolvedValue([
    { id: "c1", title: "t", caseFileId: null, createdAt: new Date(0), updatedAt: new Date(0) },
  ]);
  http.createTurn.mockReset().mockResolvedValue({
    conversationId: "conv-A",
    message: { id: "m1", role: "ASSISTANT", content: "ok", citations: [] },
  });
});

describe("POST /api/ai/chat — context checked before the stream", () => {
  it("4. Matter turn: Matter access, then exact context, then createTurn", async () => {
    const { POST } = await import("@/app/api/ai/chat/route");
    const response = await POST(chat({ message: "q", conversationId: "conv-A", matterId: "matter-A" }));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await response.text();
    expect(http.assertOwnedMatterForAi).toHaveBeenCalledWith({ userId: "user-1", role: "CLIENT" }, "matter-A");
    expect(http.assertConversationTurnContext).toHaveBeenCalledWith("user-1", "conv-A", "matter-A");
    expect(http.createTurn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-A", matterId: "matter-A" }),
    );
  });

  it("8. general API continuing a conversation checks it in the GENERAL context; a Matter conversation is a plain 404", async () => {
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    http.assertConversationTurnContext.mockRejectedValueOnce(new LegalAiError("Яриа олдсонгүй.", 404));
    const { POST } = await import("@/app/api/ai/chat/route");
    const response = await POST(chat({ message: "q", conversationId: "conv-A" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Яриа олдсонгүй." });
    expect(http.assertConversationTurnContext).toHaveBeenCalledWith("user-1", "conv-A", null);
    expect(http.assertOwnedMatterForAi).not.toHaveBeenCalled();
    expect(http.createTurn).not.toHaveBeenCalled();
  });

  it("5/7. a wrong-context conversation in a Matter request is a plain 404 before createTurn", async () => {
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    http.assertConversationTurnContext.mockRejectedValueOnce(new LegalAiError("Яриа олдсонгүй.", 404));
    const { POST } = await import("@/app/api/ai/chat/route");
    const response = await POST(chat({ message: "q", conversationId: "conv-B", matterId: "matter-A" }));
    expect(response.status).toBe(404);
    expect(http.createTurn).not.toHaveBeenCalled();
  });

  it("an unowned Matter fails before any conversation lookup; a non-string conversationId is a 404", async () => {
    const { NotFoundError } = await import("@/domain/errors/domain-error");
    http.assertOwnedMatterForAi.mockRejectedValueOnce(new NotFoundError("Matter", "matter-X"));
    const { POST } = await import("@/app/api/ai/chat/route");
    expect((await POST(chat({ message: "q", conversationId: "c", matterId: "matter-X" }))).status).toBe(404);
    expect(http.assertConversationTurnContext).not.toHaveBeenCalled();
    expect((await POST(chat({ message: "q", conversationId: 42 }))).status).toBe(404);
    expect(http.createTurn).not.toHaveBeenCalled();
  });

  it("14. a brand-new general chat needs no conversation check", async () => {
    const { POST } = await import("@/app/api/ai/chat/route");
    await (await POST(chat({ message: "q" }))).text();
    expect(http.assertConversationTurnContext).not.toHaveBeenCalled();
    expect(http.createTurn).toHaveBeenCalledWith(expect.objectContaining({ matterId: undefined }));
  });
});

describe("GET /api/ai/conversations — history scoped on the server", () => {
  it("10. without matterId lists only general conversations (context null)", async () => {
    const { GET } = await import("@/app/api/ai/conversations/route");
    const response = await GET(new Request("http://localhost/api/ai/conversations"));
    expect(response.status).toBe(200);
    expect(http.listRecentConversations).toHaveBeenCalledWith("user-1", 20, null);
    expect(http.assertOwnedMatterForAi).not.toHaveBeenCalled();
  });

  it("11/12. ?matterId=A verifies access to A, then lists only A's", async () => {
    const { GET } = await import("@/app/api/ai/conversations/route");
    await GET(new Request("http://localhost/api/ai/conversations?matterId=matter-A"));
    expect(http.assertOwnedMatterForAi).toHaveBeenCalledWith({ userId: "user-1", role: "CLIENT" }, "matter-A");
    expect(http.listRecentConversations).toHaveBeenCalledWith("user-1", 20, "matter-A");
  });

  it("13. an unowned / unknown Matter is a 404 that lists nothing (no metadata discovery)", async () => {
    const { NotFoundError } = await import("@/domain/errors/domain-error");
    http.assertOwnedMatterForAi.mockRejectedValueOnce(new NotFoundError("Matter", "matter-X"));
    const { GET } = await import("@/app/api/ai/conversations/route");
    const response = await GET(new Request("http://localhost/api/ai/conversations?matterId=matter-X"));
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).not.toHaveProperty("conversations");
    expect(http.listRecentConversations).not.toHaveBeenCalled();
  });
});
