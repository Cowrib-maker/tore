import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachConversationDocumentDeps } from "@/application/use-cases/ai/attach-conversation-document";
import { NotFoundError } from "@/domain/errors/domain-error";

const requireActor = vi.fn();
const attach = vi.fn();
const assertOwnedMatterForAi = vi.fn();

vi.mock("@/application/common/require-actor", () => ({
  requireActor: () => requireActor(),
}));
vi.mock("@/application/common/require-verified-email", () => ({
  assertEmailVerified: async () => undefined,
}));
vi.mock("@/infrastructure/security/rate-limiter", () => ({
  consumeRateLimit: async () => ({ ok: true }),
  LEGAL_AI_DOCUMENT_RATE_LIMIT: { limit: 10, windowMs: 1000 },
  legalAiDocumentRateLimitKey: (id: string) => id,
}));
vi.mock("@/application/use-cases/entitlements/assert-citizen-ai-operation", () => ({
  assertCitizenAiOperation: async () => ({ usageId: "usage-1" }),
  recordCitizenFeatureUsage: async () => undefined,
}));
vi.mock("@/application/use-cases/ai/attach-conversation-document", () => ({
  attachConversationDocumentUseCase: (...args: unknown[]) => attach(...args),
}));
vi.mock("@/application/use-cases/matters/matter-conversation", () => ({
  assertOwnedMatterForAi: (...args: unknown[]) => assertOwnedMatterForAi(...args),
}));
vi.mock("@/infrastructure/repositories", () => ({
  entitlementUsageRepository: {},
  subscriptionRepository: {},
  userRepository: {},
}));
vi.mock("@/infrastructure/ai/prisma-legal-ai-store", () => ({
  PrismaLegalAiStore: class {},
}));
vi.mock("@/infrastructure/storage", () => ({ getFileStorage: () => ({}) }));
vi.mock("@/infrastructure/ai/document-text-extractor", () => ({
  getLegalAiDocumentExtractor: () => ({}),
}));

import { POST } from "@/app/api/ai/documents/route";

const actor = { userId: "u1", role: "CLIENT" };

function upload(fields: Record<string, string>) {
  const form = new FormData();
  form.append("file", new File(["hello"], "a.txt", { type: "text/plain" }));
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return new Request("http://localhost/api/ai/documents", { method: "POST", body: form });
}

const okResult = {
  id: "doc-1",
  conversationId: "conv-new",
  fileName: "a.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  extractStatus: "OK",
  pageCount: null,
};

beforeEach(() => {
  requireActor.mockReset().mockResolvedValue(actor);
  attach.mockReset().mockResolvedValue(okResult);
  assertOwnedMatterForAi.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/ai/documents — matter-scoped first upload", () => {
  it("passes matterId for a new conversation and wires the actor's ownership check", async () => {
    const response = await POST(upload({ matterId: " matter-1 " }));
    expect(response.status).toBe(201);
    expect((await response.json()).conversationId).toBe("conv-new");

    const [input, deps] = attach.mock.calls[0]! as [
      { matterId?: string; conversationId?: string },
      AttachConversationDocumentDeps,
    ];
    expect(input.matterId).toBe("matter-1");
    expect(input.conversationId).toBeUndefined();
    await deps.assertMatterAccess!("matter-1");
    expect(assertOwnedMatterForAi).toHaveBeenCalledWith(actor, "matter-1");
  });

  it("keeps matterId with an existing conversationId so the use case enforces the Matter binding", async () => {
    await POST(upload({ conversationId: "conv-1", matterId: "matter-1" }));
    const [input, deps] = attach.mock.calls[0]! as [
      { matterId?: string; conversationId?: string },
      AttachConversationDocumentDeps,
    ];
    expect(input.conversationId).toBe("conv-1");
    expect(input.matterId).toBe("matter-1");
    await deps.assertMatterAccess!("matter-1");
    expect(assertOwnedMatterForAi).toHaveBeenCalledWith(actor, "matter-1");
  });

  it("returns the same 404 for a cross-Matter or general conversation (binding rejected in the use case)", async () => {
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    attach.mockRejectedValueOnce(new LegalAiError("Яриа олдсонгүй.", 404));
    const response = await POST(upload({ conversationId: "conv-other-matter", matterId: "matter-1" }));
    expect(response.status).toBe(404);
  });

  it("returns 404 for a foreign matterId (assertOwnedMatterForAi reports unowned as not found), without leaking existence", async () => {
    attach.mockRejectedValueOnce(new NotFoundError("Matter", "matter-other"));
    const response = await POST(upload({ matterId: "matter-other" }));
    expect(response.status).toBe(404);
  });

  it("leaves plain uploads unchanged (no matterId)", async () => {
    await POST(upload({}));
    const [input] = attach.mock.calls[0]! as [{ matterId?: string }];
    expect(input.matterId).toBeUndefined();
  });
});
