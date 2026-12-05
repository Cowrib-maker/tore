import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/infrastructure/database/prisma";
import { entitlementUsageRepository } from "@/infrastructure/repositories";

/**
 * Real-Postgres proof for the Phase 4F billing 500: concurrent first-of-period
 * getOrCreate calls must converge on one entitlement_usages row with no P2002,
 * and usage accounting on that row must stay exact.
 */
const RACERS = 12;
const tag = randomUUID().slice(0, 8);
const users: string[] = [];
const periodStart = new Date("2026-12-01T00:00:00.000Z");

async function makeLawyer(n: number): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `eu-${tag}-${n}@race.test`, role: "LAWYER", status: "ACTIVE", name: `EU ${n}` },
  });
  users.push(user.id);
  return user.id;
}

afterAll(async () => {
  await prisma.entitlementUsage.deleteMany({ where: { userId: { in: users } } });
  await prisma.subscription.deleteMany({ where: { ownerUserId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe("entitlement usage under concurrency (real Postgres)", () => {
  it(`${RACERS} simultaneous getOrCreate calls succeed and converge on one row`, async () => {
    const userId = await makeLawyer(1);
    const settled = await Promise.allSettled(
      Array.from({ length: RACERS }, () => entitlementUsageRepository.getOrCreate({ userId, periodStart })),
    );
    const rejected = settled.filter((r) => r.status === "rejected");
    expect(rejected).toEqual([]);
    const ids = settled.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id);
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.entitlementUsage.count({ where: { userId } })).toBe(1);
  });

  it("racing getOrCreate + increments keep exact usage counts", async () => {
    const userId = await makeLawyer(2);
    await Promise.all(
      Array.from({ length: RACERS }, async () => {
        const usage = await entitlementUsageRepository.getOrCreate({ userId, periodStart });
        await entitlementUsageRepository.increment(usage.id, { caseAnalysisCount: 1, inputTokens: 10 });
      }),
    );
    const row = await prisma.entitlementUsage.findUniqueOrThrow({
      where: { userId_periodStart: { userId, periodStart } },
    });
    expect(row.caseAnalysisCount).toBe(RACERS);
    expect(row.inputTokens).toBe(RACERS * 10);
  });

  it("subscriptionId: created with the given one, re-linked only when one is given, never cleared (same as the old upsert)", async () => {
    const userId = await makeLawyer(3);
    // One ACTIVE SOLO per owner is a schema rule; the second is a renewal record.
    const subscription = (n: number, status: "ACTIVE" | "EXPIRED") =>
      prisma.subscription.create({
        data: {
          ownerUserId: userId,
          planCode: "SOLO",
          status,
          seatLimit: 1,
          currentPeriodStart: periodStart,
          currentPeriodEnd: new Date(periodStart.getTime() + n * 86_400_000),
        },
      });
    const subA = await subscription(30, "ACTIVE");
    const subB = await subscription(31, "EXPIRED");
    const created = await entitlementUsageRepository.getOrCreate({ userId, subscriptionId: subA.id, periodStart });
    expect(created.subscriptionId).toBe(subA.id);
    await entitlementUsageRepository.increment(created.id, { legalAiQueryCount: 3 });
    const withoutSub = await entitlementUsageRepository.getOrCreate({ userId, periodStart });
    expect(withoutSub.subscriptionId).toBe(subA.id);
    const relinked = await entitlementUsageRepository.getOrCreate({ userId, subscriptionId: subB.id, periodStart });
    expect(relinked.id).toBe(created.id);
    expect(relinked.subscriptionId).toBe(subB.id);
    expect(relinked.legalAiQueryCount).toBe(3);
  });

  it("billing limit unchanged under concurrency: exactly `limit` of many parallel reservations succeed", async () => {
    const userId = await makeLawyer(4);
    const usage = await entitlementUsageRepository.getOrCreate({ userId, periodStart });
    const limit = 5;
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => entitlementUsageRepository.tryReserveLegalAiQuery(usage.id, limit)),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(limit);
    const row = await prisma.entitlementUsage.findUniqueOrThrow({ where: { id: usage.id } });
    expect(row.legalAiQueryCount).toBe(limit);
  });

  it("an unknown subscription id is a real error, not swallowed (FK violation)", async () => {
    const userId = await makeLawyer(5);
    await expect(
      entitlementUsageRepository.getOrCreate({ userId, subscriptionId: `missing-sub-${tag}`, periodStart }),
    ).rejects.toThrow();
  });

  it("does not swallow unrelated errors (foreign-key violation for a missing user)", async () => {
    await expect(
      entitlementUsageRepository.getOrCreate({ userId: `missing-${tag}`, periodStart }),
    ).rejects.toThrow();
  });
});
