import { describe, expect, it } from "vitest";

import type { PrismaDbClient } from "@/infrastructure/database/prisma-client";
import { PrismaEntitlementUsageRepository } from "@/infrastructure/repositories/prisma-entitlement-usage-repository";

/**
 * Phase 4F defect: GET /api/lawyer/billing answered 500 on the first workspace
 * load because concurrent `entitlementUsage.upsert` calls both INSERTed and one
 * hit P2002 on (user_id, period_start). getOrCreate now issues
 * INSERT … ON CONFLICT DO NOTHING (createMany + skipDuplicates) and then reads.
 *
 * The fake below models the database contract those calls rely on — a unique
 * (userId, periodStart) key, skipDuplicates semantics, and every call yielding
 * to the event loop so concurrent callers interleave. The real-Postgres proof
 * lives in tests/db/entitlement-usage-concurrency.db.test.ts.
 */
type Row = {
  id: string;
  userId: string;
  subscriptionId: string | null;
  periodStart: Date;
  caseAnalysisCount: number;
  documentAnalysisCount: number;
  legalAiQueryCount: number;
  inputTokens: number;
  outputTokens: number;
  updatedAt: Date;
};

type Where = { userId_periodStart: { userId: string; periodStart: Date } };

function fakeDb(options: { createManyError?: Error } = {}) {
  const rows = new Map<string, Row>();
  const calls: string[] = [];
  let seq = 0;
  const key = (userId: string, periodStart: Date) => `${userId}|${periodStart.toISOString()}`;
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const find = (where: Where) =>
    rows.get(key(where.userId_periodStart.userId, where.userId_periodStart.periodStart));

  const entitlementUsage = {
    async upsert() {
      calls.push("upsert");
      throw new Error("getOrCreate must not use upsert (SELECT-then-INSERT race)");
    },
    async createMany(args: {
      data: Array<{ userId: string; subscriptionId: string | null; periodStart: Date }>;
      skipDuplicates?: boolean;
    }) {
      calls.push("createMany");
      await tick();
      if (options.createManyError) throw options.createManyError;
      let count = 0;
      for (const data of args.data) {
        const k = key(data.userId, data.periodStart);
        if (rows.has(k)) {
          if (!args.skipDuplicates) throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
          continue;
        }
        seq += 1;
        rows.set(k, {
          id: `usage-${seq}`,
          userId: data.userId,
          subscriptionId: data.subscriptionId,
          periodStart: data.periodStart,
          caseAnalysisCount: 0,
          documentAnalysisCount: 0,
          legalAiQueryCount: 0,
          inputTokens: 0,
          outputTokens: 0,
          updatedAt: new Date(0),
        });
        count += 1;
      }
      return { count };
    },
    async findUniqueOrThrow(args: { where: Where }) {
      calls.push("findUniqueOrThrow");
      await tick();
      const row = find(args.where);
      if (!row) throw new Error("No record found");
      return { ...row };
    },
    async update(args: { where: Where; data: { subscriptionId: string } }) {
      calls.push("update");
      await tick();
      const row = find(args.where);
      if (!row) throw new Error("No record found");
      row.subscriptionId = args.data.subscriptionId;
      return { ...row };
    },
  };
  return { db: { entitlementUsage } as unknown as PrismaDbClient, rows, calls };
}

const periodStart = new Date("2026-12-01T00:00:00.000Z");

describe("PrismaEntitlementUsageRepository.getOrCreate", () => {
  it("converges 10 concurrent first-of-period calls on one row, with no error", async () => {
    const { db, rows, calls } = fakeDb();
    const repo = new PrismaEntitlementUsageRepository(db);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => repo.getOrCreate({ userId: "lawyer-1", periodStart })),
    );
    expect(new Set(results.map((usage) => usage.id)).size).toBe(1);
    expect(rows.size).toBe(1);
    expect(calls).not.toContain("upsert");
  });

  it("creates a fresh ledger with zero usage and the given subscription", async () => {
    const { db } = fakeDb();
    const usage = await new PrismaEntitlementUsageRepository(db).getOrCreate({
      userId: "lawyer-1",
      subscriptionId: "sub-1",
      periodStart,
    });
    expect(usage).toMatchObject({
      userId: "lawyer-1",
      subscriptionId: "sub-1",
      caseAnalysisCount: 0,
      documentAnalysisCount: 0,
      legalAiQueryCount: 0,
    });
  });

  it("keeps existing counters and only re-links the subscription when one is given (same as the old upsert)", async () => {
    const { db, rows } = fakeDb();
    const repo = new PrismaEntitlementUsageRepository(db);
    const first = await repo.getOrCreate({ userId: "lawyer-1", periodStart });
    rows.get(`lawyer-1|${periodStart.toISOString()}`)!.legalAiQueryCount = 7;

    const withoutSub = await repo.getOrCreate({ userId: "lawyer-1", periodStart });
    expect(withoutSub.id).toBe(first.id);
    expect(withoutSub.subscriptionId).toBeNull();
    expect(withoutSub.legalAiQueryCount).toBe(7);

    const withSub = await repo.getOrCreate({ userId: "lawyer-1", subscriptionId: "sub-9", periodStart });
    expect(withSub.id).toBe(first.id);
    expect(withSub.subscriptionId).toBe("sub-9");
    expect(withSub.legalAiQueryCount).toBe(7);
  });

  it("separates users and periods", async () => {
    const { db, rows } = fakeDb();
    const repo = new PrismaEntitlementUsageRepository(db);
    await Promise.all([
      repo.getOrCreate({ userId: "lawyer-1", periodStart }),
      repo.getOrCreate({ userId: "lawyer-2", periodStart }),
      repo.getOrCreate({ userId: "lawyer-1", periodStart: new Date("2027-01-01T00:00:00.000Z") }),
    ]);
    expect(rows.size).toBe(3);
  });

  it("does not swallow unrelated database errors", async () => {
    const boom = Object.assign(new Error("connection terminated"), { code: "P1001" });
    const { db } = fakeDb({ createManyError: boom });
    await expect(
      new PrismaEntitlementUsageRepository(db).getOrCreate({ userId: "lawyer-1", periodStart }),
    ).rejects.toBe(boom);
  });
});
