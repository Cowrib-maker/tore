import { beforeEach, describe, expect, it, vi } from "vitest";

import { newDeviceSessionId } from "@/application/common/device-session-cookie";
import {
  deriveDeviceSessionId,
  touchDeviceSession,
} from "@/application/use-cases/sessions/touch-device-session";
import { revokeOtherDeviceSessions } from "@/application/use-cases/sessions/manage-device-sessions";
import { UserRole } from "@/domain/enums";
import { DEFAULT_SESSION_PROTECTION_POLICY } from "@/domain/constants/session-protection-policy";
import { InMemoryDeviceSessionRepository } from "@/infrastructure/repositories/in-memory-device-session-repository";

/**
 * Phase 4G.2 (found by the real-browser run): the device cookie as the
 * lawyer pages and API routes actually write it.
 *  - Sign-in redirects straight to /lawyer/workspace and renders it in the
 *    same response, so middleware never issued a cookie: the page's parallel
 *    requests each created a device row (3 rows for one sign-in).
 *  - persistDeviceSessionCookie wrote the ROW id: on a shared browser that is
 *    the derived id, so A → B → A switching made a new device row each time.
 */
const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  repo: null as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => {
      h.jar.set(name, value);
    },
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/infrastructure/repositories/prisma-device-session-repository", () => ({
  get deviceSessionRepository() {
    return h.repo;
  },
}));
vi.mock("@/infrastructure/repositories/prisma-entitlement-usage-repository", () => ({ entitlementUsageRepository: {} }));
vi.mock("@/infrastructure/repositories/prisma-invoice-repository", () => ({ invoiceRepository: {} }));
vi.mock("@/infrastructure/repositories/prisma-platform-setting-repository", () => ({ platformSettingRepository: {} }));
vi.mock("@/infrastructure/repositories/prisma-subscription-repository", () => ({ subscriptionRepository: {} }));
vi.mock("@/infrastructure/repositories/prisma-user-repository", () => ({ userRepository: {} }));
vi.mock("@/lib/env", () => ({ env: { NODE_ENV: "test", AUTH_SECRET: "test-secret" } }));

import {
  ensureDeviceCookieAfterLogin,
  persistDeviceSessionCookie,
} from "@/application/common/lawyer-session-http";

const COOKIE = "tore_device_session";
const t0 = new Date("2026-12-06T02:00:00.000Z");
let repo: InMemoryDeviceSessionRepository;

/** One lawyer request as the API routes run it: touch, then persist the cookie. */
async function request(userId: string): Promise<string> {
  const session = await touchDeviceSession(
    {
      userId,
      subscriptionId: null,
      sessionIdFromCookie: h.jar.get(COOKIE) ?? null,
      userAgent: "UA",
      ipHash: "ip",
      now: t0,
      policy: DEFAULT_SESSION_PROTECTION_POLICY,
    },
    { deviceSessionRepository: repo },
  );
  await persistDeviceSessionCookie(session.id);
  return session.id;
}

beforeEach(() => {
  h.jar.clear();
  repo = new InMemoryDeviceSessionRepository();
  h.repo = repo;
});

describe("ensureDeviceCookieAfterLogin", () => {
  it("issues a well-formed device id when the browser has none, so the first page's parallel requests share ONE row", async () => {
    expect(await ensureDeviceCookieAfterLogin("lawyer-1")).toBe(true);
    const issued = h.jar.get(COOKIE)!;
    expect(issued).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    await Promise.all([request("lawyer-1"), request("lawyer-1"), request("lawyer-1")]);
    expect((await repo.listActiveByUserId("lawyer-1")).map((s) => s.id)).toEqual([issued]);
  });

  it("(why) without it, the same three parallel requests created three rows", async () => {
    await Promise.all([request("lawyer-1"), request("lawyer-1"), request("lawyer-1")]);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(3);
  });

  it("replaces a malformed cookie", async () => {
    h.jar.set(COOKIE, "bad id!");
    expect(await ensureDeviceCookieAfterLogin("lawyer-1")).toBe(true);
    expect(h.jar.get(COOKIE)).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
  });

  it("keeps an existing browser id on re-login (one device across logout/login)", async () => {
    const browser = newDeviceSessionId();
    h.jar.set(COOKIE, browser);
    await request("lawyer-1");
    expect(await ensureDeviceCookieAfterLogin("lawyer-1")).toBe(false);
    expect(h.jar.get(COOKIE)).toBe(browser);
  });

  it("keeps another account's browser id (shared computer) — never adopts its row", async () => {
    const browser = newDeviceSessionId();
    h.jar.set(COOKIE, browser);
    await request("lawyer-1");
    expect(await ensureDeviceCookieAfterLogin("lawyer-2")).toBe(false);
    expect(h.jar.get(COOKIE)).toBe(browser);
  });

  it("replaces a cookie whose session this user revoked; the new id is a NEW device row", async () => {
    const browser = newDeviceSessionId();
    h.jar.set(COOKIE, browser);
    await request("lawyer-1");
    await repo.revoke("lawyer-1", browser, t0);
    expect(await ensureDeviceCookieAfterLogin("lawyer-1")).toBe(true);
    const fresh = h.jar.get(COOKIE)!;
    expect(fresh).not.toBe(browser);
    expect(await request("lawyer-1")).toBe(fresh);
    expect((await repo.listActiveByUserId("lawyer-1")).map((s) => s.id)).toEqual([fresh]);
  });
});

describe("persistDeviceSessionCookie", () => {
  it("A → B → A on one browser: the browser id is kept, each account keeps exactly one row", async () => {
    const browser = newDeviceSessionId();
    h.jar.set(COOKIE, browser);
    const a1 = await request("lawyer-1");
    const b1 = await request("lawyer-2");
    expect(b1).toBe(deriveDeviceSessionId(browser, "lawyer-2"));
    expect(h.jar.get(COOKIE)).toBe(browser);
    const a2 = await request("lawyer-1");
    const b2 = await request("lawyer-2");
    expect([a2, b2]).toEqual([a1, b1]);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
    expect(await repo.listActiveByUserId("lawyer-2")).toHaveLength(1);
  });

  it("a request that arrived without a usable id adopts its new row id as the browser id", async () => {
    const id = await request("lawyer-1");
    expect(h.jar.get(COOKIE)).toBe(id);
    expect(await request("lawyer-1")).toBe(id);
    h.jar.set(COOKIE, "bad id!");
    const next = await request("lawyer-1");
    expect(h.jar.get(COOKIE)).toBe(next);
  });
});

describe("revokeOtherDeviceSessions resolves the current device from the browser id", () => {
  const actor = (userId: string) => ({ userId, role: UserRole.LAWYER });

  it("shared browser: B signs out B's other devices and keeps B's session on THIS browser", async () => {
    const browser = newDeviceSessionId();
    h.jar.set(COOKIE, browser);
    await request("lawyer-1");
    const bHere = await request("lawyer-2"); // derived row; cookie stays the browser id
    h.jar.set(COOKIE, newDeviceSessionId()); // B on a second device
    const bElsewhere = await request("lawyer-2");
    const revoked = await revokeOtherDeviceSessions(actor("lawyer-2"), browser, { deviceSessionRepository: repo }, t0);
    expect(revoked).toBe(1);
    expect((await repo.listActiveByUserId("lawyer-2")).map((s) => s.id)).toEqual([bHere]);
    expect((await repo.findById(bElsewhere))!.status).toBe("REVOKED");
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1); // A untouched
  });

  it("own browser id keeps that row; no or foreign-only cookie keeps none (unchanged)", async () => {
    const mine = newDeviceSessionId();
    h.jar.set(COOKIE, mine);
    await request("lawyer-1");
    h.jar.set(COOKIE, newDeviceSessionId());
    await request("lawyer-1");
    expect(await revokeOtherDeviceSessions(actor("lawyer-1"), mine, { deviceSessionRepository: repo }, t0)).toBe(1);
    expect((await repo.listActiveByUserId("lawyer-1")).map((s) => s.id)).toEqual([mine]);
    expect(await revokeOtherDeviceSessions(actor("lawyer-1"), null, { deviceSessionRepository: repo }, t0)).toBe(1);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(0);
  });
});
