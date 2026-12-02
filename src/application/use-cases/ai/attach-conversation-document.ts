import { LegalAiError } from "@/application/ai/legal-ai.errors";
import type { LegalAiStore } from "@/application/ai/legal-ai.types";
import { assertValidLegalAiDocumentUpload } from "@/application/ai/document-upload-validation";
import {
  LEGAL_AI_OCR_EMPTY_MESSAGE,
  LEGAL_AI_OCR_FAILED_MESSAGE,
  LEGAL_AI_OCR_TIMEOUT_MESSAGE,
  type LegalAiDocumentExtractStatus,
  type LegalAiDocumentFormat,
} from "@/application/ai/legal-ai-document.constants";
import { ValidationError } from "@/domain/errors/domain-error";
import type { FileStorage } from "@/domain/ports/file-storage";
import type { LegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";

export type AttachConversationDocumentInput = {
  userId: string;
  conversationId?: string;
  caseFileId?: string;
  /**
   * Matter to link a NEW conversation to (matter-scoped upload as the first
   * action of a matter chat). Mirrors /api/ai/chat: ignored when
   * conversationId is set — an existing conversation's Matter link is never
   * re-derived. Only honored after deps.assertMatterAccess succeeds.
   */
  matterId?: string;
  fileName: string;
  contentType: string;
  body: Uint8Array;
};

export type AttachConversationDocumentResult = {
  id: string;
  conversationId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  extractStatus: LegalAiDocumentExtractStatus;
  pageCount: number | null;
};

export type AttachConversationDocumentDeps = {
  store: LegalAiStore;
  fileStorage: FileStorage;
  extractor: LegalAiDocumentExtractor;
  /**
   * Server-side Matter ownership check (assertOwnedMatterForAi). Required
   * whenever a new conversation is to be linked to input.matterId — without
   * it the link is refused, so a Matter can never be attached unverified.
   */
  assertMatterAccess?: (matterId: string) => Promise<void>;
};

const FAILED_PDF_MESSAGE =
  "PDF файлыг уншиж чадсангүй. Файлыг шалгаад дахин оролдоно уу.";
const FAILED_DOCX_MESSAGE =
  "DOCX файлыг уншиж чадсангүй. Файлыг шалгаад дахин оролдоно уу.";
const EMPTY_DOCX_MESSAGE =
  "Энэ DOCX-ээс уншигдах текст олдсонгүй.";
const FAILED_XLSX_MESSAGE =
  "Excel файлыг уншиж чадсангүй. Файлыг шалгаад дахин оролдоно уу.";
const EMPTY_XLSX_MESSAGE =
  "Энэ Excel файлаас уншигдах өгөгдөл олдсонгүй.";
const FAILED_TEXT_MESSAGE =
  "Файлыг уншиж чадсангүй. Файлыг шалгаад дахин оролдоно уу.";
const EMPTY_TEXT_MESSAGE =
  "Энэ файлаас уншигдах текст олдсонгүй.";

/**
 * Validate → extract → store. FAILED extracts never reach FileStorage.
 * Successful OCR is persisted as OK. NEEDS_OCR is only persisted when OCR
 * cannot run (scanned PDF with no extractable page images).
 * Does not call OpenAI. Does not increment usage (the HTTP layer does that
 * only after this use case succeeds).
 */
export async function attachConversationDocumentUseCase(
  input: AttachConversationDocumentInput,
  deps: AttachConversationDocumentDeps,
): Promise<AttachConversationDocumentResult> {
  const validated = assertValidLegalAiDocumentUpload({
    fileName: input.fileName,
    contentType: input.contentType,
    body: input.body,
  });

  // Verified before any extraction/storage work, and only for a brand-new
  // conversation (an existing conversation keeps whatever link it has).
  const matterId = input.conversationId ? undefined : input.matterId;
  if (matterId) {
    if (!deps.assertMatterAccess) {
      throw new Error("attachConversationDocumentUseCase: matterId requires assertMatterAccess");
    }
    await deps.assertMatterAccess(matterId);
  }

  // Extractors (e.g. unpdf/pdf.js for PDFs) may detach or transfer the
  // underlying ArrayBuffer as a side effect of parsing. `input.body` must
  // still be valid for the storage write further down, so the extractor
  // gets its own independent copy — `Uint8Array.prototype.slice()`, never
  // `subarray()`, which would still share the same buffer — regardless of
  // what any given extractor implementation does internally.
  const extracted = await deps.extractor.extract({
    format: validated.format,
    body: input.body.slice(),
  });

  const normalized = normalizeExtract(validated.format, extracted);

  if (normalized.status === "FAILED") {
    throw new ValidationError(
      failedExtractMessage(validated.format, extracted.timedOut === true),
    );
  }
  if (normalized.status === "EMPTY") {
    throw new ValidationError(emptyExtractMessage(validated.format));
  }
  if (normalized.status === "OK" && !normalized.text) {
    throw new ValidationError(emptyExtractMessage(validated.format));
  }

  // An existing conversation is ownership-checked BEFORE anything is stored,
  // so a foreign conversationId never causes a file write.
  const existingConversation = input.conversationId
    ? await requireOwnedConversation(input.userId, input.conversationId, deps.store)
    : null;

  const stored = await deps.fileStorage.upload({
    purpose: "legal-ai-document",
    ownerId: input.userId,
    fileName: input.fileName,
    contentType: validated.mimeType,
    body: input.body,
  });

  try {
    // A NEW conversation is created only after the file is safely stored:
    // a storage failure (e.g. a read-only filesystem, a blob outage) must
    // not leave an empty conversation behind -- linked to a Matter, it
    // would show up there as an AI chat with no messages and no document.
    const conversation =
      existingConversation ??
      (await deps.store.createConversation({
        userId: input.userId,
        title: input.fileName.slice(0, 80),
        caseFileId: input.caseFileId,
        // Already ownership-verified above; undefined keeps non-matter
        // uploads exactly as before.
        ...(matterId ? { matterId } : {}),
      }));

    const document = await deps.store.createConversationDocument({
      conversationId: conversation.id,
      userId: input.userId,
      storageKey: stored.key,
      fileName: stored.originalFileName || input.fileName,
      mimeType: validated.mimeType,
      sizeBytes: stored.sizeBytes,
      extractedText: normalized.text,
      pageCount: normalized.pageCount,
      extractStatus: normalized.status,
    });

    return {
      id: document.id,
      conversationId: conversation.id,
      fileName: document.fileName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      extractStatus: document.extractStatus,
      pageCount: document.pageCount,
    };
  } catch (error) {
    await deps.fileStorage.delete(stored.key).catch(() => undefined);
    throw error;
  }
}

function failedExtractMessage(
  format: LegalAiDocumentFormat,
  timedOut: boolean,
): string {
  if (timedOut) {
    return LEGAL_AI_OCR_TIMEOUT_MESSAGE;
  }
  if (format === "docx") {
    return FAILED_DOCX_MESSAGE;
  }
  if (format === "pdf") {
    return FAILED_PDF_MESSAGE;
  }
  if (format === "xlsx") {
    return FAILED_XLSX_MESSAGE;
  }
  if (format === "txt" || format === "csv") {
    return FAILED_TEXT_MESSAGE;
  }
  return LEGAL_AI_OCR_FAILED_MESSAGE;
}

function emptyExtractMessage(format: LegalAiDocumentFormat): string {
  if (format === "docx") {
    return EMPTY_DOCX_MESSAGE;
  }
  if (format === "xlsx") {
    return EMPTY_XLSX_MESSAGE;
  }
  if (format === "txt" || format === "csv") {
    return EMPTY_TEXT_MESSAGE;
  }
  return LEGAL_AI_OCR_EMPTY_MESSAGE;
}

function normalizeExtract(
  _format: LegalAiDocumentFormat,
  extracted: {
    status: LegalAiDocumentExtractStatus;
    text: string;
    pageCount: number | null;
  },
): {
  status: LegalAiDocumentExtractStatus;
  text: string;
  pageCount: number | null;
} {
  if (extracted.status === "NEEDS_OCR") {
    return { ...extracted, text: "" };
  }
  return extracted;
}

async function requireOwnedConversation(
  userId: string,
  conversationId: string,
  store: LegalAiStore,
) {
  const existing = await store.findOwnedConversation(conversationId, userId);
  if (!existing) {
    throw new LegalAiError("Яриа олдсонгүй.", 404);
  }
  return existing;
}
