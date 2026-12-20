import { NextResponse } from "next/server";

import { DomainError } from "@/domain/errors/domain-error";

/** Work product writes (save / rename / review / archive): 60 / 15 minutes / user.
 * Kept beside the feature (not in rate-limiter.ts) so this slice does not
 * touch the shared limiter module. No AI cost is involved in any write. */
export const MATTER_WORK_PRODUCT_WRITE_RATE_LIMIT = {
  limit: 60,
  windowMs: 15 * 60 * 1000,
};

export function matterWorkProductWriteRateLimitKey(userId: string): string {
  return `matter-work-product-write:${userId}`;
}

/**
 * Maps use-case errors to HTTP. NOT_FOUND and FORBIDDEN both become the
 * same 404 so a guessed matter / work product / message id never reveals
 * whether it exists for someone else.
 */
export function matterWorkProductErrorResponse(
  error: unknown,
  logLabel: string,
): NextResponse {
  if (error instanceof DomainError) {
    if (error.code === "NOT_FOUND" || error.code === "FORBIDDEN") {
      return NextResponse.json(
        { error: "Олдсонгүй.", code: "NOT_FOUND" },
        { status: 404 },
      );
    }
    const status = error.code === "VALIDATION_ERROR" ? 400 : error.statusCode;
    return NextResponse.json({ error: error.message, code: error.code }, { status });
  }
  console.error(`TORE ${logLabel} error:`, error);
  return NextResponse.json(
    { error: "Хүсэлтийг гүйцэтгэхэд алдаа гарлаа.", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body = (await request.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}
