import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { newDeviceSessionId } from "@/application/common/device-session-cookie";
import {
  deriveDeviceSessionId,
  touchDeviceSession,
} from "@/application/use-cases/sessions/touch-device-session";
import { DEFAULT_SESSION_PROTECTION_POLICY } from "@/domain/constants/session-protection-policy";
import { prisma } from "@/infrastructure/database/prisma";
import { deviceSessionRepository } from "@/infrastructure/repositories";

/**
 * Real-Postgres proof for the Phase 4F device-session race under the 4G.1
 * design: parallel requests carrying one browser's issued device id create
 * exactly one row (per-user advisory lock + create-by-id across pooled
 * connections); identical UA/IP on two devices stays two rows; another
 * account's row is never adopted.
 */
const RACERS = 10;
const tag = randomUUID().slice(0, 8);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0 Safari/537.36";
const users: string[] = [];

async function makeLawyer(n: number): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `ds-${tag}-${n}@race.test`, role: "LAWYER", status: "ACTIVE", name: `DS ${n}` },
  });
  users.push(user.id);
  return user.id;
}

function touch(userId: string, deviceId: string | null) {
  return touchDeviceSession(
    {
      userId,
      subscriptionId: null,
      sessionIdFromCookie: deviceId,
      userAgent: UA,
      ipHash: "same-nat-ip-hash",
      now: new Date(),
      policy: DEFAULT_SESSION_PROTECTION_POLICY,
    },
    { deviceSessionRepository },
  );
}

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
});

afterAll(async () => {
  await prisma.deviceSession.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe("device sessions under concurrency (real Postgres)", () => {
  it(`${RACERS} simultaneous requests carrying one browser's device id create exactly one row`, async () => {
    const userId = await makeLawyer(1);
    const deviceId = newDeviceSessionId();
    const results = await Promise.all(Array.from({ length: RACERS }, () => touch(userId, deviceId)));
    expect(new Set(results.map((s) => s.id))).toEqual(new Set([deviceId]));
    const rows = await prisma.deviceSession.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.requestCountInWindow).toBe(RACERS);
  });

  it("two devices behind one NAT (identical UA and IP) racing for one account stay two rows", async () => {
    const userId = await makeLawyer(2);
    const a = newDeviceSessionId();
    const b = newDeviceSessionId();
    await Promise.all([
      ...Array.from({ length: 5 }, () => touch(userId, a)),
      ...Array.from({ length: 5 }, () => touch(userId, b)),
    ]);
    const ids = (await prisma.deviceSession.findMany({ where: { userId } })).map((r) => r.id).sort();
    expect(ids).toEqual([a, b].sort());
  });

  it("another account's device id is never adopted; the second user's burst converges on its own row", async () => {
    const first = await makeLawyer(3);
    const second = await makeLawyer(4);
    const browser = newDeviceSessionId();
    await touch(first, browser);
    await Promise.all(Array.from({ length: 5 }, () => touch(second, browser)));
    expect((await prisma.deviceSession.findUniqueOrThrow({ where: { id: browser } })).userId).toBe(first);
    const mine = await prisma.deviceSession.findMany({ where: { userId: second } });
    expect(mine.map((r) => r.id)).toEqual([deriveDeviceSessionId(browser, second)]);
  });

  it("velocity counting on an EXISTING session is exact under 20 parallel requests (atomic increment)", async () => {
    const userId = await makeLawyer(6);
    const deviceId = newDeviceSessionId();
    await touch(userId, deviceId); // row exists: every request below takes the existing-session path
    await Promise.all(Array.from({ length: 20 }, () => touch(userId, deviceId)));
    const row = await prisma.deviceSession.findUniqueOrThrow({ where: { id: deviceId } });
    expect(row.requestCountInWindow).toBe(21);
  });

  it("(why) the previous read-then-write counting really lost updates under the same load", async () => {
    const userId = await makeLawyer(7);
    const deviceId = newDeviceSessionId();
    const created = await touch(userId, deviceId);
    // Deterministic worst case of that interleaving: every request reads
    // before any writes (what parallel requests on a pool routinely do).
    const reads = await Promise.all(
      Array.from({ length: 20 }, () => deviceSessionRepository.findById(created.id)),
    );
    await Promise.all(
      reads.map((current) =>
        deviceSessionRepository.touch(created.id, {
          lastSeenAt: new Date(),
          requestCountWindowStart: current!.requestCountWindowStart!,
          requestCountInWindow: current!.requestCountInWindow + 1,
        }),
      ),
    );
    const row = await prisma.deviceSession.findUniqueOrThrow({ where: { id: deviceId } });
    expect(row.requestCountInWindow).toBe(2); // 20 requests, counted as 1
  });

  it("an expired velocity window restarts at 1, then counts again", async () => {
    const userId = await makeLawyer(8);
    const deviceId = newDeviceSessionId();
    await touch(userId, deviceId);
    await prisma.deviceSession.update({
      where: { id: deviceId },
      data: { requestCountWindowStart: new Date(Date.now() - 10 * 60_000), requestCountInWindow: 99 },
    });
    await Promise.all(Array.from({ length: 5 }, () => touch(userId, deviceId)));
    const row = await prisma.deviceSession.findUniqueOrThrow({ where: { id: deviceId } });
    expect(row.requestCountInWindow).toBe(5);
  });

  it("requests without a device id are not merged by UA/IP", async () => {
    const userId = await makeLawyer(5);
    await Promise.all([touch(userId, null), touch(userId, null)]);
    expect(await prisma.deviceSession.count({ where: { userId } })).toBe(2);
  });
});
