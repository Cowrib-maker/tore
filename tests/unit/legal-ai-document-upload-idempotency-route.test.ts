import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole } from "@/domain/enums";

/**
 * Both conversation-document routes pass the Idempotency-Key header to the
 * use case, and a replayed upload (nothing new attached) answers 200 with
 * Idempotent-Replayed and records NO second usage charge. Everything but
 * the route handler itself is mocked: the use case's own behavior is
 * covered in attach-conversation-document-idempotency.test.ts.
 */

const attach = vi.fn();
const recordLawyerFeatureUsage = vi.fn();
const recordCitizenFeatureUsage = vi.fn();
const assertOwnedMatterForAi = vi.fn();

vi.mock("@/application/use-cases/ai/attach-conversation-document", () => ({
  attachConversationDocumentUseCase: (...args: unknown[]) => attach(...args),
}));
vi.mock("@/application/common/require-actor", () => ({
  requireActor: vi.fn(async (roles: unknown) => ({
    userId: "user-1",
    role: Array.isArray(roles) ? UserRole.CLIENT : UserRole.LAWYER,
  })),
}));
vi.mock("@/application/common/require-verified-email", () => ({
  assertEmailVerified: vi.fn(async () => undefined),
}));
vi.mock("@/application/common/guard-lawyer-ai-http", () => ({
  guardLawyerAiHttp: vi.fn(async () => ({ usageId: "usage-l" })),
  recordLawyerFeatureUsage: (...args: unknown[]) => recordLawyerFeatureUsage(...args),
}));
vi.mock("@/application/use-cases/entitlements/assert-citizen-ai-operation", () => ({
  assertCitizenAiOperation: vi.fn(async () => ({ usageId: "usage-c" })),
  recordCitizenFeatureUsage: (...args: unknown[]) => recordCitizenFeatureUsage(...args),
}));
vi.mock("@/application/use-cases/matters/matter-conversation", () => ({
  assertOwnedMatterForAi: (...args: unknown[]) => assertOwnedMatterForAi(...args),
}));
vi.mock("@/infrastructure/security/rate-limiter", () => ({
  consumeRateLimit: vi.fn(async () => ({ ok: true })),
  LEGAL_AI_DOCUMENT_RATE_LIMIT: { limit: 100, windowMs: 1000 },
  legalAiDocumentRateLimitKey: (id: string) => `doc:${id}`,
}));
vi.mock("@/infrastructure/ai/prisma-legal-ai-store", () => ({
  PrismaLegalAiStore: vi.fn().mockImplementation(() => ({})),
}));
vi.mock("@/infrastructure/storage", () => ({ getFileStorage: () => ({}) }));
vi.mock("@/infrastructure/ai/document-text-extractor", () => ({
  getLegalAiDocumentExtractor: () => ({}),
}));
vi.mock("@/infrastructure/repositories/prisma-case-file-repository", () => ({
  caseFileRepository: {},
}));
vi.mock("@/application/use-cases/case-review/assert-access", () => ({
  requireOwnedCaseFile: vi.fn(async () => undefined),
}));
vi.mock("@/infrastructure/repositories", () => ({
  subscriptionRepository: {},
  entitlementUsageRepository: {},
  userRepository: {},
}));

function result(replayed: boolean) {
  return {
    id: "doc-1",
    conversationId: "conv-1",
    fileName: "a.txt",
    mimeType: "text/plain",
    sizeBytes: 3,
    extractStatus: "OK",
    pageCount: null,
    ...(replayed ? { replayed: true as const } : {}),
  };
}

function request(url: string, key?: string, fields: Record<string, string> = {}): Request {
  const form = new FormData();
  form.set("file", new File(["abc"], "a.txt", { type: "text/plain" }));
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request(url, {
    method: "POST",
    body: form,
    headers: key ? { "Idempotency-Key": key } : undefined,
  });
}

const KEY = "up_0123456789abcdef0123456789abcdef";

beforeEach(() => {
  attach.mockReset();
  recordLawyerFeatureUsage.mockReset();
  recordCitizenFeatureUsage.mockReset();
  assertOwnedMatterForAi.mockReset();
});

describe("POST /api/lawyer/ai/documents — idempotency", () => {
  it("passes the Idempotency-Key header to the use case and charges a first upload once (201)", async () => {
    attach.mockResolvedValue(result(false));
    const { POST } = await import("@/app/api/lawyer/ai/documents/route");

    const response = await POST(request("http://localhost/api/lawyer/ai/documents", KEY));

    expect(response.status).toBe(201);
    expect(attach.mock.calls[0]![0]).toMatchObject({ idempotencyKey: KEY, userId: "user-1" });
    expect(recordLawyerFeatureUsage).toHaveBeenCalledTimes(1);
    expect(response.headers.get("Idempotent-Replayed")).toBeNull();
  });

  it("answers a replay with 200 + Idempotent-Replayed and records no second usage", async () => {
    attach.mockResolvedValue(result(true));
    const { POST } = await import("@/app/api/lawyer/ai/documents/route");

    const response = await POST(request("http://localhost/api/lawyer/ai/documents", KEY));

    expect(response.status).toBe(200);
    expect(response.headers.get("Idempotent-Replayed")).toBe("true");
    expect(recordLawyerFeatureUsage).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ id: "doc-1", conversationId: "conv-1" });
  });

  it("without the header the use case gets no key (previous behavior)", async () => {
    attach.mockResolvedValue(result(false));
    const { POST } = await import("@/app/api/lawyer/ai/documents/route");

    await POST(request("http://localhost/api/lawyer/ai/documents"));

    expect(attach.mock.calls[0]![0]).toMatchObject({ idempotencyKey: undefined });
  });

  it("maps an idempotency conflict to 409", async () => {
    const { DomainError } = await import("@/domain/errors/domain-error");
    attach.mockRejectedValue(new DomainError("conflict", "IDEMPOTENCY_KEY_CONFLICT", 409));
    const { POST } = await import("@/app/api/lawyer/ai/documents/route");

    const response = await POST(request("http://localhost/api/lawyer/ai/documents", KEY));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(recordLawyerFeatureUsage).not.toHaveBeenCalled();
  });
});

describe("POST /api/ai/documents — idempotency", () => {
  it("passes the key and records citizen usage only for a new attachment", async () => {
    const { POST } = await import("@/app/api/ai/documents/route");

    attach.mockResolvedValueOnce(result(false));
    const first = await POST(request("http://localhost/api/ai/documents", KEY));
    attach.mockResolvedValueOnce(result(true));
    const replay = await POST(request("http://localhost/api/ai/documents", KEY));

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(attach.mock.calls.map((c) => (c[0] as { idempotencyKey?: string }).idempotencyKey)).toEqual([KEY, KEY]);
    expect(recordCitizenFeatureUsage).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/ai/documents — Matter context + idempotency", () => {
  it("passes matterId and an assertMatterAccess bound to the authenticated actor", async () => {
    attach.mockResolvedValue(result(false));
    assertOwnedMatterForAi.mockResolvedValue(undefined);
    const { POST } = await import("@/app/api/ai/documents/route");

    const response = await POST(request("http://localhost/api/ai/documents", KEY, { matterId: " matter-A " }));

    expect(response.status).toBe(201);
    const [input, deps] = attach.mock.calls[0]! as [
      { matterId?: string; idempotencyKey?: string },
      { assertMatterAccess?: (id: string) => Promise<void> },
    ];
    expect(input).toMatchObject({ matterId: "matter-A", idempotencyKey: KEY });
    await deps.assertMatterAccess!("matter-A");
    expect(assertOwnedMatterForAi).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "matter-A",
    );
  });

  it("a blank matterId is no Matter context (general upload, as before)", async () => {
    attach.mockResolvedValue(result(false));
    const { POST } = await import("@/app/api/ai/documents/route");

    await POST(request("http://localhost/api/ai/documents", undefined, { matterId: "  " }));

    expect((attach.mock.calls[0]![0] as { matterId?: string }).matterId).toBeUndefined();
  });

  it("a Matter replay answers 200 + Idempotent-Replayed and records no second usage", async () => {
    attach.mockResolvedValue(result(true));
    const { POST } = await import("@/app/api/ai/documents/route");

    const response = await POST(request("http://localhost/api/ai/documents", KEY, { matterId: "matter-A" }));

    expect(response.status).toBe(200);
    expect(response.headers.get("Idempotent-Replayed")).toBe("true");
    expect(recordCitizenFeatureUsage).not.toHaveBeenCalled();
  });

  it.each([
    ["unauthorized Matter", 404, "NOT_FOUND"],
    ["Case + Matter", 400, "CONVERSATION_CONTEXT_CONFLICT"],
    ["key reused in another Matter", 409, "IDEMPOTENCY_KEY_CONFLICT"],
  ] as const)("%s maps to %i with no usage and no Idempotent-Replayed header", async (_label, status, code) => {
    const { DomainError, NotFoundError } = await import("@/domain/errors/domain-error");
    const { LegalAiError } = await import("@/application/ai/legal-ai.errors");
    attach.mockRejectedValue(
      code === "NOT_FOUND"
        ? new NotFoundError("Matter", "matter-x")
        : code === "CONVERSATION_CONTEXT_CONFLICT"
          ? new LegalAiError("conflict", 400, code)
          : new DomainError("conflict", code, 409),
    );
    const { POST } = await import("@/app/api/ai/documents/route");

    const response = await POST(request("http://localhost/api/ai/documents", KEY, { matterId: "matter-x" }));

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.get("Idempotent-Replayed")).toBeNull();
    expect(recordCitizenFeatureUsage).not.toHaveBeenCalled();
  });
});
