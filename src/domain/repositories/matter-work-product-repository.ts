import type {
  CreateMatterWorkProductInput,
  MatterWorkProduct,
  MatterWorkProductSourceMessage,
  MatterWorkProductSummary,
  MatterWorkProductWithVersion,
  UpdateMatterWorkProductPatch,
} from "@/domain/entities/matter-work-product";

export interface MatterWorkProductRepository {
  /** Reads one AIMessage with its conversation link and stored citations. */
  findSourceMessage(messageId: string): Promise<MatterWorkProductSourceMessage | null>;
  findByMatterAndSourceMessage(
    matterId: string,
    sourceMessageId: string,
  ): Promise<MatterWorkProduct | null>;
  /**
   * Creates the work product and its version 1 atomically. Throws
   * ConflictError when (matterId, sourceMessageId) already exists — the
   * database unique constraint is the race-safe duplicate backstop.
   */
  createWithFirstVersion(
    input: CreateMatterWorkProductInput,
  ): Promise<MatterWorkProductWithVersion>;
  listByMatterId(matterId: string): Promise<MatterWorkProductSummary[]>;
  /** Scoped by matterId so an id from another Matter is never returned. */
  findInMatter(
    matterId: string,
    workProductId: string,
  ): Promise<MatterWorkProductWithVersion | null>;
  update(
    workProductId: string,
    patch: UpdateMatterWorkProductPatch,
  ): Promise<MatterWorkProductWithVersion>;
}
