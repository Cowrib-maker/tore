import { NextResponse } from "next/server";

import { rateLimitHttpResponse } from "@/application/common/rate-limit-http";
import { requireActor } from "@/application/common/require-actor";
import { assertEmailVerified } from "@/application/common/require-verified-email";
import { toMatterWorkProductDetailDto } from "@/application/use-cases/matters/matter-work-product-dto";
import {
  MATTER_WORK_PRODUCT_WRITE_RATE_LIMIT,
  matterWorkProductErrorResponse,
  matterWorkProductWriteRateLimitKey,
  readJsonObject,
} from "@/application/use-cases/matters/matter-work-product-http";
import {
  getMatterWorkProductForActor,
  updateMatterWorkProductForActor,
} from "@/application/use-cases/matters/matter-work-products";
import { consumeRateLimit } from "@/infrastructure/security/rate-limiter";

type Context = { params: Promise<{ matterId: string; workProductId: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    const { matterId, workProductId } = await context.params;
    const actor = await requireActor();
    const row = await getMatterWorkProductForActor(actor, matterId, workProductId);
    return NextResponse.json({ workProduct: toMatterWorkProductDetailDto(row) });
  } catch (error) {
    return matterWorkProductErrorResponse(error, "Matter work product read");
  }
}

/**
 * Rename (`title`) and/or change `status` along the fixed lifecycle
 * (DRAFT ⇄ REVIEWED, DRAFT|REVIEWED → ARCHIVED, ARCHIVED → DRAFT). Content
 * and citations are immutable and any such field in the body is ignored.
 * An invalid transition returns 409.
 */
export async function PATCH(request: Request, context: Context) {
  try {
    const { matterId, workProductId } = await context.params;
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

    const row = await updateMatterWorkProductForActor(actor, matterId, workProductId, {
      title: body.title,
      status: body.status,
    });
    return NextResponse.json({ workProduct: toMatterWorkProductDetailDto(row) });
  } catch (error) {
    return matterWorkProductErrorResponse(error, "Matter work product update");
  }
}
