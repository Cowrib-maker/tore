import { describe, expect, it, vi } from "vitest";

import type { LegalAiStore } from "@/application/ai/legal-ai.types";
import {
  attachConversationDocumentUseCase,
  type AttachConversationDocumentDeps,
} from "@/application/use-cases/ai/attach-conversation-document";
import { LegalQuestionStatus } from "@/domain/enums";
import { ForbiddenError, NotFoundError } from "@/domain/errors/domain-error";
import type { FileStorage } from "@/domain/ports/file-storage";
import type { LegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";

/**
 * Regression: in a Matter chat whose FIRST action is a file upload, the
 * conversation created by /api/ai/documents must carry the owner-verified
 * matterId — later chat turns reuse that conversationId and never resend
 * matterId, so an unlinked conversation silently lost the Matter (and its
 * answers could not be saved as Matter work products).
 */

type CreatedConversation = Parameters<LegalAiStore["createConversation"]>[0];

/** A plain id is a general conversation (matterId null); an object sets the Matter link. All are owned by user-1. */
function harness(options: { existing?: (string | { id: string; matterId: string })[] } = {}) {
  const created: CreatedConversation[] = [];
  const documents: { conversationId: string; fileName: string }[] = [];
  const existing = new Map(
    (options.existing ?? []).map((entry) =>
      typeof entry === "string" ? [entry, null] : [entry.id, entry.matterId],
    ),
  );
  const store = {
    async createConversation(input: CreatedConversation) {
      created.push(input);
      return { id: "conv-new", questionStatus: LegalQuestionStatus.NEW, billedQuestionCount: 0 };
    },
    async findOwnedConversation(id: string, userId: string) {
      return existing.has(id) && userId === "user-1"
        ? {
            id,
            questionStatus: LegalQuestionStatus.NEW,
            billedQuestionCount: 0,
            matterId: existing.get(id) ?? null,
          }
        : null;
    },
    async createConversationDocument(input: { conversationId: string; fileName: string }) {
      documents.push(input);
      return {
        id: "doc-1",
        conversationId: input.conversationId,
        fileName: input.fileName,
        mimeType: "text/plain",
        sizeBytes: 12,
        extractStatus: "OK" as const,
        pageCount: null,
      };
    },
  } as unknown as LegalAiStore;

  const fileStorage = {
    upload: vi.fn(async () => ({ key: "legal-ai-document/user-1/x.txt", originalFileName: "note.txt", sizeBytes: 12 })),
    delete: vi.fn(async () => undefined),
  } as unknown as FileStorage;

  const extractor = {
    extract: vi.fn(async () => ({ status: "OK" as const, text: "Гэрээний текст", pageCount: null })),
  } as unknown as LegalAiDocumentExtractor;

  return { created, documents, store, fileStorage, extractor };
}

const file = {
  userId: "user-1",
  fileName: "note.txt",
  contentType: "text/plain",
  body: new TextEncoder().encode("Гэрээний текст"),
};

describe("attachConversationDocumentUseCase — Matter-scoped first upload", () => {
  it("creates the new conversation linked to the verified matterId", async () => {
    const h = harness();
    const assertMatterAccess = vi.fn(async () => undefined);
    const deps: AttachConversationDocumentDeps = { ...h, assertMatterAccess };

    const result = await attachConversationDocumentUseCase({ ...file, matterId: "matter-1" }, deps);

    expect(assertMatterAccess).toHaveBeenCalledWith("matter-1");
    expect(h.created).toEqual([
      { userId: "user-1", title: "note.txt", caseFileId: undefined, matterId: "matter-1" },
    ]);
    // The upload response hands this id to the chat, which reuses it.
    expect(result.conversationId).toBe("conv-new");
  });

  it("rejects an unowned or unknown matterId before any extraction, storage or conversation", async () => {
    for (const error of [new ForbiddenError("x"), new NotFoundError("Matter", "m")]) {
      const h = harness();
      await expect(
        attachConversationDocumentUseCase(
          { ...file, matterId: "matter-other" },
          { ...h, assertMatterAccess: async () => Promise.reject(error) },
        ),
      ).rejects.toBe(error);
      expect(h.extractor.extract).not.toHaveBeenCalled();
      expect(h.fileStorage.upload).not.toHaveBeenCalled();
      expect(h.created).toHaveLength(0);
    }
  });

  it("refuses to link a Matter when no ownership check is wired", async () => {
    const h = harness();
    await expect(
      attachConversationDocumentUseCase({ ...file, matterId: "matter-1" }, h),
    ).rejects.toThrow(/assertMatterAccess/);
    expect(h.created).toHaveLength(0);
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
  });

  it("never re-links an existing conversation: a general conversation is rejected in a Matter context", async () => {
    const h = harness({ existing: ["conv-existing"] }); // matterId: null
    const assertMatterAccess = vi.fn(async () => undefined);
    await expect(
      attachConversationDocumentUseCase(
        { ...file, conversationId: "conv-existing", matterId: "matter-1" },
        { ...h, assertMatterAccess },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(assertMatterAccess).toHaveBeenCalledWith("matter-1");
    expect(h.extractor.extract).not.toHaveBeenCalled();
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
    expect(h.documents).toHaveLength(0);
  });

  it("keeps non-matter uploads exactly as before (no matterId key, no check)", async () => {
    const h = harness();
    const assertMatterAccess = vi.fn(async () => undefined);
    await attachConversationDocumentUseCase(file, { ...h, assertMatterAccess });
    expect(assertMatterAccess).not.toHaveBeenCalled();
    expect(h.created).toEqual([{ userId: "user-1", title: "note.txt", caseFileId: undefined }]);
    expect(Object.keys(h.created[0]!)).not.toContain("matterId");
  });
});

/**
 * Regression (Preview E2E, 2026-12-01): a storage failure (read-only
 * /var/task/.data on Vercel) happened AFTER the new conversation had been
 * created, leaving an empty conversation linked to the Matter.
 */
describe("attachConversationDocumentUseCase — no orphan conversation on failure", () => {
  it("creates no conversation when the storage write fails", async () => {
    const h = harness();
    (h.fileStorage.upload as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("ENOENT: no such file or directory, mkdir '/var/task/.data'"), { code: "ENOENT" }),
    );
    await expect(
      attachConversationDocumentUseCase({ ...file, matterId: "matter-1" }, { ...h, assertMatterAccess: async () => undefined }),
    ).rejects.toThrow(/ENOENT/);
    expect(h.created).toEqual([]);
  });

  it("removes the stored file when creating the new conversation fails", async () => {
    const h = harness();
    (h.store as unknown as { createConversation: () => Promise<never> }).createConversation = async () => {
      throw new Error("db down");
    };
    await expect(attachConversationDocumentUseCase(file, h)).rejects.toThrow("db down");
    expect(h.fileStorage.upload).toHaveBeenCalledTimes(1);
    expect(h.fileStorage.delete).toHaveBeenCalledWith("legal-ai-document/user-1/x.txt");
  });

  it("checks an existing conversation's ownership before any file is stored", async () => {
    const h = harness({ existing: [] });
    await expect(
      attachConversationDocumentUseCase({ ...file, conversationId: "conv-of-someone-else" }, h),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
    expect(h.created).toEqual([]);
  });

  it("still attaches to an owned existing conversation without creating a new one", async () => {
    const h = harness({ existing: ["conv-1"] });
    const result = await attachConversationDocumentUseCase({ ...file, conversationId: "conv-1" }, h);
    expect(result.conversationId).toBe("conv-1");
    expect(h.created).toEqual([]);
  });
});

/**
 * Security pass (PR #19): an existing conversation used with a Matter must be
 * bound to exactly that Matter. Every rejection happens before extraction,
 * storage or any record, so nothing is left behind.
 */
describe("attachConversationDocumentUseCase — Matter binding of an existing conversation", () => {
  function expectNothingWritten(h: ReturnType<typeof harness>) {
    expect(h.extractor.extract).not.toHaveBeenCalled();
    expect(h.fileStorage.upload).not.toHaveBeenCalled();
    expect(h.fileStorage.delete).not.toHaveBeenCalled(); // nothing stored, nothing to clean up
    expect(h.created).toEqual([]);
    expect(h.documents).toEqual([]);
  }

  it("13. attaches to the conversation bound to the same Matter", async () => {
    const h = harness({ existing: [{ id: "conv-A", matterId: "matter-A" }] });
    const assertMatterAccess = vi.fn(async () => undefined);
    const result = await attachConversationDocumentUseCase(
      { ...file, conversationId: "conv-A", matterId: "matter-A" },
      { ...h, assertMatterAccess },
    );
    expect(assertMatterAccess).toHaveBeenCalledWith("matter-A");
    expect(result.conversationId).toBe("conv-A");
    expect(h.documents).toEqual([expect.objectContaining({ conversationId: "conv-A" })]);
    expect(h.created).toEqual([]);
  });

  it("14. Matter A upload into a Matter B conversation is rejected with 404 and writes nothing", async () => {
    const h = harness({ existing: [{ id: "conv-B", matterId: "matter-B" }] });
    await expect(
      attachConversationDocumentUseCase(
        { ...file, conversationId: "conv-B", matterId: "matter-A" },
        { ...h, assertMatterAccess: async () => undefined },
      ),
    ).rejects.toMatchObject({ statusCode: 404, message: "Яриа олдсонгүй." });
    expectNothingWritten(h);
  });

  it("15. Matter upload into a general conversation is rejected with 404 and writes nothing", async () => {
    const h = harness({ existing: ["conv-general"] });
    await expect(
      attachConversationDocumentUseCase(
        { ...file, conversationId: "conv-general", matterId: "matter-A" },
        { ...h, assertMatterAccess: async () => undefined },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expectNothingWritten(h);
  });

  it("16. unauthorized: another user's conversation, or a Matter the actor cannot access, is rejected and writes nothing", async () => {
    // Bound to matter-A but owned by someone else (the harness only owns for user-1).
    const foreign = harness({ existing: [{ id: "conv-A", matterId: "matter-A" }] });
    await expect(
      attachConversationDocumentUseCase(
        { ...file, userId: "user-2", conversationId: "conv-A", matterId: "matter-A" },
        { ...foreign, assertMatterAccess: async () => undefined },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expectNothingWritten(foreign);

    const noAccess = harness({ existing: [{ id: "conv-A", matterId: "matter-A" }] });
    const findOwned = vi.spyOn(noAccess.store, "findOwnedConversation");
    const denied = new NotFoundError("Matter", "matter-A");
    await expect(
      attachConversationDocumentUseCase(
        { ...file, conversationId: "conv-A", matterId: "matter-A" },
        { ...noAccess, assertMatterAccess: async () => Promise.reject(denied) },
      ),
    ).rejects.toBe(denied);
    expect(findOwned).not.toHaveBeenCalled(); // Matter access is checked first
    expectNothingWritten(noAccess);
  });

  it("17. a rejected attach leaves no document record and no stored file, and never re-links", async () => {
    const h = harness({ existing: [{ id: "conv-B", matterId: "matter-B" }] });
    await attachConversationDocumentUseCase(
      { ...file, conversationId: "conv-B", matterId: "matter-A" },
      { ...h, assertMatterAccess: async () => undefined },
    ).catch(() => undefined);
    expectNothingWritten(h);
    expect(await h.store.findOwnedConversation("conv-B", "user-1")).toMatchObject({ matterId: "matter-B" });
  });

  it("9. a GENERAL upload (no matterId) into a Matter conversation is rejected with 404 and writes nothing", async () => {
    // Covers /api/ai/documents without matterId and /api/lawyer/ai/documents,
    // which never sends one: a Matter conversation is never used as general.
    const h = harness({ existing: [{ id: "conv-A", matterId: "matter-A" }] });
    await expect(
      attachConversationDocumentUseCase({ ...file, conversationId: "conv-A" }, h),
    ).rejects.toMatchObject({ statusCode: 404, message: "Яриа олдсонгүй." });
    expectNothingWritten(h);
  });

  it("14. a general upload into a general conversation still works", async () => {
    const h = harness({ existing: ["conv-general"] });
    const result = await attachConversationDocumentUseCase({ ...file, conversationId: "conv-general" }, h);
    expect(result.conversationId).toBe("conv-general");
    expect(h.documents).toEqual([expect.objectContaining({ conversationId: "conv-general" })]);
  });
});
