import { describe, expect, it } from "vitest";

import {
  authorizeMatter,
  requireOwnedMatter,
  type MatterAction,
} from "@/application/use-cases/matters/assert-access";
import type { Matter } from "@/domain/entities/matter";
import { UserRole } from "@/domain/enums";
import { ForbiddenError, NotFoundError } from "@/domain/errors/domain-error";
import type { MatterRepository } from "@/domain/repositories/matter-repository";

const matter: Matter = {
  id: "matter-1",
  ownerId: "user-1",
  title: "Хэрэг",
  type: "GENERAL",
  description: null,
  status: "ACTIVE",
  createdAt: new Date(),
  updatedAt: new Date(),
};

const repository = {
  findById: async (id: string) => (id === matter.id ? matter : null),
} as unknown as MatterRepository;

const ACTIONS: MatterAction[] = [
  "view",
  "edit",
  "use_ai",
  "save_work_product",
  "review_work_product",
];

describe("authorizeMatter (M1 seam: owner-only for every action)", () => {
  it.each(ACTIONS)("lets the owner %s", async (action) => {
    await expect(
      authorizeMatter({ userId: "user-1", role: UserRole.CLIENT }, "matter-1", action, repository),
    ).resolves.toBe(matter);
  });

  it.each(ACTIONS)("forbids every non-owner, whatever the role, to %s", async (action) => {
    for (const role of [UserRole.CLIENT, UserRole.LAWYER, UserRole.ADMIN]) {
      await expect(
        authorizeMatter({ userId: "user-2", role }, "matter-1", action, repository),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it.each(ACTIONS)("reports a missing Matter as NotFound for %s", async (action) => {
    await expect(
      authorizeMatter({ userId: "user-1", role: UserRole.CLIENT }, "missing", action, repository),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("keeps requireOwnedMatter's pre-M1 behavior exactly", async () => {
    await expect(
      requireOwnedMatter({ userId: "user-1", role: UserRole.CLIENT }, "matter-1", repository),
    ).resolves.toBe(matter);
    await expect(
      requireOwnedMatter({ userId: "user-2", role: UserRole.ADMIN }, "matter-1", repository),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      requireOwnedMatter({ userId: "user-1", role: UserRole.CLIENT }, "missing", repository),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
