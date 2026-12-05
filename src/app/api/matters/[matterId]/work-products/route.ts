import { NextResponse } from "next/server";

import { rateLimitHttpResponse } from "@/application/common/rate-limit-http";
import { requireActor } from "@/application/common/require-actor";
import { assertEmailVerified } from "@/application/common/require-verified-email";
import {
  toMatterWorkProductDetailDto,
  toMatterWorkProductSummaryDto,
} from "@/application/use-cases/matters/matter-work-product-dto";
import {
  MATTER_WORK_PRODUCT_WRITE_RATE_LIMIT,
  matterWorkProductErrorResponse,
  matterWorkProductWriteRateLimitKey,
  readJsonObject,
} from "@/application/use-cases/matters/matter-work-product-http";
import {
  listMatterWorkProductsForActor,
  saveMatterWorkProductForActor,
} from "@/application/use-cases/matters/matter-work-products";
import { consumeRateLimit } from "@/infrastructure/security/rate-limiter";

type Context = { params: Promise<{ matterId: string }> };

/** Saved findings of a Matter the actor may view (authorizeMatter "view"). */
export async function GET(_request: Request, context: Context) {
  try {
    const { matterId } = await context.params;
    const actor = await requireActor();
    const rows = await listMatterWorkProductsForActor(actor, matterId);
    return NextResponse.json({ workProducts: rows.map(toMatterWorkProductSummaryDto) });
  } catch (error) {
    return matterWorkProductErrorResponse(error, "Matter work product list");
  }
}

/**
 * Save an existing AI answer to the Matter. The body carries only
 * `sourceMessageId` (+ optional `kind` label and `title`); any `content` or
 * `citations` field is ignored — both are copied server-side from the
 * stored AIMessage after ownership and Matter-membership are verified.
 * 201 when created, 200 with the existing work product when this answer
 * was already saved. No AI model call happens here.
 */
export async function POST(request: Request, context: Context) {
  try {
    const { matterId } = await context.params;
    const actor = await requireActor();
    await assertEmailVerified(actor.userId);

    const rate = await consumeRateLimit(
      matterWorkProductWriteRateLimitKey(actor.userId),
      MATTER_WORK_PRODUCT_WRITE_RATE_LIMIT.limit,
      MATTER_WORK_PRODUCT_WRITE_RATE_LIMIT.windowMs,
    );
    if (!rate.ok) {
      return rateLimitHttpResponse(rate.retryAfterSeconds);
    }

    const body = await readJsonObject(request);
    if (!body) {
      return NextResponse.json(
        { error: "Хүсэлт буруу байна.", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    const result = await saveMatterWorkProductForActor(actor, {
      matterId,
      sourceMessageId: body.sourceMessageId,
      kind: body.kind,
      title: body.title,
    });

    return NextResponse.json(
      {
        created: result.created,
        workProduct: toMatterWorkProductDetailDto(result.workProduct),
      },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return matterWorkProductErrorResponse(error, "Matter work product save");
  }
}
