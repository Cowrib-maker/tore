import { describe, expect, it } from "vitest";

import type { MatterWorkProductStatus } from "@/domain/entities/matter-work-product";
import {
  canRenameMatterWorkProduct,
  canTransitionMatterWorkProduct,
  MATTER_WORK_PRODUCT_STATUSES,
} from "@/domain/services/matter-work-product-status";

const ALLOWED = new Set([
  "DRAFT->REVIEWED",
  "DRAFT->ARCHIVED",
  "REVIEWED->DRAFT",
  "REVIEWED->ARCHIVED",
  "ARCHIVED->DRAFT",
]);

describe("matter work product status transitions", () => {
  it("allows exactly the documented transitions (full matrix)", () => {
    for (const from of MATTER_WORK_PRODUCT_STATUSES) {
      for (const to of MATTER_WORK_PRODUCT_STATUSES) {
        expect(
          canTransitionMatterWorkProduct(from, to),
          `${from} -> ${to}`,
        ).toBe(ALLOWED.has(`${from}->${to}`));
      }
    }
  });

  it("only archived work products are read-only for rename", () => {
    const renamable: Record<MatterWorkProductStatus, boolean> = {
      DRAFT: true,
      REVIEWED: true,
      ARCHIVED: false,
    };
    for (const status of MATTER_WORK_PRODUCT_STATUSES) {
      expect(canRenameMatterWorkProduct(status)).toBe(renamable[status]);
    }
  });
});
