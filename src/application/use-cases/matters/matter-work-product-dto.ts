import type {
  MatterWorkProductCitation,
  MatterWorkProductKind,
  MatterWorkProductStatus,
  MatterWorkProductSummary,
  MatterWorkProductWithVersion,
} from "@/domain/entities/matter-work-product";
import { allowedMatterWorkProductTransitions } from "@/domain/services/matter-work-product-status";

/**
 * Client-facing shapes for Matter work products. Dates are ISO strings;
 * user ids and source ids are not exposed (the source conversation link is
 * exposed only as an id the owner can already open).
 */
export type MatterWorkProductSummaryDto = {
  id: string;
  kind: MatterWorkProductKind;
  title: string;
  status: MatterWorkProductStatus;
  excerpt: string;
  citationCount: number;
  createdAt: string;
  reviewedAt: string | null;
};

export type MatterWorkProductDetailDto = {
  id: string;
  matterId: string;
  kind: MatterWorkProductKind;
  title: string;
  status: MatterWorkProductStatus;
  allowedTransitions: MatterWorkProductStatus[];
  sourceConversationId: string;
  content: string;
  citations: MatterWorkProductCitation[];
  versionNumber: number;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  archivedAt: string | null;
};

export function toMatterWorkProductSummaryDto(
  row: MatterWorkProductSummary,
): MatterWorkProductSummaryDto {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    excerpt: row.excerpt,
    citationCount: row.citationCount,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}

export function toMatterWorkProductDetailDto(
  row: MatterWorkProductWithVersion,
): MatterWorkProductDetailDto {
  return {
    id: row.id,
    matterId: row.matterId,
    kind: row.kind,
    title: row.title,
    status: row.status,
    allowedTransitions: [...allowedMatterWorkProductTransitions(row.status)],
    sourceConversationId: row.sourceConversationId,
    content: row.latestVersion.content,
    citations: row.latestVersion.citations,
    versionNumber: row.latestVersion.versionNumber,
    model: row.latestVersion.model,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}
