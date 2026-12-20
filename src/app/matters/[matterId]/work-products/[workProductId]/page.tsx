import Link from "next/link";
import { notFound } from "next/navigation";

import type { ActorContext } from "@/application/common/actor-context";
import { requirePageSession } from "@/application/common/session";
import { toMatterWorkProductDetailDto } from "@/application/use-cases/matters/matter-work-product-dto";
import {
  getMatterWorkProductForActor,
  MATTER_WORK_PRODUCT_TITLE_MAX_LENGTH,
} from "@/application/use-cases/matters/matter-work-products";
import { formatCitationArticleLine } from "@/components/legal-ai/legal-ai-citation-list";
import { MattersShell } from "@/components/matters/matters-shell";
import { MatterWorkProductActions } from "@/components/matters/matter-work-product-actions";
import {
  MATTER_WORK_PRODUCT_KIND_LABELS,
  MATTER_WORK_PRODUCT_STATUS_LABELS,
} from "@/components/matters/matter-work-product-labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { UserRole } from "@/domain/enums";
import { DomainError } from "@/domain/errors/domain-error";

/**
 * Saved finding detail. Access goes through getMatterWorkProductForActor
 * (authorizeMatter "view" + a matter-scoped lookup), so a work product id
 * from another Matter — or a Matter that is not the actor's — 404s exactly
 * like a missing one.
 */
export default async function MatterWorkProductPage({
  params,
}: {
  params: Promise<{ matterId: string; workProductId: string }>;
}) {
  const { matterId, workProductId } = await params;
  const session = await requirePageSession();
  const actor: ActorContext = {
    userId: session.user.id,
    role: session.user.role as UserRole,
  };

  let workProduct;
  try {
    workProduct = toMatterWorkProductDetailDto(
      await getMatterWorkProductForActor(actor, matterId, workProductId),
    );
  } catch (error) {
    if (
      error instanceof DomainError &&
      (error.code === "NOT_FOUND" || error.code === "FORBIDDEN" || error.code === "VALIDATION_ERROR")
    ) {
      notFound();
    }
    throw error;
  }

  return (
    <MattersShell>
      <div className="mx-auto max-w-3xl space-y-5">
        <div>
          <Link
            href={`/matters/${matterId}`}
            className="text-sm text-muted-foreground hover:underline"
          >
            ← Хэрэг рүү буцах
          </Link>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words text-[#0A0F14]">
              {workProduct.title}
            </h1>
            <Badge variant={workProduct.status === "REVIEWED" ? "default" : "outline"}>
              {MATTER_WORK_PRODUCT_STATUS_LABELS[workProduct.status]}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {MATTER_WORK_PRODUCT_KIND_LABELS[workProduct.kind]} · Хадгалсан{" "}
            {workProduct.createdAt.slice(0, 10)}
            {workProduct.reviewedAt
              ? ` · Хянасан ${workProduct.reviewedAt.slice(0, 10)}`
              : ""}
            {workProduct.archivedAt
              ? ` · Архивласан ${workProduct.archivedAt.slice(0, 10)}`
              : ""}
          </p>
        </div>

        <Card>
          <CardContent className="pt-6">
            <MatterWorkProductActions
              key={`${workProduct.status}-${workProduct.title}`}
              matterId={matterId}
              workProductId={workProduct.id}
              title={workProduct.title}
              status={workProduct.status}
              allowedTransitions={workProduct.allowedTransitions}
              titleMaxLength={MATTER_WORK_PRODUCT_TITLE_MAX_LENGTH}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Дүгнэлт</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {workProduct.status === "DRAFT" ? (
              <p className="rounded-lg bg-[#FBF6EA] px-3 py-2 text-xs leading-5 text-[#8A6B2A]">
                Ноорог: AI-ийн боловсруулсан дүгнэлт. Эх сурвалжтай тулгаж хянасны дараа
                “Хянасан” гэж тэмдэглэнэ үү.
              </p>
            ) : null}
            <p className="text-sm leading-6 whitespace-pre-wrap text-[#3D4A57]">
              {workProduct.content}
            </p>
            <p className="text-xs text-muted-foreground">
              Хадгалах үеийн хувилбар (v{workProduct.versionNumber})
              {workProduct.model ? ` · ${workProduct.model}` : ""} ·{" "}
              <Link
                href={`/matters/${matterId}/ai?conversationId=${workProduct.sourceConversationId}`}
                className="text-[#173A66] underline underline-offset-2 hover:text-[#0B1F3A]"
              >
                Эх яриаг нээх
              </Link>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Эх сурвалж ({workProduct.citations.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {workProduct.citations.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Энэ дүгнэлтэд баталгаатай хуулийн эх сурвалж хавсаргагдаагүй. Хуулийн үндэслэлийг
                тусад нь шалгана уу.
              </p>
            ) : (
              <ul className="space-y-4">
                {workProduct.citations.map((citation, index) => {
                  const articleLine = formatCitationArticleLine(citation);
                  return (
                    <li
                      key={`${citation.title}-${index}`}
                      className="space-y-1 border-l-2 border-[#8A6B2A]/40 pl-3 text-[13px] leading-5"
                    >
                      <p className="text-[10px] font-semibold tracking-[0.12em] text-[#8A6B2A]">
                        БАТАЛГААТАЙ ХУУЛИЙН ЭХ СУРВАЛЖ
                      </p>
                      <p className="font-medium text-[#0A0F14]">{citation.title}</p>
                      {articleLine ? <p className="text-[#3F4852]">{articleLine}</p> : null}
                      {citation.excerpt ? (
                        <p className="whitespace-pre-wrap text-[#5B6672]">{citation.excerpt}</p>
                      ) : null}
                      {citation.sourceUrl && /^https?:\/\//i.test(citation.sourceUrl) ? (
                        <a
                          href={citation.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#173A66] underline underline-offset-2 hover:text-[#0B1F3A]"
                        >
                          Эх сурвалжийг нээх ↗
                        </a>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </MattersShell>
  );
}
