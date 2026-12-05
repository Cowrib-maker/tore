import type {
  MatterWorkProductKind,
  MatterWorkProductStatus,
} from "@/domain/entities/matter-work-product";

export const MATTER_WORK_PRODUCT_STATUS_LABELS: Record<MatterWorkProductStatus, string> = {
  DRAFT: "Ноорог",
  REVIEWED: "Хянасан",
  ARCHIVED: "Архивласан",
};

export const MATTER_WORK_PRODUCT_KIND_LABELS: Record<MatterWorkProductKind, string> = {
  RESEARCH_MEMO: "Хуулийн судалгаа",
  AI_ANSWER: "AI хариулт",
};

/** Button label for moving TO a status from the current one. */
export function matterWorkProductTransitionLabel(
  from: MatterWorkProductStatus,
  to: MatterWorkProductStatus,
): string {
  if (to === "REVIEWED") return "Хянасан гэж тэмдэглэх";
  if (to === "ARCHIVED") return "Архивлах";
  return from === "ARCHIVED" ? "Сэргээх" : "Ноорог руу буцаах";
}
