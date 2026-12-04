import { createHash } from "node:crypto";

import { LegalAiError } from "@/application/ai/legal-ai.errors";
import {
  assertConversationContext,
  assertConversationUsable,
  assertSingleConversationContext,
} from "@/application/ai/matter-conversation-binding";
import type {
  LegalAiConversation,
  LegalAiOwnedDocumentByKey,
  LegalAiStore,
} from "@/application/ai/legal-ai.types";
import { assertValidLegalAiDocumentUpload } from "@/application/ai/document-upload-validation";
import {
  LEGAL_AI_DOCX_TIMEOUT_MESSAGE,
  LEGAL_AI_OCR_EMPTY_MESSAGE,
  LEGAL_AI_OCR_FAILED_MESSAGE,
  LEGAL_AI_OCR_TIMEOUT_MESSAGE,
  type LegalAiDocumentExtractStatus,
  type LegalAiDocumentFormat,
} from "@/application/ai/legal-ai-document.constants";
import { DomainError, ValidationError } from "@/domain/errors/domain-error";
import type { FileStorage } from "@/domain/ports/file-storage";
import type { LegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";

export type AttachConversationDocumentInput = {
  userId: string;
  conversationId?: string;
  caseFileId?: string;
  /**
   * Matter context of the upload. Always requires deps.assertMatterAccess
   * to succeed first. With conversationId: that conversation must be bound
   * to exactly this Matter (never re-linked). Without: the new conversation
   * is linked to it. Mirrors /api/ai/chat.
   */
  matterId?: string;
  fileName: string;
  contentType: string;
  body: Uint8Array;
  /**
   * Client-generated key, stable across retries of ONE selected file
   * (sent as the Idempotency-Key header). With it, a repeat of the same
   * upload (same user, same key, same bytes) returns the first upload's
   * document instead of attaching a duplicate. Without it: unchanged
   * behavior, every request attaches a new document.
   */
  idempotencyKey?: string;
};

export type AttachConversationDocumentResult = {
  id: string;
  conversationId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  extractStatus: LegalAiDocumentExtractStatus;
  pageCount: number | null;
  /**
   * Present (true) only when this is a repeat of an earlier upload, so
   * nothing new was attached. Absent otherwise: a normal upload's result
   * is exactly the same object as before idempotency existed.
   */
  replayed?: true;
};

export type AttachConversationDocumentDeps = {
  store: LegalAiStore;
  fileStorage: FileStorage;
  extractor: LegalAiDocumentExtractor;
  /**
   * Server-side Matter ownership check (assertOwnedMatterForAi). Required
   * whenever input.matterId is set — without it the upload is refused, so
   * a Matter context is never accepted unverified.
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
const INVALID_IDEMPOTENCY_KEY_MESSAGE =
  "Хавсралтын давтан илгээлтийн түлхүүр буруу байна.";
const IDEMPOTENCY_CONFLICT_MESSAGE =
  "Энэ хавсралт өөр ярианд аль хэдийн хавсаргагдсан байна. Файлыг дахин сонгож хавсаргана уу.";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Normalizes an Idempotency-Key value: absent/blank -> undefined (no
 * idempotency, previous behavior); otherwise 16-128 chars of [A-Za-z0-9_-]
 * or a 400. Never silently ignores a malformed key, so a client bug cannot
 * quietly disable duplicate protection.
 */
export function normalizeUploadIdempotencyKey(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new ValidationError(INVALID_IDEMPOTENCY_KEY_MESSAGE);
  }
  const value = raw.trim();
  if (!value) return undefined;
  if (!IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new ValidationError(INVALID_IDEMPOTENCY_KEY_MESSAGE);
  }
  return value;
}

/**
 * Deterministic storage object id for an idempotent upload. Binds the
 * user, the client's key AND a SHA-256 of the exact bytes: the same file
 * retried maps to the same id (and so the same unique storage_key row),
 * while different content -- even under the same name or a reused key --
 * always gets a different id and is never mistaken for a duplicate.
 */
function idempotentObjectId(userId: string, key: string, body: Uint8Array): string {
  const contentHash = createHash("sha256").update(body).digest("hex");
  const hex = createHash("sha256")
    .update(`tore:legal-ai-document:v1\0${userId}\0${key}\0${contentHash}`)
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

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

  // Single-context invariant: an upload naming both a Case and a Matter is
  // rejected before any access check, extraction, storage or record.
  assertSingleConversationContext(input);

  // Matter context: the actor's access to the Matter is verified first,
  // before any extraction, storage or record.
  const matterId = input.matterId;
  if (matterId) {
    if (!deps.assertMatterAccess) {
      throw new Error("attachConversationDocumentUseCase: matterId requires assertMatterAccess");
    }
    await deps.assertMatterAccess(matterId);
  }

  // An existing conversation must be owned by the caller and its persisted
  // context must equal this request's: a Matter conversation only with that
  // same matterId (a general upload never reaches it), a general one only
  // without any matterId. Checked before extraction, so a foreign or
  // wrong-context conversationId never causes a file write or a document
  // record. Never re-links an existing conversation.
  const existingConversation = input.conversationId
    ? await requireOwnedConversation(input.userId, input.conversationId, deps.store)
    : null;
  if (existingConversation) {
    assertConversationContext(existingConversation, matterId ?? null);
    // A legacy Case+Matter conversation takes no new document (409).
    assertConversationUsable(existingConversation);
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

  const idempotencyKey = normalizeUploadIdempotencyKey(input.idempotencyKey);
  if (idempotencyKey) {
    return attachIdempotently(input, deps, {
      idempotencyKey,
      mimeType: validated.mimeType,
      normalized,
      existingConversation,
      matterId,
    });
  }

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

/**
 * Idempotent attach. The storage key is deterministic (see
 * idempotentObjectId) and ai_conversation_documents.storage_key is UNIQUE,
 * so the database itself guarantees at most one document per
 * (user, key, content) -- also for concurrent requests, without a
 * migration. Order:
 *   1. (caller) single context, Matter access, and an existing
 *      conversation's ownership + persisted context + usability are all
 *      verified before extraction -- on EVERY request, replays included;
 *   2. store the bytes under the deterministic key -- create-only: an
 *      object already there (an earlier attempt or a concurrent twin) is
 *      left untouched, never rewritten;
 *   3. a document already under that key -> replay it, after checking it
 *      belongs to the SAME conversation / context (else 409, nothing
 *      attached, never re-linked);
 *   4. otherwise create the conversation (only now) and the document; if
 *      the insert loses a race to a concurrent twin, replay the winner and
 *      drop the conversation this request created.
 *
 * The deterministic object is NEVER deleted here, not even on failure.
 * It is shared by every request with the same (user, key, content), and a
 * failing request cannot know whether a concurrent twin is about to insert
 * a document pointing at it (a non-unique failure -- connection reset,
 * timeout -- can happen before the twin's insert, so "no winner yet" does
 * not mean "no winner"). Deleting it could leave a live document without
 * its file (race R1). The cost is a possible orphan object: a later retry
 * with the same key and bytes maps to the same object and links it; an
 * abandoned one stays until a storage-level cleanup removes it. Uploads
 * without a key keep their random key and their delete-on-failure cleanup.
 */
async function attachIdempotently(
  input: AttachConversationDocumentInput,
  deps: AttachConversationDocumentDeps,
  prepared: {
    idempotencyKey: string;
    mimeType: string;
    normalized: { status: LegalAiDocumentExtractStatus; text: string; pageCount: number | null };
    /** Owned, context-checked and usable -- verified by the caller before
     * extraction; never looked up again here. */
    existingConversation: LegalAiConversation | null;
    /** Access-verified by the caller (assertMatterAccess). */
    matterId: string | undefined;
  },
): Promise<AttachConversationDocumentResult> {
  const { store } = deps;
  if (!store.findOwnedDocumentByStorageKey) {
    throw new Error(
      "attachConversationDocumentUseCase: an idempotency key requires store.findOwnedDocumentByStorageKey",
    );
  }
  const findByKey = (key: string) => store.findOwnedDocumentByStorageKey!(key, input.userId);

  const { existingConversation, matterId } = prepared;

  const stored = await deps.fileStorage.upload({
    purpose: "legal-ai-document",
    ownerId: input.userId,
    fileName: input.fileName,
    contentType: prepared.mimeType,
    body: input.body,
    objectId: idempotentObjectId(input.userId, prepared.idempotencyKey, input.body),
  });

  const prior = await findByKey(stored.key);
  if (prior) {
    // The object belongs to the prior document: never delete it here.
    return replayPriorUpload(prior, input);
  }

  let createdConversationId: string | null = null;
  try {
    let conversationId: string;
    if (existingConversation) {
      conversationId = existingConversation.id;
    } else {
      const created = await store.createConversation({
        userId: input.userId,
        title: input.fileName.slice(0, 80),
        caseFileId: input.caseFileId,
        ...(matterId ? { matterId } : {}),
      });
      createdConversationId = created.id;
      conversationId = created.id;
    }

    const document = await store.createConversationDocument({
      conversationId,
      userId: input.userId,
      storageKey: stored.key,
      fileName: stored.originalFileName || input.fileName,
      mimeType: prepared.mimeType,
      sizeBytes: stored.sizeBytes,
      extractedText: prepared.normalized.text,
      pageCount: prepared.normalized.pageCount,
      extractStatus: prepared.normalized.status,
    });

    return {
      id: document.id,
      conversationId,
      fileName: document.fileName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      extractStatus: document.extractStatus,
      pageCount: document.pageCount,
    };
  } catch (error) {
    // A concurrent request with the same key may have inserted the
    // document first (unique storage_key). If so, the shared object is
    // the winner's: replay it and keep the file.
    const winner = await findByKey(stored.key).catch(() => null);
    if (createdConversationId) {
      await store
        .deleteEmptyOwnedConversation?.(createdConversationId, input.userId)
        .catch(() => undefined);
    }
    if (winner) {
      return replayPriorUpload(winner, input);
    }
    // Deliberately no fileStorage.delete(stored.key): see the doc comment.
    throw error;
  }
}

/**
 * Returns the first upload's result for a repeat -- only in the same
 * context: with a conversationId, that exact conversation; without one, a
 * conversation whose PERSISTED Case and Matter both equal this request's
 * (none = none). Anything else is a 409: a key can never move or link a
 * document into another conversation, Case or Matter.
 */
function replayPriorUpload(
  prior: LegalAiOwnedDocumentByKey,
  input: AttachConversationDocumentInput,
): AttachConversationDocumentResult {
  const sameContext = input.conversationId
    ? prior.conversationId === input.conversationId
    : (prior.conversationCaseFileId ?? null) === (input.caseFileId ?? null) &&
      (prior.conversationMatterId ?? null) === (input.matterId ?? null);
  if (!sameContext) {
    throw new DomainError(IDEMPOTENCY_CONFLICT_MESSAGE, "IDEMPOTENCY_KEY_CONFLICT", 409);
  }
  return {
    id: prior.id,
    conversationId: prior.conversationId,
    fileName: prior.fileName,
    mimeType: prior.mimeType,
    sizeBytes: prior.sizeBytes,
    extractStatus: prior.extractStatus,
    pageCount: prior.pageCount,
    replayed: true,
  };
}

function failedExtractMessage(
  format: LegalAiDocumentFormat,
  timedOut: boolean,
): string {
  if (timedOut) {
    // DOCX extraction (docx-text-extractor.ts) times out independently of
    // OCR and never runs OCR itself — the generic OCR-worded timeout
    // message would be actively misleading for a Word document.
    return format === "docx" ? LEGAL_AI_DOCX_TIMEOUT_MESSAGE : LEGAL_AI_OCR_TIMEOUT_MESSAGE;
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
