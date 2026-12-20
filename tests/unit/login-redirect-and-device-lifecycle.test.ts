import { beforeEach, describe, expect, it, vi } from "vitest";

import { newDeviceSessionId } from "@/application/common/device-session-cookie";
import {
  deriveDeviceSessionId,
  isDeviceIdRevokedForUser,
  touchDeviceSession,
} from "@/application/use-cases/sessions/touch-device-session";
import { DEFAULT_SESSION_PROTECTION_POLICY } from "@/domain/constants/session-protection-policy";
import { UserRole, UserStatus } from "@/domain/enums";
import { getDashboardPath } from "@/domain/services/rbac";
import { InMemoryDeviceSessionRepository } from "@/infrastructure/repositories/in-memory-device-session-repository";

/**
 * Phase 4G.2:
 *  - loginAction sent every role to "/" because it read the role from
 *    `auth()` in the same request that signIn() set the cookie on (auth()
 *    cannot see it yet). It now reads the signed-in account record.
 *  - A device cookie whose session was revoked refused every lawyer request
 *    for 180 days; a fresh lawyer sign-in now replaces it, and issues one
 *    when the browser has none yet (see device-cookie-http-lifecycle.test.ts).
 * loginAction runs with its collaborators replaced by fakes (no DB/browser).
 */
const h = vi.hoisted(() => ({
  account: null as null | { id: string; role: string; status: string; emailVerified: Date | null },
  signInResult: {} as { error?: string },
  signedOut: 0,
  replaced: [] as string[],
}));

class RedirectSignal extends Error {
  constructor(public readonly to: string) {
    super(`REDIRECT ${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to);
  },
}));
vi.mock("@/lib/auth", () => ({
  signIn: async () => h.signInResult,
  // Real behaviour in the same request: the new session cookie is not visible.
  auth: async () => null,
  signOut: async () => {
    h.signedOut += 1;
  },
}));
vi.mock("@/application/common/client-ip", () => ({ getClientIp: async () => "127.0.0.1" }));
vi.mock("@/application/common/rate-limit-action", () => ({ enforceRateLimit: async () => null }));
vi.mock("@/application/common/lawyer-session-http", () => ({
  ensureDeviceCookieAfterLogin: async (userId: string) => {
    h.replaced.push(userId);
    return false;
  },
}));
vi.mock("@/infrastructure/repositories", () => ({
  userRepository: { findByEmail: async () => h.account },
  platformSettingRepository: {},
  unitOfWork: {},
  emailVerificationTokenRepository: {},
}));

import { loginAction } from "@/application/actions/auth.actions";

async function login(callbackUrl?: string): Promise<string | { error?: string }> {
  const form = new FormData();
  form.set("email", "user@tore.test");
  form.set("password", "Correct-Horse-9");
  if (callbackUrl !== undefined) form.set("callbackUrl", callbackUrl);
  try {
    return await loginAction({}, form);
  } catch (error) {
    if (error instanceof RedirectSignal) return error.to;
    throw error;
  }
}

const account = (role: UserRole, over: Partial<NonNullable<typeof h.account>> = {}) => ({
  id: `${role.toLowerCase()}-1`,
  role,
  status: UserStatus.ACTIVE,
  emailVerified: new Date(0),
  ...over,
});

beforeEach(() => {
  h.signInResult = {};
  h.signedOut = 0;
  h.replaced.length = 0;
});

describe("loginAction post-login destination (each role independently)", () => {
  it("LAWYER lands on /lawyer/workspace, not /", async () => {
    h.account = account(UserRole.LAWYER);
    expect(await login()).toBe("/lawyer/workspace");
  });

  it("CLIENT lands on the client dashboard", async () => {
    h.account = account(UserRole.CLIENT);
    expect(await login()).toBe(getDashboardPath(UserRole.CLIENT));
  });

  it("ADMIN lands on the admin dashboard", async () => {
    h.account = account(UserRole.ADMIN);
    expect(await login()).toBe(getDashboardPath(UserRole.ADMIN));
  });

  it("CLIENT keeps a safe /legal-ai callbackUrl", async () => {
    h.account = account(UserRole.CLIENT);
    expect(await login("/legal-ai?q=%D1%85%D1%83%D1%83%D0%BB%D1%8C")).toBe("/legal-ai?q=%D1%85%D1%83%D1%83%D0%BB%D1%8C");
  });

  it.each(["https://evil.example/legal-ai", "//evil.example/legal-ai", "/admin", "/legal-ai\\..\\x"])(
    "unsafe callbackUrl %s is ignored (no open redirect)",
    async (callbackUrl) => {
      h.account = account(UserRole.CLIENT);
      expect(await login(callbackUrl)).toBe(getDashboardPath(UserRole.CLIENT));
      h.account = account(UserRole.LAWYER);
      expect(await login(callbackUrl)).toBe("/lawyer/workspace");
    },
  );

  it("LAWYER and ADMIN ignore even a safe client callbackUrl (unchanged policy)", async () => {
    h.account = account(UserRole.LAWYER);
    expect(await login("/legal-ai")).toBe("/lawyer/workspace");
    h.account = account(UserRole.ADMIN);
    expect(await login("/legal-ai")).toBe(getDashboardPath(UserRole.ADMIN));
  });

  it("wrong password still returns the generic error and redirects nowhere", async () => {
    h.account = account(UserRole.LAWYER);
    h.signInResult = { error: "CredentialsSignin" };
    expect(await login()).toEqual({ error: "Invalid email or password" });
  });

  it("an inactive account is signed out again with an error", async () => {
    h.account = account(UserRole.LAWYER, { status: UserStatus.SUSPENDED });
    expect(await login()).toEqual({ error: "Your account is not active" });
    expect(h.signedOut).toBe(1);
  });

  it("runs the device-cookie check for lawyers only", async () => {
    h.account = account(UserRole.LAWYER);
    await login();
    h.account = account(UserRole.CLIENT);
    await login();
    expect(h.replaced).toEqual(["lawyer-1"]);
  });
});

describe("device cookie lifecycle", () => {
  const policy = DEFAULT_SESSION_PROTECTION_POLICY;
  const t0 = new Date("2026-12-06T02:00:00.000Z");
  let repo: InMemoryDeviceSessionRepository;
  const touch = (userId: string, cookie: string | null, now = t0) =>
    touchDeviceSession(
      { userId, subscriptionId: null, sessionIdFromCookie: cookie, userAgent: "UA", ipHash: "ip", now, policy },
      { deviceSessionRepository: repo },
    );

  beforeEach(() => {
    repo = new InMemoryDeviceSessionRepository();
  });

  it("logout keeps the cookie: re-login on the same browser reuses the same device session (no phantom second device)", async () => {
    const browser = newDeviceSessionId();
    const before = await touch("lawyer-1", browser);
    // …logout (cookie kept), later sign-in again on the same browser…
    const after = await touch("lawyer-1", browser, new Date(t0.getTime() + 3_600_000));
    expect(after.id).toBe(before.id);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
  });

  it("revoked device: detected for its owner (direct id) so sign-in replaces the cookie", async () => {
    const browser = newDeviceSessionId();
    await touch("lawyer-1", browser);
    await repo.revoke("lawyer-1", browser, t0);
    const deps = { deviceSessionRepository: repo };
    expect(await isDeviceIdRevokedForUser(browser, "lawyer-1", deps)).toBe(true);
    // the replacement id is a NEW device session — detection still counts it
    const fresh = newDeviceSessionId();
    const next = await touch("lawyer-1", fresh);
    expect(next.id).toBe(fresh);
    expect(await repo.listActiveByUserId("lawyer-1")).toHaveLength(1);
  });

  it("revoked derived session on a shared browser is detected too", async () => {
    const browser = newDeviceSessionId();
    await touch("lawyer-1", browser);
    await touch("lawyer-2", browser);
    await repo.revoke("lawyer-2", deriveDeviceSessionId(browser, "lawyer-2"), t0);
    const deps = { deviceSessionRepository: repo };
    expect(await isDeviceIdRevokedForUser(browser, "lawyer-2", deps)).toBe(true);
    expect(await isDeviceIdRevokedForUser(browser, "lawyer-1", deps)).toBe(false);
  });

  it("an active cookie, another account's cookie, a missing row or a malformed value are kept", async () => {
    const deps = { deviceSessionRepository: repo };
    const mine = newDeviceSessionId();
    await touch("lawyer-1", mine);
    expect(await isDeviceIdRevokedForUser(mine, "lawyer-1", deps)).toBe(false);
    expect(await isDeviceIdRevokedForUser(mine, "lawyer-2", deps)).toBe(false);
    expect(await isDeviceIdRevokedForUser(newDeviceSessionId(), "lawyer-1", deps)).toBe(false);
    expect(await isDeviceIdRevokedForUser("bad id", "lawyer-1", deps)).toBe(false);
    expect(await isDeviceIdRevokedForUser(null, "lawyer-1", deps)).toBe(false);
  });

  it("switching accounts in one browser: A → B → A never adopts the other account's session", async () => {
    const browser = newDeviceSessionId();
    const a1 = await touch("lawyer-1", browser);
    const b = await touch("lawyer-2", browser);
    const a2 = await touch("lawyer-1", browser);
    expect(b.userId).toBe("lawyer-2");
    expect(b.id).not.toBe(a1.id);
    expect(a2.id).toBe(a1.id);
  });

  it("a revoked cookie still refuses requests until sign-in replaces it", async () => {
    const browser = newDeviceSessionId();
    await touch("lawyer-1", browser);
    await repo.revoke("lawyer-1", browser, t0);
    await expect(touch("lawyer-1", browser)).rejects.toThrow(/no longer active/);
  });
});
