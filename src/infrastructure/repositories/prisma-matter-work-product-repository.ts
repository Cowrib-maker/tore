import type { Prisma } from "@/generated/prisma/client";
import type {
  CreateMatterWorkProductInput,
  MatterWorkProduct,
  MatterWorkProductCitation,
  MatterWorkProductKind,
  MatterWorkProductSourceMessage,
  MatterWorkProductStatus,
  MatterWorkProductSummary,
  MatterWorkProductVersion,
  MatterWorkProductWithVersion,
  UpdateMatterWorkProductPatch,
} from "@/domain/entities/matter-work-product";
import type { MatterWorkProductRepository } from "@/domain/repositories/matter-work-product-repository";
import { getPrismaClient } from "@/infrastructure/database/prisma-client";
import { mapUniqueViolation } from "@/infrastructure/database/prisma-errors";

const LIST_EXCERPT_CHARS = 240;

const LATEST_VERSION = {
  orderBy: { versionNumber: "desc" as const },
  take: 1,
};

type WorkProductRow = Prisma.MatterWorkProductGetPayload<Record<string, never>>;
type VersionRow = Prisma.MatterWorkProductVersionGetPayload<Record<string, never>>;

/** Defensive read of the stored JSON snapshot — malformed items are dropped,
 * never rendered as half-shaped citations. */
export function parseStoredWorkProductCitations(value: unknown): MatterWorkProductCitation[] {
  if (!Array.isArray(value)) return [];
  const result: MatterWorkProductCitation[] = [];
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (row.citationType !== "VERIFIED_LEGAL_SOURCE" || typeof row.title !== "string") continue;
    result.push({
      citationType: "VERIFIED_LEGAL_SOURCE",
      sourceType: str(row.sourceType) ?? "legal-source",
      title: row.title,
      article: str(row.article),
      paragraph: str(row.paragraph),
      sourceUrl: str(row.sourceUrl),
      excerpt: str(row.excerpt),
    });
  }
  return result;
}

function mapWorkProduct(row: WorkProductRow): MatterWorkProduct {
  return {
    id: row.id,
    matterId: row.matterId,
    kind: row.kind as MatterWorkProductKind,
    title: row.title,
    status: row.status as MatterWorkProductStatus,
    sourceConversationId: row.sourceConversationId,
    sourceMessageId: row.sourceMessageId,
    createdByUserId: row.createdByUserId,
    reviewedByUserId: row.reviewedByUserId,
    reviewedAt: row.reviewedAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapVersion(row: VersionRow): MatterWorkProductVersion {
  return {
    id: row.id,
    versionNumber: row.versionNumber,
    content: row.content,
    citations: parseStoredWorkProductCitations(row.citations),
    provider: row.provider,
    model: row.model,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
  };
}

function mapWithVersion(
  row: WorkProductRow & { versions: VersionRow[] },
): MatterWorkProductWithVersion {
  const latest = row.versions[0];
  if (!latest) {
    // Every work product is created together with version 1 in one
    // transaction, so this is a data-integrity failure, not a user error.
    throw new Error(`MatterWorkProduct ${row.id} has no version`);
  }
  return { ...mapWorkProduct(row), latestVersion: mapVersion(latest) };
}

export class PrismaMatterWorkProductRepository implements MatterWorkProductRepository {
  async findSourceMessage(messageId: string): Promise<MatterWorkProductSourceMessage | null> {
    const db = getPrismaClient();
    const row = await db.aIMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        role: true,
        content: true,
        provider: true,
        model: true,
        createdAt: true,
        conversationId: true,
        conversation: { select: { userId: true, matterId: true } },
        citations: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            title: true,
            sourceType: true,
            sourceUrl: true,
            reference: true,
            excerpt: true,
          },
        },
      },
    });
    if (!row) return null;

    const preceding = await db.aIMessage.findFirst({
      where: {
        conversationId: row.conversationId,
        role: "USER",
        createdAt: { lte: row.createdAt },
      },
      orderBy: { createdAt: "desc" },
      select: { content: true },
    });

    return {
      messageId: row.id,
      role: row.role,
      content: row.content,
      provider: row.provider,
      model: row.model,
      createdAt: row.createdAt,
      conversationId: row.conversationId,
      conversationUserId: row.conversation.userId,
      conversationMatterId: row.conversation.matterId,
      precedingUserMessage: preceding?.content ?? null,
      citations: row.citations,
    };
  }

  async findByMatterAndSourceMessage(
    matterId: string,
    sourceMessageId: string,
  ): Promise<MatterWorkProduct | null> {
    const db = getPrismaClient();
    const row = await db.matterWorkProduct.findUnique({
      where: { matterId_sourceMessageId: { matterId, sourceMessageId } },
    });
    return row ? mapWorkProduct(row) : null;
  }

  async createWithFirstVersion(
    input: CreateMatterWorkProductInput,
  ): Promise<MatterWorkProductWithVersion> {
    const db = getPrismaClient();
    try {
      // A nested create is a single transaction: the work product never
      // exists without its version 1.
      const row = await db.matterWorkProduct.create({
        data: {
          matterId: input.matterId,
          kind: input.kind,
          title: input.title,
          sourceConversationId: input.sourceConversationId,
          sourceMessageId: input.sourceMessageId,
          createdByUserId: input.createdByUserId,
          versions: {
            create: {
              versionNumber: 1,
              content: input.content,
              citations: input.citations as unknown as Prisma.InputJsonValue,
              provider: (input.provider ?? null) as VersionRow["provider"],
              model: input.model,
              createdByUserId: input.createdByUserId,
            },
          },
        },
        include: { versions: LATEST_VERSION },
      });
      return mapWithVersion(row);
    } catch (error) {
      return mapUniqueViolation(error, "Энэ хариулт энэ хэрэгт аль хэдийн хадгалагдсан байна.");
    }
  }

  async listByMatterId(matterId: string): Promise<MatterWorkProductSummary[]> {
    const db = getPrismaClient();
    const rows = await db.matterWorkProduct.findMany({
      where: { matterId },
      orderBy: { createdAt: "desc" },
      include: {
        versions: {
          ...LATEST_VERSION,
          select: { content: true, citations: true },
        },
      },
    });
    return rows.map((row) => {
      const latest = row.versions[0];
      const content = latest?.content ?? "";
      return {
        ...mapWorkProduct(row),
        citationCount: parseStoredWorkProductCitations(latest?.citations).length,
        excerpt:
          content.length > LIST_EXCERPT_CHARS
            ? `${content.slice(0, LIST_EXCERPT_CHARS).trimEnd()}…`
            : content,
      };
    });
  }

  async findInMatter(
    matterId: string,
    workProductId: string,
  ): Promise<MatterWorkProductWithVersion | null> {
    const db = getPrismaClient();
    const row = await db.matterWorkProduct.findFirst({
      where: { id: workProductId, matterId },
      include: { versions: LATEST_VERSION },
    });
    return row ? mapWithVersion(row) : null;
  }

  async update(
    workProductId: string,
    patch: UpdateMatterWorkProductPatch,
  ): Promise<MatterWorkProductWithVersion> {
    const db = getPrismaClient();
    const row = await db.matterWorkProduct.update({
      where: { id: workProductId },
      data: {
        title: patch.title,
        status: patch.status,
        reviewedByUserId: patch.reviewedByUserId,
        reviewedAt: patch.reviewedAt,
        archivedAt: patch.archivedAt,
      },
      include: { versions: LATEST_VERSION },
    });
    return mapWithVersion(row);
  }
}

export const matterWorkProductRepository = new PrismaMatterWorkProductRepository();
