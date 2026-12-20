import { beforeEach, describe, expect, it } from "vitest";

import {
  isWellFormedDeviceSessionId,
  newDeviceSessionId,
} from "@/application/common/device-session-cookie";
import {
  deriveDeviceSessionId,
  touchDeviceSession,
} from "@/application/use-cases/sessions/touch-device-session";
import { DEFAULT_SESSION_PROTECTION_POLICY } from "@/domain/constants/session-protection-policy";
import { AccountSharingRiskState } from "@/domain/enums";
import { UnauthorizedError } from "@/domain/errors/domain-error";
import type { DeviceSessionRepository } from "@/domain/repositories/device-session-repository";
import { evaluateAccountSharingRisk } from "@/domain/services/account-sharing-risk";
import { InMemoryDeviceSessionRepository } from "@/infrastructure/repositories/in-memory-device-session-repository";

/**
 * Phase 4F defect: one lawyer sign-in from one browser produced ~4
 * device_sessions rows within ~40 ms (beacon + billing + sessions fired in
 * parallel before any Set-Cookie). Phase 4G.1 design: middleware issues a
 * per-browser device id on the page response; every parallel request carries
 * it and converges on one row by id. Rows are never merged by User-Agent/IP.
 * See docs/reviews/phase-4g1-device-session-identity.md.
 */
const policy = DEFAULT_SESSION_PROTECTION_POLICY;
const UA_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0 Safari/537.36";
const t0 = new Date("2026-12-05T13:42:58.800Z");

function touch(
  repo: DeviceSessionRepository,
  overrides: Partial<Parameters<typeof touchDeviceSession>[0]> = {},
) {
  return touchDeviceSession(
    {
      userId: "lawyer-1",
      subscriptionId: null,
      sessionIdFromCookie: null,
      userAgent: UA_CHROME,
      ipHash: "ip-a",
      now: t0,
      policy,
      ...overrides,
    },
    { deviceSessionRepository: repo },
  );
}

/** Same rows, but the creation lock is a no-op: reproduces the race. */
class UnlockedRepository extends InMemoryDeviceSessionRepository {
  override async withCreationLock<T>(
    _userId: string,
    fn: (repository: DeviceSessionRepository) => Promise<T>,
  ): Promise<T> {
    return fn(this);
  }
  /** Yield first so parallel callers all read "absent" before any insert. */
  override async findById(id: string) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return super.findById(id);
  }
  override async create(input: Parameters<InMemoryDeviceSessionRepository["create"]>[0]) {
    // Without the lock a parallel insert of the same id is a PK violation in
    // Postgres; here we let duplicates through as fresh rows to count them.
    return super.create({ ...input, id: undefined });
  }
}

let repo: InMemoryDeviceSessionRepository;
beforeEach(() => {
  repo = new InMemoryDeviceSessionRepository();
});

describe("device id cookie helpers", () => {
  it("issues unguessable, well-formed ids and rejects junk", () => {
    const a = newDeviceSessionId();
    const b = newDeviceSessionId();
    expect(a).not.toBe(b);
    expect(isWellFormedDeviceSessionId(a)).toBe(true);
    expect(isWellFormedDeviceSessionId("cmhq3x8k10000abcd1234efgh")).toBe(true); // legacy cuid row id
    expect(isWellFormedDeviceSessionId(deriveDeviceSessionId(a, "u"))).toBe(true);
    for (const junk of ["", "short", "x".repeat(65), "a b c d e f g h i j k l", "id;drop", null, undefined]) {
      expect(isWellFormedDeviceSessionId(junk as string | null | undefined)).toBe(false);
    }
  });
});

describe("concurrent requests from one browser", () => {
  it("without the creation lock the burst really does create one row per request (the race is real)", async () => {
    const unlocked = new UnlockedRepository();
    const id = newDeviceSessionId();
    await Promise.all(Array.from({ length: 4 }, () => touch(unlocked, { sessionIdFromCookie: id })));
    expect(await unlocked.listActiveByUserId("lawyer-1")).toHaveLength(4);
  });

  it("8 simultaneous requests carrying the issued id converge on that one row, every request counted", async () => {
    const id = newDeviceSessionId();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        touch(repo, { sessionIdFromCookie: id, now: new Date(t0.getTime() + i * 5) }),
      ),
    );
    expect(new Set(results.map((s) => s.id))).toEqual(new Set([id]));
    const rows = await repo.listActiveByUserId("lawyer-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.requestCountInWindow).toBe(8);
  });

  it("a single-browser sign-in burst is not flagged as multi-device", async () => {
    const id = newDeviceSessionId();
    await Promise.all(Array.from({ length: 4 }, () => touch(repo, { sessionIdFromCookie: id })));
    const risk = evaluateAccountSharingRisk({ now: t0, policy, sessions: await repo.listActiveByUserId("lawyer-1") });
    expect(risk.concurrentActiveSessions).toBe(1);
    expect(risk.state).toBe(AccountSharingRiskState.NORMAL);
  });
});

describe("legitimate multi-device detection is preserved", () => {
  it("two devices with IDENTICAL User-Agent and IP (same NAT) stay two sessions, even concurrently", async () => {
    const desktopA = newDeviceSessionId();
    const desktopB = newDeviceSessionId();
    const results = await Promise.all([
      ...Array.from({ length: 3 }, () => touch(repo, { sessionIdFromCookie: desktopA })),
      ...Array.from({ length: 3 }, () => touch(repo, { sessionIdFromCookie: desktopB })),
    ]);
    expect(new Set(results.map((s) => s.id))).toEqual(new Set([desktopA, desktopB]));
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(2);
  });

  it("requests without any device id are never merged (one row each, as before 4G)", async () => {
    await Promise.all([touch(repo), touch(repo), touch(repo)]);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(3);
  });

  it("a malformed cookie is ignored, not used as a row id", async () => {
    const session = await touch(repo, { sessionIdFromCookie: "bad id!" });
    expect(session.id).not.toBe("bad id!");
  });
});

describe("requests without a User-Agent", () => {
  it("with the browser's device id they still converge on one row", async () => {
    const id = newDeviceSessionId();
    await Promise.all([
      touch(repo, { sessionIdFromCookie: id, userAgent: undefined }),
      touch(repo, { sessionIdFromCookie: id, userAgent: undefined }),
    ]);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
  });

  it("without a device id they are never merged", async () => {
    const [a, b] = await Promise.all([
      touch(repo, { userAgent: undefined, ipHash: undefined }),
      touch(repo, { userAgent: undefined, ipHash: undefined }),
    ]);
    expect(a.id).not.toBe(b.id);
  });
});

describe("revoked sessions", () => {
  it("a revoked device id is refused (401) and never adopted or re-created", async () => {
    const id = newDeviceSessionId();
    await touch(repo, { sessionIdFromCookie: id });
    await repo.revoke("lawyer-1", id, t0);
    await expect(touch(repo, { sessionIdFromCookie: id })).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(
      Promise.all([touch(repo, { sessionIdFromCookie: id }), touch(repo, { sessionIdFromCookie: id })]),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(0);
  });

  it("a cookieless request after a revoke creates a new session, not the revoked one", async () => {
    const id = newDeviceSessionId();
    await touch(repo, { sessionIdFromCookie: id });
    await repo.revoke("lawyer-1", id, t0);
    const next = await touch(repo);
    expect(next.id).not.toBe(id);
  });
});

describe("different users", () => {
  it("concurrent users are independent", async () => {
    const a = newDeviceSessionId();
    const b = newDeviceSessionId();
    await Promise.all([
      touch(repo, { userId: "lawyer-1", sessionIdFromCookie: a }),
      touch(repo, { userId: "lawyer-2", sessionIdFromCookie: b }),
      touch(repo, { userId: "lawyer-1", sessionIdFromCookie: a }),
      touch(repo, { userId: "lawyer-2", sessionIdFromCookie: b }),
    ]);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
    expect(await repo.listActiveByUserId("lawyer-2")).toHaveLength(1);
  });

  it("a browser id owned by another account is never adopted; the new user's burst converges on a derived row", async () => {
    const browser = newDeviceSessionId();
    const first = await touch(repo, { userId: "lawyer-1", sessionIdFromCookie: browser });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => touch(repo, { userId: "lawyer-2", sessionIdFromCookie: browser })),
    );
    const derived = deriveDeviceSessionId(browser, "lawyer-2");
    expect(new Set(results.map((s) => s.id))).toEqual(new Set([derived]));
    expect(results.every((s) => s.userId === "lawyer-2")).toBe(true);
    const owner = await repo.findById(browser);
    expect(owner?.userId).toBe("lawyer-1");
    expect(owner?.requestCountInWindow).toBe(first.requestCountInWindow);
    expect(await repo.listActiveByUserId("lawyer-2")).toHaveLength(1);
  });
});

describe("cookie path for an existing row is unchanged", () => {
  it("a valid legacy cookie touches its own session and never creates a row", async () => {
    const created = await touch(repo);
    const again = await touch(repo, { sessionIdFromCookie: created.id, now: new Date(t0.getTime() + 60_000) });
    expect(again.id).toBe(created.id);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
  });
});

describe("middleware issues the device id (edge-safe wiring)", () => {
  it("middleware sets the device cookie for signed-in lawyers and the helper has no Node-only imports", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const middleware = readFileSync(path.join(process.cwd(), "src/middleware.ts"), "utf8").replace(/\r\n/g, "\n");
    expect(middleware).toContain("isWellFormedDeviceSessionId(req.cookies.get(DEVICE_SESSION_COOKIE)?.value)");
    expect(middleware).toContain("role === UserRole.LAWYER");
    expect(middleware).toContain("response.cookies.set(\n      DEVICE_SESSION_COOKIE,");
    const helper = readFileSync(path.join(process.cwd(), "src/application/common/device-session-cookie.ts"), "utf8");
    expect(helper).not.toMatch(/from "node:|require\(/);
  });
});
