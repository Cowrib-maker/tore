/**
 * TORE NEXT M1 — Work Product v1 ("Matter Findings"). A persistent,
 * reviewable piece of legal work saved to a Matter. See the Prisma schema
 * comment on `MatterWorkProduct` and docs/architecture/adr-009-matter-work-products.md.
 */

export type MatterWorkProductKind = "RESEARCH_MEMO" | "AI_ANSWER";

export type MatterWorkProductStatus = "DRAFT" | "REVIEWED" | "ARCHIVED";

export const MATTER_WORK_PRODUCT_KINDS: readonly MatterWorkProductKind[] = [
  "RESEARCH_MEMO",
  "AI_ANSWER",
];

/**
 * The one citation shape a work product stores. V1 only snapshots verified
 * legal authorities (every AICitation row is written from the verified
 * authority pipeline); MATTER_DOCUMENT / FIRM_KNOWLEDGE are added by later
 * milestones when a generator actually produces them.
 *
 * Client-safe by construction: never archive hashes, storage keys, engine
 * node ids or document version ids.
 */
export type MatterWorkProductCitation = {
  citationType: "VERIFIED_LEGAL_SOURCE";
  sourceType: string;
  title: string;
  article: string | null;
  paragraph: string | null;
  sourceUrl: string | null;
  excerpt: string | null;
};

export type MatterWorkProductVersion = {
  id: string;
  versionNumber: number;
  content: string;
  citations: MatterWorkProductCitation[];
  provider: string | null;
  model: string | null;
  createdByUserId: string;
  createdAt: Date;
};

export type MatterWorkProduct = {
  id: string;
  matterId: string;
  kind: MatterWorkProductKind;
  title: string;
  status: MatterWorkProductStatus;
  sourceConversationId: string;
  sourceMessageId: string;
  createdByUserId: string;
  reviewedByUserId: string | null;
  reviewedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A work product plus its latest (V1: only) version. */
export type MatterWorkProductWithVersion = MatterWorkProduct & {
  latestVersion: MatterWorkProductVersion;
};

/** List row — no full content, only what the matter page list needs. */
export type MatterWorkProductSummary = MatterWorkProduct & {
  citationCount: number;
  excerpt: string;
};

/**
 * The persisted source a work product may be copied from: one AIMessage
 * plus its conversation's ownership/matter link and its stored citations.
 * Everything here is read from the database, never from the request body.
 */
export type MatterWorkProductSourceMessage = {
  messageId: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  provider: string | null;
  model: string | null;
  createdAt: Date;
  conversationId: string;
  conversationUserId: string | null;
  conversationMatterId: string | null;
  /** The USER message immediately preceding this one, if any — used only
   * to derive a default title. */
  precedingUserMessage: string | null;
  citations: {
    id: string;
    title: string;
    sourceType: string;
    sourceUrl: string | null;
    reference: string | null;
    excerpt: string | null;
  }[];
};

export type CreateMatterWorkProductInput = {
  matterId: string;
  kind: MatterWorkProductKind;
  title: string;
  sourceConversationId: string;
  sourceMessageId: string;
  createdByUserId: string;
  content: string;
  citations: MatterWorkProductCitation[];
  provider: string | null;
  model: string | null;
};

export type UpdateMatterWorkProductPatch = {
  title?: string;
  status?: MatterWorkProductStatus;
  reviewedByUserId?: string | null;
  reviewedAt?: Date | null;
  archivedAt?: Date | null;
};
