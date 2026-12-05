import type {
  CreateEntitlementUsageInput,
  EntitlementUsage,
  EntitlementUsageIncrement,
} from "@/domain/entities/subscription";
import type { EntitlementUsageRepository } from "@/domain/repositories/entitlement-usage-repository";
import {
  getPrismaClient,
  type PrismaDbClient,
} from "@/infrastructure/database/prisma-client";
import { mapEntitlementUsage } from "@/infrastructure/mappers/subscription.mapper";

export class PrismaEntitlementUsageRepository
  implements EntitlementUsageRepository
{
  constructor(private readonly db: PrismaDbClient = getPrismaClient()) {}

  async getOrCreate(input: CreateEntitlementUsageInput): Promise<EntitlementUsage> {
    // Not `upsert`: with a compound unique key Prisma runs it as
    // SELECT-then-INSERT, so two first-of-the-month requests (the workspace
    // loads several entitlement reads at once) both INSERT and one fails with
    // P2002 on (user_id, period_start). INSERT … ON CONFLICT DO NOTHING is a
    // single atomic statement: every concurrent caller then reads the one row.
    // Any other database error still propagates unchanged.
    await this.db.entitlementUsage.createMany({
      data: [
        {
          userId: input.userId,
          subscriptionId: input.subscriptionId ?? null,
          periodStart: input.periodStart,
        },
      ],
      skipDuplicates: true,
    });
    const where = {
      userId_periodStart: {
        userId: input.userId,
        periodStart: input.periodStart,
      },
    };
    const record = input.subscriptionId
      ? await this.db.entitlementUsage.update({
          where,
          data: { subscriptionId: input.subscriptionId },
        })
      : await this.db.entitlementUsage.findUniqueOrThrow({ where });
    return mapEntitlementUsage(record);
  }

  async increment(
    id: string,
    increment: EntitlementUsageIncrement,
  ): Promise<EntitlementUsage> {
    const record = await this.db.entitlementUsage.update({
      where: { id },
      data: {
        caseAnalysisCount: { increment: increment.caseAnalysisCount ?? 0 },
        documentAnalysisCount: {
          increment: increment.documentAnalysisCount ?? 0,
        },
        legalAiQueryCount: { increment: increment.legalAiQueryCount ?? 0 },
        inputTokens: { increment: increment.inputTokens ?? 0 },
        outputTokens: { increment: increment.outputTokens ?? 0 },
      },
    });
    return mapEntitlementUsage(record);
  }

  async tryReserveLegalAiQuery(id: string, limit: number): Promise<boolean> {
    const result = await this.db.entitlementUsage.updateMany({
      where: { id, legalAiQueryCount: { lt: limit } },
      data: { legalAiQueryCount: { increment: 1 } },
    });
    return result.count > 0;
  }

  async releaseLegalAiQuery(id: string): Promise<void> {
    await this.db.entitlementUsage.updateMany({
      where: { id, legalAiQueryCount: { gt: 0 } },
      data: { legalAiQueryCount: { decrement: 1 } },
    });
  }
}

export const entitlementUsageRepository = new PrismaEntitlementUsageRepository();
