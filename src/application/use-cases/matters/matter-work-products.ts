import { toSafeLegalAiCitation } from "@/application/ai/legal-ai-citation";
import type { ActorContext } from "@/application/common/actor-context";
import {
  MATTER_WORK_PRODUCT_KINDS,
  type MatterWorkProductCitation,
  type MatterWorkProductKind,
  type MatterWorkProductSourceMessage,
  type MatterWorkProductStatus,
  type MatterWorkProductSummary,
  type MatterWorkProductWithVersion,
  type UpdateMatterWorkProductPatch,
} from "@/domain/entities/matter-work-product";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/domain/errors/domain-error";
import type { MatterRepository } from "@/domain/repositories/matter-repository";
import type { MatterWorkProductRepository } from "@/domain/repositories/matter-work-product-repository";
import {
  canRenameMatterWorkProduct,
  canTransitionMatterWorkProduct,
  MATTER_WORK_PRODUCT_STATUSES,
} from "@/domain/services/matter-work-product-status";
import { stripLegalHtmlTags } from "@/engine/knowledge/repository/article-search";
import {
  matterRepository,
  matterWorkProductRepository,
} from "@/infrastructure/repositories";

import { authorizeMatter } from "./assert-access";

export const MATTER_WORK_PRODUCT_TITLE_MAX_LENGTH = 200;
const DEFAULT_TITLE_MAX_LENGTH = 120;
const CITATION_EXCERPT_MAX_LENGTH = 1500;
const ID_MAX_LENGTH = 64;
const DEFAULT_TITLE = "AI дүгнэлт";

export type MatterWorkProductDeps = {
  matterRepository: MatterRepository;
  workProductRepository: MatterWorkProductRepository;
  now: () => Date;
};

function defaultDeps(): MatterWorkProductDeps {
  return {
    matterRepository,
    workProductRepository: matterWorkProductRepository,
    now: () => new Date(),
  };
}

function normalizeTitle(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new ValidationError("Гарчиг буруу байна.");
  }
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) {
    throw new ValidationError("Гарчиг хоосон байж болохгүй.");
  }
  if (title.length > MATTER_WORK_PRODUCT_TITLE_MAX_LENGTH) {
    throw new ValidationError(
      `Гарчиг ${MATTER_WORK_PRODUCT_TITLE_MAX_LENGTH} тэмдэгтээс хэтрэхгүй байх ёстой.`,
    );
  }
  return title;
}

function defaultTitleFrom(source: MatterWorkProductSourceMessage): string {
  const question = source.precedingUserMessage?.replace(/\s+/g, " ").trim();
  if (!question) return DEFAULT_TITLE;
  return question.length > DEFAULT_TITLE_MAX_LENGTH
    ? `${question.slice(0, DEFAULT_TITLE_MAX_LENGTH).trimEnd()}…`
    : question;
}

function parseKind(raw: unknown): MatterWorkProductKind {
  if (raw === undefined || raw === null) return "AI_ANSWER";
  if (
    typeof raw === "string" &&
    (MATTER_WORK_PRODUCT_KINDS as readonly string[]).includes(raw)
  ) {
    return raw as MatterWorkProductKind;
  }
  throw new ValidationError("Дүгнэлтийн төрөл буруу байна.");
}

function parseId(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > ID_MAX_LENGTH) {
    throw new ValidationError(`${label} буруу байна.`);
  }
  return raw.trim();
}

/**
 * Builds the frozen citation snapshot from the AICitation rows stored for
 * the source message. Uses the same toSafeLegalAiCitation normalisation
 * the chat/research responses use (so article/paragraph pinpoints match
 * what the user reviewed), and keeps the verified excerpt (HTML stripped,
 * capped) — but never the raw `reference`, which carries engine document/
 * node ids.
 */
export function snapshotCitations(
  citations: MatterWorkProductSourceMessage["citations"],
): MatterWorkProductCitation[] {
  return citations.map((row) => {
    const safe = toSafeLegalAiCitation(row.id, {
      title: row.title,
      sourceType: row.sourceType,
      sourceUrl: row.sourceUrl,
      reference: row.reference,
    });
    const excerpt = row.excerpt ? stripLegalHtmlTags(row.excerpt).trim() : "";
    return {
      citationType: "VERIFIED_LEGAL_SOURCE",
      sourceType: safe.sourceType,
      title: safe.title,
      article: safe.article,
      paragraph: safe.paragraph,
      sourceUrl: safe.sourceUrl,
      excerpt: excerpt
        ? excerpt.length > CITATION_EXCERPT_MAX_LENGTH
          ? `${excerpt.slice(0, CITATION_EXCERPT_MAX_LENGTH).trimEnd()}…`
          : excerpt
        : null,
    };
  });
}

export type SaveMatterWorkProductInput = {
  matterId: string;
  /** Only the id of an already-persisted AIMessage — content and citations
   * are never accepted from the client. */
  sourceMessageId: unknown;
  kind?: unknown;
  title?: unknown;
};

export type SaveMatterWorkProductResult = {
  created: boolean;
  workProduct: MatterWorkProductWithVersion;
};

/**
 * Saves an AI answer to a Matter as a DRAFT work product.
 *
 * Verified server-side, in order: the actor may save to this Matter
 * (authorizeMatter); the source message exists; its conversation belongs
 * to THIS Matter and to the actor (a message from another Matter or user
 * fails exactly like a missing one); it is an ASSISTANT message with
 * content. Content and citations are then copied from the database.
 *
 * Idempotent per (matter, message): saving the same answer again returns
 * the existing work product with `created: false` — including when two
 * saves race and the database unique constraint rejects the second.
 */
export async function saveMatterWorkProductForActor(
  actor: ActorContext,
  input: SaveMatterWorkProductInput,
  deps: MatterWorkProductDeps = defaultDeps(),
): Promise<SaveMatterWorkProductResult> {
  await authorizeMatter(actor, input.matterId, "save_work_product", deps.matterRepository);

  const sourceMessageId = parseId(input.sourceMessageId, "Хариултын дугаар");
  const kind = parseKind(input.kind);
  const requestedTitle = normalizeTitle(input.title);

  const source = await deps.workProductRepository.findSourceMessage(sourceMessageId);
  if (
    !source ||
    source.conversationMatterId !== input.matterId ||
    source.conversationUserId !== actor.userId
  ) {
    throw new NotFoundError("AIMessage", sourceMessageId);
  }
  if (source.role !== "ASSISTANT") {
    throw new ValidationError("Зөвхөн AI-ийн хариултыг хэрэгт хадгалах боломжтой.");
  }
  const content = source.content.trim();
  if (!content) {
    throw new ValidationError("Хоосон хариултыг хадгалах боломжгүй.");
  }

  const existing = await deps.workProductRepository.findByMatterAndSourceMessage(
    input.matterId,
    sourceMessageId,
  );
  if (existing) {
    return { created: false, workProduct: await loadOrFail(deps, input.matterId, existing.id) };
  }

  try {
    const workProduct = await deps.workProductRepository.createWithFirstVersion({
      matterId: input.matterId,
      kind,
      title: requestedTitle ?? defaultTitleFrom(source),
      sourceConversationId: source.conversationId,
      sourceMessageId,
      createdByUserId: actor.userId,
      content,
      citations: snapshotCitations(source.citations),
      provider: source.provider,
      model: source.model,
    });
    return { created: true, workProduct };
  } catch (error) {
    if (error instanceof ConflictError) {
      const raced = await deps.workProductRepository.findByMatterAndSourceMessage(
        input.matterId,
        sourceMessageId,
      );
      if (raced) {
        return { created: false, workProduct: await loadOrFail(deps, input.matterId, raced.id) };
      }
    }
    throw error;
  }
}

async function loadOrFail(
  deps: MatterWorkProductDeps,
  matterId: string,
  workProductId: string,
): Promise<MatterWorkProductWithVersion> {
  const row = await deps.workProductRepository.findInMatter(matterId, workProductId);
  if (!row) {
    throw new NotFoundError("MatterWorkProduct", workProductId);
  }
  return row;
}

export async function listMatterWorkProductsForActor(
  actor: ActorContext,
  matterId: string,
  deps: MatterWorkProductDeps = defaultDeps(),
): Promise<MatterWorkProductSummary[]> {
  await authorizeMatter(actor, matterId, "view", deps.matterRepository);
  return deps.workProductRepository.listByMatterId(matterId);
}

export async function getMatterWorkProductForActor(
  actor: ActorContext,
  matterId: string,
  workProductId: string,
  deps: MatterWorkProductDeps = defaultDeps(),
): Promise<MatterWorkProductWithVersion> {
  await authorizeMatter(actor, matterId, "view", deps.matterRepository);
  return loadOrFail(deps, matterId, parseId(workProductId, "Дүгнэлтийн дугаар"));
}

export type UpdateMatterWorkProductInput = {
  title?: unknown;
  status?: unknown;
};

function parseStatus(raw: unknown): MatterWorkProductStatus | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (
    typeof raw === "string" &&
    (MATTER_WORK_PRODUCT_STATUSES as readonly string[]).includes(raw)
  ) {
    return raw as MatterWorkProductStatus;
  }
  throw new ValidationError("Төлөв буруу байна.");
}

/**
 * Rename and/or move a work product through its fixed lifecycle
 * (matter-work-product-status.ts). Content and citations are immutable
 * here — there is no way to change them through this use case.
 */
export async function updateMatterWorkProductForActor(
  actor: ActorContext,
  matterId: string,
  workProductId: string,
  input: UpdateMatterWorkProductInput,
  deps: MatterWorkProductDeps = defaultDeps(),
): Promise<MatterWorkProductWithVersion> {
  const status = parseStatus(input.status);
  const title = normalizeTitle(input.title);
  if (status === undefined && title === undefined) {
    throw new ValidationError("Өөрчлөх мэдээлэл алга.");
  }

  await authorizeMatter(
    actor,
    matterId,
    status !== undefined ? "review_work_product" : "edit",
    deps.matterRepository,
  );
  const current = await loadOrFail(deps, matterId, parseId(workProductId, "Дүгнэлтийн дугаар"));

  const patch: UpdateMatterWorkProductPatch = {};

  if (title !== undefined && title !== current.title) {
    if (!canRenameMatterWorkProduct(current.status)) {
      throw new ConflictError("Архивласан дүгнэлтийн гарчгийг өөрчлөх боломжгүй.");
    }
    patch.title = title;
  }

  if (status !== undefined) {
    if (!canTransitionMatterWorkProduct(current.status, status)) {
      throw new ConflictError("Энэ төлөвт шилжүүлэх боломжгүй.");
    }
    patch.status = status;
    if (status === "REVIEWED") {
      patch.reviewedByUserId = actor.userId;
      patch.reviewedAt = deps.now();
      patch.archivedAt = null;
    } else if (status === "DRAFT") {
      patch.reviewedByUserId = null;
      patch.reviewedAt = null;
      patch.archivedAt = null;
    } else {
      patch.archivedAt = deps.now();
    }
  }

  if (Object.keys(patch).length === 0) {
    return current;
  }
  return deps.workProductRepository.update(current.id, patch);
}
