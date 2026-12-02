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

function harness(options: { existing?: string[] } = {}) {
  const created: CreatedConversation[] = [];
  const existing = new Set(options.existing ?? []);
  const store = {
    async createConversation(input: CreatedConversation) {
      created.push(input);
      return { id: "conv-new", questionStatus: LegalQuestionStatus.NEW, billedQuestionCount: 0 };
    },
    async findOwnedConversation(id: string, userId: string) {
      return existing.has(id) && userId === "user-1"
        ? { id, questionStatus: LegalQuestionStatus.NEW, billedQuestionCount: 0 }
        : null;
    },
    async createConversationDocument(input: { conversationId: string; fileName: string }) {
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

  return { created, store, fileStorage, extractor };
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

  it("never re-links an existing conversation: matterId is ignored when conversationId is set", async () => {
    const h = harness({ existing: ["conv-existing"] });
    const assertMatterAccess = vi.fn(async () => undefined);
    const result = await attachConversationDocumentUseCase(
      { ...file, conversationId: "conv-existing", matterId: "matter-1" },
      { ...h, assertMatterAccess },
    );
    expect(result.conversationId).toBe("conv-existing");
    expect(assertMatterAccess).not.toHaveBeenCalled();
    expect(h.created).toHaveLength(0);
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
