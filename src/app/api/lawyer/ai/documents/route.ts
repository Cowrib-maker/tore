import { NextResponse } from "next/server";

import { LegalAiError } from "@/application/ai/legal-ai.errors";
import { LEGAL_AI_UNSUPPORTED_FORMAT_MESSAGE } from "@/application/ai/legal-ai-document.constants";
import {
  guardLawyerAiHttp,
  recordLawyerFeatureUsage,
} from "@/application/common/guard-lawyer-ai-http";
import { rateLimitHttpResponse } from "@/application/common/rate-limit-http";
import { requireActor } from "@/application/common/require-actor";
import { assertEmailVerified } from "@/application/common/require-verified-email";
import { attachConversationDocumentUseCase } from "@/application/use-cases/ai/attach-conversation-document";
import { requireOwnedCaseFile } from "@/application/use-cases/case-review/assert-access";
import { EntitlementFeature, UserRole } from "@/domain/enums";
import { DomainError } from "@/domain/errors/domain-error";
import { EntitlementError } from "@/domain/errors/entitlement-error";
import { getLegalAiDocumentExtractor } from "@/infrastructure/ai/document-text-extractor";
import { PrismaLegalAiStore } from "@/infrastructure/ai/prisma-legal-ai-store";
import { caseFileRepository } from "@/infrastructure/repositories/prisma-case-file-repository";
import {
  consumeRateLimit,
  LEGAL_AI_DOCUMENT_RATE_LIMIT,
  legalAiDocumentRateLimitKey,
} from "@/infrastructure/security/rate-limiter";
import { getFileStorage } from "@/infrastructure/storage";

const store = new PrismaLegalAiStore();

export async function POST(request: Request) {
  try {
    const actor = await requireActor(UserRole.LAWYER);
    await assertEmailVerified(actor.userId);

    const rate = await consumeRateLimit(
      legalAiDocumentRateLimitKey(actor.userId),
      LEGAL_AI_DOCUMENT_RATE_LIMIT.limit,
      LEGAL_AI_DOCUMENT_RATE_LIMIT.windowMs,
    );
    if (!rate.ok) {
      return rateLimitHttpResponse(rate.retryAfterSeconds);
    }

    const guard = await guardLawyerAiHttp(
      actor,
      EntitlementFeature.DOCUMENT_ANALYSIS,
    );

    const formData = await request.formData();
    const file = formData.get("file");
    const conversationIdRaw = formData.get("conversationId");
    const conversationId =
      typeof conversationIdRaw === "string" && conversationIdRaw.trim()
        ? conversationIdRaw.trim()
        : undefined;
    const caseFileIdRaw = formData.get("caseFileId");
    let caseFileId =
      typeof caseFileIdRaw === "string" && caseFileIdRaw.trim()
        ? caseFileIdRaw.trim()
        : undefined;

    if (caseFileId && !conversationId) {
      await requireOwnedCaseFile(actor, caseFileId, caseFileRepository);
    } else if (caseFileId && conversationId) {
      caseFileId = undefined;
    }

    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json(
        { error: LEGAL_AI_UNSUPPORTED_FORMAT_MESSAGE, code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    const body = new Uint8Array(await file.arrayBuffer());
    const result = await attachConversationDocumentUseCase(
      {
        userId: actor.userId,
        conversationId,
        caseFileId,
        fileName: file.name || "document",
        contentType: file.type,
        body,
        // Stable per selected file across retries; see normalizeUploadIdempotencyKey.
        idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
      },
      {
        store,
        fileStorage: getFileStorage(),
        extractor: getLegalAiDocumentExtractor(),
      },
    );

    // A replayed (repeat) upload attached nothing new: no second usage charge.
    if (!result.replayed) {
      await recordLawyerFeatureUsage(
        guard.usageId,
        EntitlementFeature.DOCUMENT_ANALYSIS,
      );
    }

    return NextResponse.json(
      {
        id: result.id,
        conversationId: result.conversationId,
        fileName: result.fileName,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        extractStatus: result.extractStatus,
        pageCount: result.pageCount,
      },
      {
        status: result.replayed ? 200 : 201,
        ...(result.replayed ? { headers: { "Idempotent-Replayed": "true" } } : {}),
      },
    );
  } catch (error) {
    if (error instanceof EntitlementError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }
    if (error instanceof LegalAiError) {
      return NextResponse.json(
        {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
        },
        { status: error.statusCode },
      );
    }
    if (error instanceof DomainError) {
      const status =
        error.code === "VALIDATION_ERROR" ? 400 : error.statusCode;
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status },
      );
    }

    console.error("TORE Legal AI document upload error:", error);
    return NextResponse.json(
      { error: "Баримт хавсаргахад алдаа гарлаа." },
      { status: 500 },
    );
  }
}
