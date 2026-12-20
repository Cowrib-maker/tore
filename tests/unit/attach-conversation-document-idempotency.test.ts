import { describe, expect, it } from "vitest";

import type {
  LegalAiConversationDocumentMeta,
  LegalAiOwnedDocumentByKey,
  LegalAiStore,
} from "@/application/ai/legal-ai.types";
import {
  attachConversationDocumentUseCase,
  normalizeUploadIdempotencyKey,
  type AttachConversationDocumentInput,
} from "@/application/use-cases/ai/attach-conversation-document";
import { NotFoundError } from "@/domain/errors/domain-error";
import type { FileStorage } from "@/domain/ports/file-storage";
import type { LegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";
import { buildObjectKey } from "@/infrastructure/storage/object-key";

/**
 * Server-side upload idempotency (Idempotency-Key).
 *
 * Root cause: every POST to the conversation-document endpoints attached a
 * NEW document. A client retry after a lost response (timeout, dropped
 * connection) therefore attached the same file twice.
 *
 * Fix, without a migration: with a key, the storage object id is derived
 * from (user, key, SHA-256 of the bytes), so a repeat maps to the same
 * storage key, and ai_conversation_documents.storage_key is already UNIQUE.
 * The fakes below enforce that same uniqueness, and the storage fake uses
 * the REAL buildObjectKey, so the key derivation is exercised end to end.
 */

type ConversationRow = {
  id: string;
  userId: string;
  caseFileId: string | null;
  matterId: string | null;
};
type DocumentRow = LegalAiConversationDocumentMeta & {
  conversationId: string;
  userId: string;
  storageKey: string;
};

class UniqueViolation extends Error {
  readonly code = "P2002";
}

function createWorld() {
  const conversations = new Map<string, ConversationRow>();
  const documents: DocumentRow[] = [];
  const objects = new Map<string, Uint8Array>();
  const uploads: string[] = [];
  const deletedObjects: string[] = [];
  /** Real call order of access checks, lookups, extraction, storage and inserts. */
  const events: string[] = [];
  const ownedMatters = new Set(["matter-A", "matter-B"]);
  const matterChecks: string[] = [];
  let seq = 0;

  // Yields to the event loop so two concurrent requests genuinely
  // interleave at every store/storage call (as they do against a real DB).
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const store = {
    async findOwnedConversation(id: string, userId: string) {
      events.push("find-conversation");
      await tick();
      const row = conversations.get(id);
      if (!row || row.userId !== userId) return null;
      return {
        id: row.id,
        questionStatus: "NEW" as never,
        billedQuestionCount: 0,
        caseFileId: row.caseFileId,
        matterId: row.matterId,
      };
    },
    async createConversation(input: { userId?: string; caseFileId?: string; matterId?: string }) {
      await tick();
      const id = `conv-${++seq}`;
      conversations.set(id, {
        id,
        userId: input.userId ?? "guest",
        caseFileId: input.caseFileId ?? null,
        matterId: input.matterId ?? null,
      });
      return { id, questionStatus: "NEW" as never, billedQuestionCount: 0 };
    },
    async findDocumentByStorageKey(storageKey: string) {
      const row = documents.find((d) => d.storageKey === storageKey);
      return row ? { userId: row.userId } : null;
    },
    async findOwnedDocumentByStorageKey(
      storageKey: string,
      userId: string,
    ): Promise<LegalAiOwnedDocumentByKey | null> {
      await tick();
      const row = documents.find((d) => d.storageKey === storageKey && d.userId === userId);
      if (!row) return null;
      const conversation = conversations.get(row.conversationId)!;
      return {
        id: row.id,
        fileName: row.fileName,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        extractStatus: row.extractStatus,
        pageCount: row.pageCount,
        conversationId: row.conversationId,
        conversationCaseFileId: conversation.caseFileId,
        conversationMatterId: conversation.matterId,
      };
    },
    async deleteEmptyOwnedConversation(conversationId: string, userId: string) {
      await tick();
      const row = conversations.get(conversationId);
      if (!row || row.userId !== userId) return;
      if (documents.some((d) => d.conversationId === conversationId)) return;
      conversations.delete(conversationId);
    },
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
    }) {
      events.push("insert");
      await tick();
      // The real column is UNIQUE (storage_key); the fake enforces it too.
      if (documents.some((d) => d.storageKey === input.storageKey)) {
        throw new UniqueViolation("Unique constraint failed on the fields: (`storage_key`)");
      }
      const row: DocumentRow = {
        id: `doc-${++seq}`,
        conversationId: input.conversationId,
        userId: input.userId,
        storageKey: input.storageKey,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        extractStatus: input.extractStatus,
        pageCount: input.pageCount,
      };
      documents.push(row);
      return {
        id: row.id,
        fileName: row.fileName,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        extractStatus: row.extractStatus,
        pageCount: row.pageCount,
      };
    },
  } as unknown as LegalAiStore;

  const fileStorage: FileStorage = {
    async upload(input) {
      events.push("upload");
      await tick();
      const key = buildObjectKey(input.purpose, input.ownerId, input.fileName, input.objectId);
      uploads.push(key);
      // Port contract: a deterministic objectId is create-only.
      if (!(input.objectId && objects.has(key))) objects.set(key, input.body.slice());
      return {
        key,
        contentType: input.contentType,
        sizeBytes: input.body.byteLength,
        originalFileName: input.fileName,
      };
    },
    async delete(key) {
      deletedObjects.push(key);
      objects.delete(key);
    },
    async getObject() {
      throw new Error("unused");
    },
    async getUrl() {
      return "/unused";
    },
  };

  const extractor: LegalAiDocumentExtractor = {
    async extract(input) {
      events.push("extract");
      return { status: "OK", text: new TextDecoder().decode(input.body), pageCount: null };
    },
  };

  return {
    conversations,
    documents,
    objects,
    uploads,
    deletedObjects,
    events,
    ownedMatters,
    matterChecks,
    deps: {
      store,
      fileStorage,
      extractor,
      // Same contract as assertOwnedMatterForAi: unowned/unknown -> 404.
      async assertMatterAccess(matterId: string) {
        events.push(`matter-access:${matterId}`);
        matterChecks.push(matterId);
        await tick();
        if (!ownedMatters.has(matterId)) throw new NotFoundError("Matter", matterId);
      },
    },
  };
}

const encoder = new TextEncoder();
const KEY_A = "up_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B = "up_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function upload(
  overrides: Partial<AttachConversationDocumentInput> & { text?: string } = {},
): AttachConversationDocumentInput {
  const { text = "Гэрээний 1 дүгээр зүйл.", ...rest } = overrides;
  return {
    userId: "user-1",
    fileName: "contract.txt",
    contentType: "text/plain",
    body: encoder.encode(text),
    ...rest,
  };
}

describe("attachConversationDocumentUseCase — idempotent retry", () => {
  it("3. a retry of the same file with the same key attaches nothing new and returns the first result", async () => {
    const world = createWorld();

    const first = await attachConversationDocumentUseCase(
      upload({ idempotencyKey: KEY_A }),
      world.deps,
    );
    // The client never saw `first` (lost response) and retries -- still
    // without a conversationId, exactly as it sent the original.
    const retry = await attachConversationDocumentUseCase(
      upload({ idempotencyKey: KEY_A }),
      world.deps,
    );

    expect(first).not.toHaveProperty("replayed");
    expect(retry.replayed).toBe(true);
    expect(retry).toEqual({ ...first, replayed: true });
    expect(world.documents).toHaveLength(1);
    expect(world.conversations.size).toBe(1);
    // One object: the retry overwrote its own identical object.
    expect(world.objects.size).toBe(1);
    expect(world.deletedObjects).toEqual([]);
  });

  it("3b. a retry into an existing conversation replays the document attached there", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });

    const first = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A }),
      world.deps,
    );
    const retry = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A }),
      world.deps,
    );

    expect(retry).toEqual({ ...first, replayed: true });
    expect(first.conversationId).toBe("conv-x");
    expect(world.documents).toHaveLength(1);
  });

  it("4. two files with the same name but different content stay two documents (different keys)", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });

    const one = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A, text: "Хувилбар 1" }),
      world.deps,
    );
    const two = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_B, text: "Хувилбар 2" }),
      world.deps,
    );

    expect(one.id).not.toBe(two.id);
    expect(two).not.toHaveProperty("replayed");
    expect(world.documents).toHaveLength(2);
  });

  it("4b. even a REUSED key with different content is never treated as a duplicate", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });

    const one = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A, text: "Хувилбар 1" }),
      world.deps,
    );
    const two = await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A, text: "Хувилбар 2" }),
      world.deps,
    );

    expect(one.id).not.toBe(two.id);
    expect(two).not.toHaveProperty("replayed");
    expect(world.documents).toHaveLength(2);
    expect(new Set(world.documents.map((d) => d.storageKey)).size).toBe(2);
  });

  it("5. concurrent requests with the same key produce exactly one document and one conversation", async () => {
    const world = createWorld();

    const results = await Promise.all([
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps),
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps),
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps),
    ]);

    expect(world.documents).toHaveLength(1);
    // Losers' conversations were created and then dropped as empty.
    expect(world.conversations.size).toBe(1);
    const ids = new Set(results.map((r) => r.id));
    const conversationIds = new Set(results.map((r) => r.conversationId));
    expect(ids.size).toBe(1);
    expect(conversationIds.size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    // The shared object belongs to the winner: never deleted by a loser.
    expect(world.deletedObjects).toEqual([]);
    expect(world.objects.size).toBe(1);
  });

  it("without a key the previous behavior is unchanged: each request attaches a new document", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });

    const one = await attachConversationDocumentUseCase(upload({ conversationId: "conv-x" }), world.deps);
    const two = await attachConversationDocumentUseCase(upload({ conversationId: "conv-x" }), world.deps);

    expect(one.id).not.toBe(two.id);
    expect(one).not.toHaveProperty("replayed");
    expect(two).not.toHaveProperty("replayed");
    expect(world.documents).toHaveLength(2);
  });
});

describe("attachConversationDocumentUseCase — a key never links across contexts", () => {
  it("6. replaying a key against a DIFFERENT conversation is a 409; nothing is attached or moved", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });
    world.conversations.set("conv-y", { id: "conv-y", userId: "user-1", caseFileId: null, matterId: null });

    await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-x", idempotencyKey: KEY_A }),
      world.deps,
    );

    await expect(
      attachConversationDocumentUseCase(
        upload({ conversationId: "conv-y", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });

    expect(world.documents).toHaveLength(1);
    expect(world.documents[0]!.conversationId).toBe("conv-x");
    // The object is still the conv-x document's: not deleted.
    expect(world.deletedObjects).toEqual([]);
  });

  it("6b. a document in a Matter-bound conversation is never replayed into a non-Matter upload", async () => {
    const world = createWorld();
    world.conversations.set("conv-m", { id: "conv-m", userId: "user-1", caseFileId: null, matterId: "matter-A" });

    // PR #19: an upload into a Matter conversation must name that Matter.
    await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-m", matterId: "matter-A", idempotencyKey: KEY_A }),
      world.deps,
    );

    // Same key, no conversationId (would otherwise adopt conv-m): 409.
    await expect(
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(world.documents).toHaveLength(1);
    expect(world.conversations.size).toBe(1);
  });

  it("6c. a document in another Matter's conversation is never replayed into this Matter's conversation", async () => {
    const world = createWorld();
    world.conversations.set("conv-a", { id: "conv-a", userId: "user-1", caseFileId: null, matterId: "matter-A" });
    world.conversations.set("conv-b", { id: "conv-b", userId: "user-1", caseFileId: null, matterId: "matter-B" });

    await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-a", matterId: "matter-A", idempotencyKey: KEY_A }),
      world.deps,
    );
    await expect(
      attachConversationDocumentUseCase(
        upload({ conversationId: "conv-b", matterId: "matter-B", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(world.documents.map((d) => d.conversationId)).toEqual(["conv-a"]);
  });

  it("6d. a replay without conversationId must match the original Case context", async () => {
    const world = createWorld();

    await attachConversationDocumentUseCase(
      upload({ caseFileId: "case-1", idempotencyKey: KEY_A }),
      world.deps,
    );
    await expect(
      attachConversationDocumentUseCase(
        upload({ caseFileId: "case-2", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    const replay = await attachConversationDocumentUseCase(
      upload({ caseFileId: "case-1", idempotencyKey: KEY_A }),
      world.deps,
    );
    expect(replay.replayed).toBe(true);
    expect(world.documents).toHaveLength(1);
  });

  it("6e. another user's conversation is a 404 before any storage write, key or not", async () => {
    const world = createWorld();
    world.conversations.set("conv-foreign", { id: "conv-foreign", userId: "user-2", caseFileId: null, matterId: null });

    await expect(
      attachConversationDocumentUseCase(
        upload({ conversationId: "conv-foreign", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(world.uploads).toEqual([]);
    expect(world.documents).toEqual([]);
  });

  it("6f. the same key used by two users never collides (keys are per user)", async () => {
    const world = createWorld();
    const mine = await attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps);
    const theirs = await attachConversationDocumentUseCase(
      upload({ userId: "user-2", idempotencyKey: KEY_A }),
      world.deps,
    );
    expect(theirs).not.toHaveProperty("replayed");
    expect(theirs.id).not.toBe(mine.id);
    expect(world.documents).toHaveLength(2);
  });
});

describe("attachConversationDocumentUseCase — failure cleanup", () => {
  it("a failed keyed insert removes the conversation this request created but keeps the shared object (R1)", async () => {
    const world = createWorld();
    const failing = {
      ...world.deps,
      store: {
        ...world.deps.store,
        findOwnedDocumentByStorageKey: world.deps.store.findOwnedDocumentByStorageKey,
        deleteEmptyOwnedConversation: world.deps.store.deleteEmptyOwnedConversation,
        createConversation: world.deps.store.createConversation,
        async createConversationDocument() {
          throw new Error("db down");
        },
      } as LegalAiStore,
    };

    await expect(
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), failing),
    ).rejects.toThrow("db down");
    expect(world.conversations.size).toBe(0);
    // The deterministic object may belong to a concurrent twin: never deleted.
    expect(world.objects.size).toBe(1);
    expect(world.deletedObjects).toEqual([]);
  });

  it("8. without a key (random object key) a failed insert still deletes its own object, as before", async () => {
    const world = createWorld();
    const failing = {
      ...world.deps,
      store: {
        ...world.deps.store,
        findOwnedDocumentByStorageKey: world.deps.store.findOwnedDocumentByStorageKey,
        createConversation: world.deps.store.createConversation,
        async createConversationDocument() {
          throw new Error("db down");
        },
      } as LegalAiStore,
    };

    await expect(attachConversationDocumentUseCase(upload(), failing)).rejects.toThrow("db down");
    expect(world.uploads).toHaveLength(1);
    expect(world.deletedObjects).toEqual(world.uploads);
    expect(world.objects.size).toBe(0);
  });
});

describe("normalizeUploadIdempotencyKey", () => {
  it("treats absent/blank as no key and rejects malformed keys with a 400", () => {
    expect(normalizeUploadIdempotencyKey(undefined)).toBeUndefined();
    expect(normalizeUploadIdempotencyKey(null)).toBeUndefined();
    expect(normalizeUploadIdempotencyKey("   ")).toBeUndefined();
    expect(normalizeUploadIdempotencyKey(` ${KEY_A} `)).toBe(KEY_A);
    for (const bad of ["short", "x".repeat(129), "../../etc/passwd-aaaaaaaa", "has space aaaaaaaaaaaa", 42]) {
      expect(() => normalizeUploadIdempotencyKey(bad)).toThrow(
        expect.objectContaining({ code: "VALIDATION_ERROR" }),
      );
    }
  });

  it("a malformed key is rejected before any storage write", async () => {
    const world = createWorld();
    await expect(
      attachConversationDocumentUseCase(upload({ idempotencyKey: "bad key" }), world.deps),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(world.uploads).toEqual([]);
  });
});

describe("buildObjectKey — deterministic object id", () => {
  it("uses a valid caller id verbatim and rejects anything that is not UUID-shaped", () => {
    const id = "0123abcd-0123-4567-89ab-0123456789ab";
    expect(buildObjectKey("legal-ai-document", "user-1", "a.txt", id)).toBe(
      `legal-ai-document/user-1/${id}-a.txt`,
    );
    for (const bad of ["../x", "ABCDEF01-0123-4567-89ab-0123456789ab", "x".repeat(36), ""]) {
      expect(() => buildObjectKey("legal-ai-document", "user-1", "a.txt", bad)).toThrow();
    }
    // Omitted: still random, as before.
    expect(buildObjectKey("legal-ai-document", "user-1", "a.txt")).not.toBe(
      buildObjectKey("legal-ai-document", "user-1", "a.txt"),
    );
  });
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * R1 (storage race). With a key, two requests share ONE deterministic
 * object. If request A's document insert fails for a reason that is NOT a
 * unique violation (connection reset, timeout, ...) before its twin B has
 * inserted, A finds no winner. Before the fix A then deleted the shared
 * object, and B's insert succeeded afterwards -> a live document whose
 * file was gone. A keyed (deterministic) object is therefore never deleted
 * on failure: at worst it stays as an orphan that a retry re-links.
 */
describe("attachConversationDocumentUseCase — R1 deterministic object is never deleted on failure", () => {
  it("R1. a concurrent non-unique insert failure never deletes the object the successful twin uses", async () => {
    const world = createWorld();
    world.conversations.set("conv-x", { id: "conv-x", userId: "user-1", caseFileId: null, matterId: null });
    const base = world.deps.store;
    const bMayInsert = deferred();
    let inserts = 0;
    const store = {
      ...base,
      findOwnedConversation: base.findOwnedConversation,
      findOwnedDocumentByStorageKey: base.findOwnedDocumentByStorageKey,
      deleteEmptyOwnedConversation: base.deleteEmptyOwnedConversation,
      createConversation: base.createConversation,
      async createConversationDocument(input: Parameters<LegalAiStore["createConversationDocument"]>[0]) {
        inserts += 1;
        if (inserts === 1) throw new Error("Connection terminated unexpectedly");
        // B inserts only after A has finished its failure handling.
        await bMayInsert.promise;
        return base.createConversationDocument(input);
      },
    } as LegalAiStore;
    const deps = { ...world.deps, store };

    const a = attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A, conversationId: "conv-x" }), deps);
    const b = attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A, conversationId: "conv-x" }), deps);

    await expect(a).rejects.toThrow("Connection terminated unexpectedly");
    bMayInsert.resolve();
    const result = await b;

    expect(world.documents).toHaveLength(1);
    const storageKey = world.documents[0]!.storageKey;
    expect(result).toMatchObject({ id: world.documents[0]!.id, conversationId: "conv-x" });
    expect(world.deletedObjects).toEqual([]);
    expect(world.objects.has(storageKey)).toBe(true);
    expect(new TextDecoder().decode(world.objects.get(storageKey))).toBe("Гэрээний 1 дүгээр зүйл.");
  });

  it("9. storage write succeeded but the insert failed: the object is kept and a retry re-links that same object", async () => {
    const world = createWorld();
    const base = world.deps.store;
    let failNext = true;
    const store = {
      ...base,
      findOwnedConversation: base.findOwnedConversation,
      findOwnedDocumentByStorageKey: base.findOwnedDocumentByStorageKey,
      deleteEmptyOwnedConversation: base.deleteEmptyOwnedConversation,
      createConversation: base.createConversation,
      async createConversationDocument(input: Parameters<LegalAiStore["createConversationDocument"]>[0]) {
        if (failNext) {
          failNext = false;
          throw new Error("db down");
        }
        return base.createConversationDocument(input);
      },
    } as LegalAiStore;
    const deps = { ...world.deps, store };

    await expect(attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), deps)).rejects.toThrow(
      "db down",
    );
    // The conversation this request created is removed; the object is not.
    expect(world.conversations.size).toBe(0);
    expect(world.deletedObjects).toEqual([]);
    expect(world.objects.size).toBe(1);
    const [orphanKey] = [...world.objects.keys()];

    const retry = await attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), deps);

    expect(retry.replayed).toBeUndefined();
    expect(world.uploads).toEqual([orphanKey, orphanKey]);
    expect(world.documents).toHaveLength(1);
    expect(world.documents[0]!.storageKey).toBe(orphanKey);
    expect(world.objects.size).toBe(1);
    expect(world.conversations.size).toBe(1);
  });
});

/**
 * PR #19 context guards + idempotency, at request level (General / Case /
 * Matter). The guards (single context, Matter access, conversation
 * ownership + persisted context + usability) run on EVERY request --
 * replays included -- before extraction and before any storage write;
 * world.events records the real call order.
 */
describe("attachConversationDocumentUseCase — Matter/Case context with idempotency (PR #19 guards)", () => {
  it("M1. Matter upload: a new conversation is bound to the Matter; same key + same content replays (with or without conversationId)", async () => {
    const world = createWorld();

    const first = await attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps);
    expect(world.conversations.get(first.conversationId)).toMatchObject({ matterId: "matter-A", caseFileId: null });

    const replayNew = await attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps);
    const replayExisting = await attachConversationDocumentUseCase(
      upload({ matterId: "matter-A", conversationId: first.conversationId, idempotencyKey: KEY_A }),
      world.deps,
    );

    for (const replay of [replayNew, replayExisting]) {
      expect(replay).toMatchObject({ id: first.id, conversationId: first.conversationId, replayed: true });
    }
    expect(world.documents).toHaveLength(1);
    expect(world.conversations.size).toBe(1);
    // Matter access re-verified on every request, replays included.
    expect(world.matterChecks).toEqual(["matter-A", "matter-A", "matter-A"]);
  });

  it("M2. a key first used in Matter A is a 409 in Matter B (new or existing conversation); nothing is created or moved", async () => {
    const world = createWorld();
    world.conversations.set("conv-b", { id: "conv-b", userId: "user-1", caseFileId: null, matterId: "matter-B" });
    const first = await attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps);

    await expect(
      attachConversationDocumentUseCase(upload({ matterId: "matter-B", idempotencyKey: KEY_A }), world.deps),
    ).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });
    await expect(
      attachConversationDocumentUseCase(
        upload({ matterId: "matter-B", conversationId: "conv-b", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });

    expect(world.documents.map((d) => d.conversationId)).toEqual([first.conversationId]);
    expect([...world.conversations.keys()].sort()).toEqual(["conv-b", first.conversationId].sort());
  });

  it("M2b. a key first used in a general upload is a 409 inside a Matter, and vice versa", async () => {
    const world = createWorld();
    await attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_A }), world.deps);
    await expect(
      attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps),
    ).rejects.toMatchObject({ statusCode: 409 });

    await attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_B }), world.deps);
    await expect(
      attachConversationDocumentUseCase(upload({ idempotencyKey: KEY_B }), world.deps),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(world.documents).toHaveLength(2);
    expect(world.conversations.size).toBe(2);
  });

  it("M3. a key first used for Case A is a 409 for Case B (see also 6d)", async () => {
    const world = createWorld();
    await attachConversationDocumentUseCase(upload({ caseFileId: "case-A", idempotencyKey: KEY_A }), world.deps);
    await expect(
      attachConversationDocumentUseCase(upload({ caseFileId: "case-B", idempotencyKey: KEY_A }), world.deps),
    ).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_CONFLICT" });
    expect(world.documents).toHaveLength(1);
    expect(world.conversations.size).toBe(1);
  });

  it.each([
    ["with a key", { idempotencyKey: KEY_A }],
    ["without a key", {}],
  ] as const)("M4. a Matter conversation used from the General context (%s) is a 404 before extraction or storage", async (_label, extra) => {
    const world = createWorld();
    world.conversations.set("conv-m", { id: "conv-m", userId: "user-1", caseFileId: null, matterId: "matter-A" });

    await expect(
      attachConversationDocumentUseCase(upload({ conversationId: "conv-m", ...extra }), world.deps),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(world.events).toEqual(["find-conversation"]);
    expect(world.uploads).toEqual([]);
    expect(world.documents).toEqual([]);
  });

  it("M4b. a general conversation used from a Matter context is a 404 before extraction or storage", async () => {
    const world = createWorld();
    world.conversations.set("conv-g", { id: "conv-g", userId: "user-1", caseFileId: null, matterId: null });

    await expect(
      attachConversationDocumentUseCase(
        upload({ conversationId: "conv-g", matterId: "matter-A", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(world.events).toEqual(["matter-access:matter-A", "find-conversation"]);
    expect(world.uploads).toEqual([]);
  });

  it("M5. Case + Matter together are rejected (400) before any access check, extraction or storage", async () => {
    const world = createWorld();

    await expect(
      attachConversationDocumentUseCase(
        upload({ caseFileId: "case-A", matterId: "matter-A", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: "CONVERSATION_CONTEXT_CONFLICT" });
    expect(world.events).toEqual([]);
    expect(world.conversations.size).toBe(0);
  });

  it("M5b. a legacy Case+Matter conversation takes no keyed document (409) and nothing is stored", async () => {
    const world = createWorld();
    world.conversations.set("conv-both", { id: "conv-both", userId: "user-1", caseFileId: "case-A", matterId: "matter-A" });

    await expect(
      attachConversationDocumentUseCase(
        upload({ conversationId: "conv-both", matterId: "matter-A", idempotencyKey: KEY_A }),
        world.deps,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: "CONVERSATION_CONTEXT_CONFLICT" });
    expect(world.uploads).toEqual([]);
  });

  it.each([
    ["with a key", { idempotencyKey: KEY_A }],
    ["without a key", {}],
  ] as const)("M6. an unauthorized Matter (%s) fails with 404 and writes nothing: no extraction, storage, conversation or document", async (_label, extra) => {
    const world = createWorld();

    await expect(
      attachConversationDocumentUseCase(upload({ matterId: "matter-foreign", ...extra }), world.deps),
    ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    expect(world.events).toEqual(["matter-access:matter-foreign"]);
    expect(world.uploads).toEqual([]);
    expect(world.conversations.size).toBe(0);
    expect(world.documents).toEqual([]);
  });

  it("M6b. a replay re-checks Matter access: once access is gone, the same key replays nothing", async () => {
    const world = createWorld();
    await attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps);
    world.ownedMatters.delete("matter-A");
    world.events.length = 0;

    await expect(
      attachConversationDocumentUseCase(upload({ matterId: "matter-A", idempotencyKey: KEY_A }), world.deps),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(world.events).toEqual(["matter-access:matter-A"]);
  });

  it("order: on a keyed Matter upload into an existing conversation every guard runs before extraction and storage", async () => {
    const world = createWorld();
    world.conversations.set("conv-m", { id: "conv-m", userId: "user-1", caseFileId: null, matterId: "matter-A" });

    await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-m", matterId: "matter-A", idempotencyKey: KEY_A }),
      world.deps,
    );
    world.events.push("--- replay ---");
    await attachConversationDocumentUseCase(
      upload({ conversationId: "conv-m", matterId: "matter-A", idempotencyKey: KEY_A }),
      world.deps,
    );

    expect(world.events).toEqual([
      "matter-access:matter-A",
      "find-conversation",
      "extract",
      "upload",
      "insert",
      "--- replay ---",
      "matter-access:matter-A",
      "find-conversation",
      "extract",
      "upload",
    ]);
  });
});
