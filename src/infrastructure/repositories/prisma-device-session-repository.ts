import type {
  CreateDeviceSessionInput,
  DeviceSession,
  RecordDeviceRequestInput,
  TouchDeviceSessionInput,
} from "@/domain/entities/subscription";
import { DeviceSessionStatus } from "@/domain/enums";
import type { DeviceSessionRepository } from "@/domain/repositories/device-session-repository";
import {
  getPrismaClient,
  type PrismaDbClient,
} from "@/infrastructure/database/prisma-client";
import { mapDeviceSession } from "@/infrastructure/mappers/subscription.mapper";

export class PrismaDeviceSessionRepository implements DeviceSessionRepository {
  constructor(private readonly db: PrismaDbClient = getPrismaClient()) {}

  async create(input: CreateDeviceSessionInput): Promise<DeviceSession> {
    const record = await this.db.deviceSession.create({
      data: {
        id: input.id,
        userId: input.userId,
        subscriptionId: input.subscriptionId ?? null,
        userAgent: input.userAgent ?? null,
        ipHash: input.ipHash ?? null,
        firstSeenAt: input.firstSeenAt,
        lastSeenAt: input.lastSeenAt,
        status: DeviceSessionStatus.ACTIVE,
        requestCountWindowStart:
          input.requestCountWindowStart ?? input.lastSeenAt,
        requestCountInWindow: input.requestCountInWindow ?? 1,
      },
    });
    return mapDeviceSession(record);
  }

  async findById(id: string): Promise<DeviceSession | null> {
    const record = await this.db.deviceSession.findUnique({ where: { id } });
    return record ? mapDeviceSession(record) : null;
  }

  async withCreationLock<T>(
    userId: string,
    fn: (repository: DeviceSessionRepository) => Promise<T>,
  ): Promise<T> {
    const run = async (tx: PrismaDbClient): Promise<T> => {
      // Transaction-scoped advisory lock keyed by the user: released on
      // commit/rollback, never blocks other users, needs no schema change.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"device-session-create:" + userId}, 0))`;
      return fn(new PrismaDeviceSessionRepository(tx));
    };
    // Already inside a caller's transaction: the xact lock joins it.
    if (!("$transaction" in this.db)) return run(this.db);
    return this.db.$transaction((tx) => run(tx));
  }

  async listByUserId(userId: string): Promise<DeviceSession[]> {
    const records = await this.db.deviceSession.findMany({
      where: { userId },
      orderBy: { lastSeenAt: "desc" },
    });
    return records.map(mapDeviceSession);
  }

  async listActiveByUserId(userId: string): Promise<DeviceSession[]> {
    const records = await this.db.deviceSession.findMany({
      where: { userId, status: DeviceSessionStatus.ACTIVE },
      orderBy: { lastSeenAt: "desc" },
    });
    return records.map(mapDeviceSession);
  }

  async touch(id: string, input: TouchDeviceSessionInput): Promise<DeviceSession> {
    const record = await this.db.deviceSession.update({
      where: { id },
      data: {
        lastSeenAt: input.lastSeenAt,
        ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
        ...(input.ipHash !== undefined ? { ipHash: input.ipHash } : {}),
        ...(input.subscriptionId !== undefined
          ? { subscriptionId: input.subscriptionId }
          : {}),
        requestCountWindowStart: input.requestCountWindowStart,
        requestCountInWindow: input.requestCountInWindow,
      },
    });
    return mapDeviceSession(record);
  }

  async recordRequest(
    id: string,
    input: RecordDeviceRequestInput,
  ): Promise<DeviceSession> {
    const metadata = {
      lastSeenAt: input.lastSeenAt,
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
      ...(input.ipHash !== undefined ? { ipHash: input.ipHash } : {}),
      ...(input.subscriptionId !== undefined
        ? { subscriptionId: input.subscriptionId }
        : {}),
    };
    const windowOpenAfter = new Date(
      input.lastSeenAt.getTime() - input.velocityWindowSeconds * 1000,
    );
    // Two conditional single-statement UPDATEs instead of read-then-write:
    // Postgres row-locks and re-checks the WHERE clause, so parallel requests
    // each add exactly one. If another request restarted the window between
    // the two statements, the increment branch applies on the next pass.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const incremented = await this.db.deviceSession.updateMany({
        where: { id, requestCountWindowStart: { gt: windowOpenAfter } },
        data: { ...metadata, requestCountInWindow: { increment: 1 } },
      });
      if (incremented.count > 0) break;
      const restarted = await this.db.deviceSession.updateMany({
        where: {
          id,
          OR: [
            { requestCountWindowStart: null },
            { requestCountWindowStart: { lte: windowOpenAfter } },
          ],
        },
        data: {
          ...metadata,
          requestCountWindowStart: input.lastSeenAt,
          requestCountInWindow: 1,
        },
      });
      if (restarted.count > 0) break;
    }
    const record = await this.db.deviceSession.findUniqueOrThrow({ where: { id } });
    return mapDeviceSession(record);
  }

  async revoke(
    userId: string,
    id: string,
    revokedAt: Date,
  ): Promise<DeviceSession | null> {
    const result = await this.db.deviceSession.updateMany({
      where: { id, userId },
      data: { status: DeviceSessionStatus.REVOKED, revokedAt },
    });
    if (result.count === 0) return null;
    const record = await this.db.deviceSession.findUnique({ where: { id } });
    return record ? mapDeviceSession(record) : null;
  }

  async revokeAllForUser(
    userId: string,
    revokedAt: Date,
    exceptId?: string,
  ): Promise<number> {
    const result = await this.db.deviceSession.updateMany({
      where: {
        userId,
        status: DeviceSessionStatus.ACTIVE,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      data: { status: DeviceSessionStatus.REVOKED, revokedAt },
    });
    return result.count;
  }
}

export const deviceSessionRepository = new PrismaDeviceSessionRepository();
