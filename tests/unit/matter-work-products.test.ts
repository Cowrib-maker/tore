import { describe, expect, it, vi } from "vitest";

import {
  getMatterWorkProductForActor,
  listMatterWorkProductsForActor,
  saveMatterWorkProductForActor,
  snapshotCitations,
  updateMatterWorkProductForActor,
  type MatterWorkProductDeps,
} from "@/application/use-cases/matters/matter-work-products";
import type { Matter } from "@/domain/entities/matter";
import type {
  CreateMatterWorkProductInput,
  MatterWorkProductSourceMessage,
  MatterWorkProductStatus,
  MatterWorkProductWithVersion,
  UpdateMatterWorkProductPatch,
} from "@/domain/entities/matter-work-product";
import { UserRole } from "@/domain/enums";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/domain/errors/domain-error";
import type { MatterRepository } from "@/domain/repositories/matter-repository";
import type { MatterWorkProductRepository } from "@/domain/repositories/matter-work-product-repository";

const owner = { userId: "user-1", role: UserRole.LAWYER };
const attacker = { userId: "user-2", role: UserRole.LAWYER };
const NOW = new Date("2026-11-29T10:00:00.000Z");

function matter(id: string, ownerId: string): Matter {
  return {
    id,
    ownerId,
    title: "Гэрээний маргаан",
    type: "CONTRACT",
    description: null,
    status: "ACTIVE",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function matterRepo(rows: Matter[]): MatterRepository {
  const map = new Map(rows.map((row) => [row.id, row]));
  return {
    create: vi.fn(),
    findById: async (id: string) => map.get(id) ?? null,
    listByOwnerId: vi.fn(),
    update: vi.fn(),
    countConversationsByMatterIds: vi.fn(),
  } as unknown as MatterRepository;
}

function source(overrides: Partial<MatterWorkProductSourceMessage> = {}): MatterWorkProductSourceMessage {
  return {
    messageId: "msg-1",
    role: "ASSISTANT",
    content: "  Иргэний хуулийн 227 дугаар зүйлд заасны дагуу...  ",
    provider: "CLAUDE",
    model: "claude-test",
    createdAt: NOW,
    conversationId: "conv-1",
    conversationUserId: owner.userId,
    conversationMatterId: "matter-1",
    precedingUserMessage: "Гэрээг цуцлах   үндэслэл юу вэ?",
    citations: [
      {
        id: "cit-1",
        title: "<b>Иргэний хууль</b>",
        sourceType: "legal-source",
        sourceUrl: "https://legalinfo.mn/law/1",
        reference: "art-227/p-1 | doc-internal | ver-internal | node-internal",
        excerpt: "<p>Гэрээ цуцлах эрх...</p>",
      },
    ],
    ...overrides,
  };
}

/** In-memory repository mirroring the Prisma one's contract, including the
 * (matterId, sourceMessageId) unique constraint. */
function workProductRepo(messages: MatterWorkProductSourceMessage[]) {
  const rows = new Map<string, MatterWorkProductWithVersion>();
  let seq = 0;
  const repo: MatterWorkProductRepository & {
    rows: typeof rows;
    createCalls: CreateMatterWorkProductInput[];
    updateCalls: UpdateMatterWorkProductPatch[];
  } = {
    rows,
    createCalls: [],
    updateCalls: [],
    async findSourceMessage(id) {
      return messages.find((message) => message.messageId === id) ?? null;
    },
    async findByMatterAndSourceMessage(matterId, sourceMessageId) {
      return (
        [...rows.values()].find(
          (row) => row.matterId === matterId && row.sourceMessageId === sourceMessageId,
        ) ?? null
      );
    },
    async createWithFirstVersion(input) {
      repo.createCalls.push(input);
      if (await repo.findByMatterAndSourceMessage(input.matterId, input.sourceMessageId)) {
        throw new ConflictError("duplicate");
      }
      seq += 1;
      const row: MatterWorkProductWithVersion = {
        id: `wp-${seq}`,
        matterId: input.matterId,
        kind: input.kind,
        title: input.title,
        status: "DRAFT",
        sourceConversationId: input.sourceConversationId,
        sourceMessageId: input.sourceMessageId,
        createdByUserId: input.createdByUserId,
        reviewedByUserId: null,
        reviewedAt: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        latestVersion: {
          id: `wpv-${seq}`,
          versionNumber: 1,
          content: input.content,
          citations: input.citations,
          provider: input.provider,
          model: input.model,
          createdByUserId: input.createdByUserId,
          createdAt: NOW,
        },
      };
      rows.set(row.id, row);
      return row;
    },
    async listByMatterId(matterId) {
      return [...rows.values()]
        .filter((row) => row.matterId === matterId)
        .map((row) => ({
          ...row,
          citationCount: row.latestVersion.citations.length,
          excerpt: row.latestVersion.content,
        }));
    },
    async findInMatter(matterId, workProductId) {
      const row = rows.get(workProductId);
      return row && row.matterId === matterId ? row : null;
    },
    async update(workProductId, patch) {
      repo.updateCalls.push(patch);
      const existing = rows.get(workProductId)!;
      const updated = { ...existing, ...patch } as MatterWorkProductWithVersion;
      rows.set(workProductId, updated);
      return updated;
    },
  };
  return repo;
}

function deps(
  messages: MatterWorkProductSourceMessage[] = [source()],
  matters: Matter[] = [matter("matter-1", owner.userId), matter("matter-2", owner.userId)],
) {
  const workProductRepository = workProductRepo(messages);
  const value: MatterWorkProductDeps = {
    matterRepository: matterRepo(matters),
    workProductRepository,
    now: () => NOW,
  };
  return { deps: value, repo: workProductRepository };
}

describe("saveMatterWorkProductForActor", () => {
  it("copies content and citations from the stored message, never from input", async () => {
    const { deps: d, repo } = deps();
    const result = await saveMatterWorkProductForActor(
      owner,
      {
        matterId: "matter-1",
        sourceMessageId: "msg-1",
        kind: "RESEARCH_MEMO",
        // Extra fields a malicious client might send are not part of the
        // input contract at all; prove they cannot leak through a cast.
        ...({ content: "FORGED", citations: [{ title: "FORGED" }] } as object),
      },
      d,
    );

    expect(result.created).toBe(true);
    expect(repo.createCalls).toHaveLength(1);
    const created = repo.createCalls[0]!;
    expect(created.content).toBe("Иргэний хуулийн 227 дугаар зүйлд заасны дагуу...");
    expect(created.kind).toBe("RESEARCH_MEMO");
    expect(created.sourceConversationId).toBe("conv-1");
    expect(created.createdByUserId).toBe(owner.userId);
    expect(created.provider).toBe("CLAUDE");
    expect(created.model).toBe("claude-test");
    expect(JSON.stringify(created)).not.toContain("FORGED");
    expect(created.citations).toEqual([
      {
        citationType: "VERIFIED_LEGAL_SOURCE",
        sourceType: "legal-source",
        title: "Иргэний хууль",
        article: "227",
        paragraph: "1",
        sourceUrl: "https://legalinfo.mn/law/1",
        excerpt: "Гэрээ цуцлах эрх...",
      },
    ]);
    expect(result.workProduct.status).toBe("DRAFT");
  });

  it("derives a default title from the preceding question and accepts a custom one", async () => {
    const first = deps();
    const a = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      first.deps,
    );
    expect(a.workProduct.title).toBe("Гэрээг цуцлах үндэслэл юу вэ?");
    expect(a.workProduct.kind).toBe("AI_ANSWER");

    const second = deps();
    const b = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1", title: "  Цуцлалтын   судалгаа " },
      second.deps,
    );
    expect(b.workProduct.title).toBe("Цуцлалтын судалгаа");

    const third = deps([source({ precedingUserMessage: null })]);
    const c = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      third.deps,
    );
    expect(c.workProduct.title).toBe("AI дүгнэлт");
  });

  it("is idempotent: the same message saved twice returns the existing work product", async () => {
    const { deps: d, repo } = deps();
    const first = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      d,
    );
    const second = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      d,
    );
    expect(second.created).toBe(false);
    expect(second.workProduct.id).toBe(first.workProduct.id);
    expect(repo.createCalls).toHaveLength(1);
    expect(repo.rows.size).toBe(1);
  });

  it("resolves a concurrent duplicate (unique-constraint conflict) to the existing row", async () => {
    const { deps: d, repo } = deps();
    const winner = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      d,
    );
    // Simulate the race: the pre-check misses, the insert then conflicts.
    const realFind = repo.findByMatterAndSourceMessage.bind(repo);
    let calls = 0;
    repo.findByMatterAndSourceMessage = async (...args) => {
      calls += 1;
      return calls === 1 ? null : realFind(...args);
    };
    const loser = await saveMatterWorkProductForActor(
      owner,
      { matterId: "matter-1", sourceMessageId: "msg-1" },
      d,
    );
    expect(loser).toEqual({ created: false, workProduct: winner.workProduct });
    expect(repo.rows.size).toBe(1);
  });

  it("rejects a non-owner (Forbidden) and a missing Matter (NotFound) before reading the message", async () => {
    const { deps: d, repo } = deps();
    const findSource = vi.spyOn(repo, "findSourceMessage");
    await expect(
      saveMatterWorkProductForActor(attacker, { matterId: "matter-1", sourceMessageId: "msg-1" }, d),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "missing", sourceMessageId: "msg-1" }, d),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(findSource).not.toHaveBeenCalled();
  });

  it("rejects a message from another Matter's conversation exactly like a missing one", async () => {
    const { deps: d, repo } = deps([source({ conversationMatterId: "matter-2" })]);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "msg-1" }, d),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "nope" }, d),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.createCalls).toHaveLength(0);
  });

  it("rejects a message with no Matter link and one from another user's conversation", async () => {
    const unlinked = deps([source({ conversationMatterId: null })]);
    await expect(
      saveMatterWorkProductForActor(
        owner,
        { matterId: "matter-1", sourceMessageId: "msg-1" },
        unlinked.deps,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);

    const foreign = deps([source({ conversationUserId: attacker.userId })]);
    await expect(
      saveMatterWorkProductForActor(
        owner,
        { matterId: "matter-1", sourceMessageId: "msg-1" },
        foreign.deps,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("only saves AI (ASSISTANT) messages with content", async () => {
    const user = deps([source({ role: "USER" })]);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "msg-1" }, user.deps),
    ).rejects.toBeInstanceOf(ValidationError);

    const system = deps([source({ role: "SYSTEM" })]);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "msg-1" }, system.deps),
    ).rejects.toBeInstanceOf(ValidationError);

    const empty = deps([source({ content: "   " })]);
    await expect(
      saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "msg-1" }, empty.deps),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("validates the message id, kind and title", async () => {
    const { deps: d } = deps();
    for (const sourceMessageId of [undefined, "", 42, "x".repeat(65)]) {
      await expect(
        saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId }, d),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(
      saveMatterWorkProductForActor(
        owner,
        { matterId: "matter-1", sourceMessageId: "msg-1", kind: "CONTRACT_REVIEW" },
        d,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    for (const title of ["   ", "x".repeat(201), 7]) {
      await expect(
        saveMatterWorkProductForActor(owner, { matterId: "matter-1", sourceMessageId: "msg-1", title }, d),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });
});

describe("snapshotCitations", () => {
  it("never keeps the raw reference (engine document/version/node ids) or row ids", () => {
    const snapshot = snapshotCitations(source().citations);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("doc-internal");
    expect(serialized).not.toContain("node-internal");
    expect(serialized).not.toContain("cit-1");
    expect(serialized).not.toContain("<");
  });

  it("caps very long excerpts", () => {
    const [citation] = snapshotCitations([
      { ...source().citations[0]!, excerpt: "а".repeat(5000) },
    ]);
    expect(citation!.excerpt!.length).toBeLessThanOrEqual(1501);
  });
});

async function savedDraft() {
  const ctx = deps();
  const { workProduct } = await saveMatterWorkProductForActor(
    owner,
    { matterId: "matter-1", sourceMessageId: "msg-1" },
    ctx.deps,
  );
  return { ...ctx, id: workProduct.id };
}

async function moveTo(
  ctx: Awaited<ReturnType<typeof savedDraft>>,
  status: MatterWorkProductStatus,
) {
  return updateMatterWorkProductForActor(owner, "matter-1", ctx.id, { status }, ctx.deps);
}

describe("updateMatterWorkProductForActor", () => {
  it("marks reviewed with reviewer and time, and back to draft clears them", async () => {
    const ctx = await savedDraft();
    const reviewed = await moveTo(ctx, "REVIEWED");
    expect(reviewed.status).toBe("REVIEWED");
    expect(reviewed.reviewedByUserId).toBe(owner.userId);
    expect(reviewed.reviewedAt).toEqual(NOW);
    expect(reviewed.archivedAt).toBeNull();

    const reopened = await moveTo(ctx, "DRAFT");
    expect(reopened.status).toBe("DRAFT");
    expect(reopened.reviewedByUserId).toBeNull();
    expect(reopened.reviewedAt).toBeNull();
  });

  it("archives, blocks rename while archived, and restores to DRAFT (never straight to REVIEWED)", async () => {
    const ctx = await savedDraft();
    await moveTo(ctx, "REVIEWED");
    const archived = await moveTo(ctx, "ARCHIVED");
    expect(archived.status).toBe("ARCHIVED");
    expect(archived.archivedAt).toEqual(NOW);

    await expect(
      updateMatterWorkProductForActor(owner, "matter-1", ctx.id, { title: "Шинэ" }, ctx.deps),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(moveTo(ctx, "REVIEWED")).rejects.toBeInstanceOf(ConflictError);

    const restored = await moveTo(ctx, "DRAFT");
    expect(restored.status).toBe("DRAFT");
    expect(restored.archivedAt).toBeNull();
    expect(restored.reviewedAt).toBeNull();
  });

  it("rejects same-status updates instead of re-stamping review time", async () => {
    const ctx = await savedDraft();
    await expect(moveTo(ctx, "DRAFT")).rejects.toBeInstanceOf(ConflictError);
    await moveTo(ctx, "REVIEWED");
    const updatesBefore = ctx.repo.updateCalls.length;
    await expect(moveTo(ctx, "REVIEWED")).rejects.toBeInstanceOf(ConflictError);
    expect(ctx.repo.updateCalls.length).toBe(updatesBefore);
  });

  it("renames a draft or reviewed work product with a normalized title", async () => {
    const ctx = await savedDraft();
    const renamed = await updateMatterWorkProductForActor(
      owner,
      "matter-1",
      ctx.id,
      { title: "  Гэрээ   цуцлах " },
      ctx.deps,
    );
    expect(renamed.title).toBe("Гэрээ цуцлах");
    expect(ctx.repo.updateCalls.at(-1)).toEqual({ title: "Гэрээ цуцлах" });
  });

  it("never touches content or citations, whatever the input carries", async () => {
    const ctx = await savedDraft();
    await updateMatterWorkProductForActor(
      owner,
      "matter-1",
      ctx.id,
      { title: "Шинэ", ...({ content: "FORGED", citations: [] } as object) },
      ctx.deps,
    );
    expect(JSON.stringify(ctx.repo.updateCalls)).not.toContain("FORGED");
    expect(ctx.repo.rows.get(ctx.id)!.latestVersion.content).not.toContain("FORGED");
  });

  it("rejects empty patches, unknown statuses and bad titles", async () => {
    const ctx = await savedDraft();
    for (const input of [{}, { status: "APPROVED" }, { title: "" }, { title: "x".repeat(201) }]) {
      await expect(
        updateMatterWorkProductForActor(owner, "matter-1", ctx.id, input, ctx.deps),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });

  it("scopes by Matter and ownership: another Matter's id, a non-owner and a missing id all fail", async () => {
    const ctx = await savedDraft();
    await expect(
      updateMatterWorkProductForActor(owner, "matter-2", ctx.id, { status: "REVIEWED" }, ctx.deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      updateMatterWorkProductForActor(attacker, "matter-1", ctx.id, { status: "REVIEWED" }, ctx.deps),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      updateMatterWorkProductForActor(owner, "matter-1", "wp-missing", { status: "REVIEWED" }, ctx.deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(ctx.repo.updateCalls).toHaveLength(0);
  });
});

describe("list / get", () => {
  it("lists only the requested Matter's work products, for its owner only", async () => {
    const ctx = await savedDraft();
    expect(await listMatterWorkProductsForActor(owner, "matter-1", ctx.deps)).toHaveLength(1);
    expect(await listMatterWorkProductsForActor(owner, "matter-2", ctx.deps)).toHaveLength(0);
    await expect(
      listMatterWorkProductsForActor(attacker, "matter-1", ctx.deps),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("gets a work product only through its own Matter", async () => {
    const ctx = await savedDraft();
    const row = await getMatterWorkProductForActor(owner, "matter-1", ctx.id, ctx.deps);
    expect(row.id).toBe(ctx.id);
    await expect(
      getMatterWorkProductForActor(owner, "matter-2", ctx.id, ctx.deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      getMatterWorkProductForActor(attacker, "matter-1", ctx.id, ctx.deps),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
