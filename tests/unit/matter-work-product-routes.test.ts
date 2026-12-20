import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MatterWorkProductWithVersion } from "@/domain/entities/matter-work-product";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "@/domain/errors/domain-error";

const requireActor = vi.fn();
const assertEmailVerified = vi.fn();
const consumeRateLimit = vi.fn();
const save = vi.fn();
const list = vi.fn();
const get = vi.fn();
const update = vi.fn();

vi.mock("@/application/common/require-actor", () => ({
  requireActor: () => requireActor(),
}));
vi.mock("@/application/common/require-verified-email", () => ({
  assertEmailVerified: (...args: unknown[]) => assertEmailVerified(...args),
}));
vi.mock("@/infrastructure/security/rate-limiter", () => ({
  consumeRateLimit: (...args: unknown[]) => consumeRateLimit(...args),
}));
vi.mock("@/application/use-cases/matters/matter-work-products", () => ({
  saveMatterWorkProductForActor: (...args: unknown[]) => save(...args),
  listMatterWorkProductsForActor: (...args: unknown[]) => list(...args),
  getMatterWorkProductForActor: (...args: unknown[]) => get(...args),
  updateMatterWorkProductForActor: (...args: unknown[]) => update(...args),
}));

import { GET as LIST, POST } from "@/app/api/matters/[matterId]/work-products/route";
import { GET, PATCH } from "@/app/api/matters/[matterId]/work-products/[workProductId]/route";

const actor = { userId: "u1", role: "LAWYER" };
const collectionCtx = { params: Promise.resolve({ matterId: "m1" }) };
const itemCtx = { params: Promise.resolve({ matterId: "m1", workProductId: "wp1" }) };
const NOW = new Date("2026-11-29T00:00:00.000Z");

const row: MatterWorkProductWithVersion = {
  id: "wp1",
  matterId: "m1",
  kind: "RESEARCH_MEMO",
  title: "Судалгаа",
  status: "DRAFT",
  sourceConversationId: "c1",
  sourceMessageId: "msg1",
  createdByUserId: "u1",
  reviewedByUserId: null,
  reviewedAt: null,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  latestVersion: {
    id: "v1",
    versionNumber: 1,
    content: "Дүгнэлт",
    citations: [],
    provider: "CLAUDE",
    model: "m",
    createdByUserId: "u1",
    createdAt: NOW,
  },
};

function json(method: string, body: unknown) {
  return new Request("http://localhost/api/matters/m1/work-products", {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  requireActor.mockReset().mockResolvedValue(actor);
  assertEmailVerified.mockReset().mockResolvedValue(undefined);
  consumeRateLimit.mockReset().mockResolvedValue({ ok: true });
  save.mockReset();
  list.mockReset();
  get.mockReset();
  update.mockReset();
});

describe("POST /api/matters/[matterId]/work-products", () => {
  it("passes only sourceMessageId/kind/title to the use case — client content is dropped", async () => {
    save.mockResolvedValue({ created: true, workProduct: row });
    const response = await POST(
      json("POST", {
        sourceMessageId: "msg1",
        kind: "RESEARCH_MEMO",
        title: "T",
        content: "FORGED",
        citations: [{ title: "FORGED" }],
        matterId: "other",
      }),
      collectionCtx,
    );
    expect(response.status).toBe(201);
    expect(save).toHaveBeenCalledWith(actor, {
      matterId: "m1",
      sourceMessageId: "msg1",
      kind: "RESEARCH_MEMO",
      title: "T",
    });
    const body = await response.json();
    expect(body.created).toBe(true);
    expect(body.workProduct).toMatchObject({ id: "wp1", status: "DRAFT", content: "Дүгнэлт" });
    expect(body.workProduct.allowedTransitions).toEqual(["REVIEWED", "ARCHIVED"]);
    // Attribution ids are never echoed to the client.
    expect(JSON.stringify(body)).not.toContain("createdByUserId");
  });

  it("returns 200 with the existing work product for a duplicate save", async () => {
    save.mockResolvedValue({ created: false, workProduct: row });
    const response = await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx);
    expect(response.status).toBe(200);
    expect((await response.json()).created).toBe(false);
  });

  it("requires auth, a verified email and the rate limit before reading the body", async () => {
    requireActor.mockRejectedValueOnce(new UnauthorizedError());
    expect((await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx)).status).toBe(401);

    consumeRateLimit.mockResolvedValueOnce({ ok: false, retryAfterSeconds: 5 });
    const limited = await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx);
    expect(limited.status).toBe(429);
    expect(assertEmailVerified).toHaveBeenCalledWith("u1");
    expect(consumeRateLimit.mock.calls[0]![0]).toBe("matter-work-product-write:u1");
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects malformed or non-object JSON with 400", async () => {
    expect((await POST(json("POST", "{not json"), collectionCtx)).status).toBe(400);
    expect((await POST(json("POST", ["msg1"]), collectionCtx)).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it("maps Forbidden and NotFound to the same 404 and validation to 400", async () => {
    save.mockRejectedValueOnce(new ForbiddenError("x"));
    const forbidden = await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx);
    save.mockRejectedValueOnce(new NotFoundError("AIMessage", "msg1"));
    const missing = await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx);
    expect(forbidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await forbidden.json()).toEqual(await missing.json());

    save.mockRejectedValueOnce(new ValidationError("bad"));
    expect((await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx)).status).toBe(400);
  });

  it("hides unexpected errors behind a generic 500", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    save.mockRejectedValueOnce(new Error("db password=secret"));
    const response = await POST(json("POST", { sourceMessageId: "msg1" }), collectionCtx);
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret");
    spy.mockRestore();
  });
});

describe("GET list / item", () => {
  it("lists summaries for the Matter", async () => {
    list.mockResolvedValue([{ ...row, citationCount: 0, excerpt: "Дүгнэлт" }]);
    const response = await LIST(new Request("http://localhost"), collectionCtx);
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(actor, "m1");
    const body = await response.json();
    expect(body.workProducts[0]).toEqual({
      id: "wp1",
      kind: "RESEARCH_MEMO",
      title: "Судалгаа",
      status: "DRAFT",
      excerpt: "Дүгнэлт",
      citationCount: 0,
      createdAt: NOW.toISOString(),
      reviewedAt: null,
    });
  });

  it("gets one work product and 404s a foreign one", async () => {
    get.mockResolvedValueOnce(row);
    expect((await GET(new Request("http://localhost"), itemCtx)).status).toBe(200);
    expect(get).toHaveBeenCalledWith(actor, "m1", "wp1");
    get.mockRejectedValueOnce(new ForbiddenError("x"));
    expect((await GET(new Request("http://localhost"), itemCtx)).status).toBe(404);
  });
});

describe("PATCH /api/matters/[matterId]/work-products/[workProductId]", () => {
  it("forwards only title and status", async () => {
    update.mockResolvedValue({ ...row, status: "REVIEWED", reviewedAt: NOW });
    const response = await PATCH(
      json("PATCH", { status: "REVIEWED", title: "T", content: "FORGED", reviewedByUserId: "x" }),
      itemCtx,
    );
    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(actor, "m1", "wp1", { title: "T", status: "REVIEWED" });
    expect((await response.json()).workProduct.allowedTransitions).toEqual(["DRAFT", "ARCHIVED"]);
  });

  it("returns 409 for a disallowed transition and enforces auth + rate limit", async () => {
    update.mockRejectedValueOnce(new ConflictError("no"));
    expect((await PATCH(json("PATCH", { status: "REVIEWED" }), itemCtx)).status).toBe(409);

    consumeRateLimit.mockResolvedValueOnce({ ok: false, retryAfterSeconds: 3 });
    expect((await PATCH(json("PATCH", { status: "REVIEWED" }), itemCtx)).status).toBe(429);
    expect(assertEmailVerified).toHaveBeenCalled();
  });
});
