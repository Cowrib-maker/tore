import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole, UserStatus } from "@/domain/enums";
import {
  getHomepageAccountHref,
  getHomepageProductHref,
} from "@/domain/services/homepage-routing";
import { getDictionarySync } from "@/i18n/get-dictionary-sync";

/**
 * Homepage Lawyer card, followed to where the visitor actually ends up.
 * Regression: the card sent a signed-in CLIENT to /register/lawyer, which
 * middleware bounces, so they silently landed on /client/dashboard.
 * Real here: the routing functions, the middleware, the /lawyer-access page
 * and the /lawyer layout guard. Stubbed: NextAuth's wrapper (the test supplies
 * req.auth), the session lookup, and the repositories, where every call throws.
 */
const h = vi.hoisted(() => ({
  session: null as null | { user: { id: string; role: string; status: string } },
  repositoryCalls: [] as string[],
  logout: vi.fn(),
}));

vi.mock("next-auth", () => ({
  default: () => ({ auth: (handler: unknown) => handler }),
}));
vi.mock("@/application/common/session", async () => {
  const { redirect } = await import("next/navigation");
  return {
    requirePageSession: async () => h.session ?? redirect("/login"),
    getSessionUser: async () => h.session,
  };
});
vi.mock("@/application/actions/auth.actions", () => ({ logoutAction: h.logout }));
vi.mock("@/infrastructure/repositories", () => {
  const trap = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method) => () => {
          h.repositoryCalls.push(`${name}.${String(method)}`);
          throw new Error(`unexpected repository call: ${name}.${String(method)}`);
        },
      },
    );
  return {
    lawyerProfileRepository: trap("lawyerProfileRepository"),
    notificationRepository: trap("notificationRepository"),
    userRepository: trap("userRepository"),
  };
});
vi.mock("@/application/use-cases/lawyers/load-lawyer-license-state", () => ({
  loadLawyerLicenseState: vi.fn(),
}));
vi.mock("@/components/layout/lawyer-app-chrome", () => ({ LawyerAppChrome: () => null }));
vi.mock("@/components/account/account-sharing-banner", () => ({ AccountSharingBanner: () => null }));
vi.mock("@/components/account/device-session-beacon", () => ({ DeviceSessionBeacon: () => null }));
vi.mock("@/components/auth/auth-page-chrome", () => ({
  AuthPageChrome: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/i18n/get-locale", () => ({ getLocale: async () => "mn" }));

import LawyerAccessPage from "@/app/lawyer-access/page";
import LawyerLayout from "@/app/lawyer/layout";
import middleware from "@/middleware";

type Role = UserRole | null;

function sessionFor(role: Role) {
  return role ? { user: { id: "u1", role, status: UserStatus.ACTIVE } } : null;
}

/** Location the real middleware redirects to, or null when it lets the request through. */
async function middlewareRedirect(path: string, role: Role): Promise<string | null> {
  const req = Object.assign(new NextRequest(new URL(path, "https://tore.test")), {
    auth: sessionFor(role),
  });
  const run = middleware as unknown as (r: typeof req) => Response | undefined | Promise<Response | undefined>;
  const location = (await run(req))?.headers.get("location");
  if (!location) return null;
  const url = new URL(location);
  return `${url.pathname}${url.search}`;
}

async function follow(path: string, role: Role): Promise<string> {
  let current = path;
  for (let hop = 0; hop < 5; hop += 1) {
    const next = await middlewareRedirect(current, role);
    if (!next) return current;
    current = next;
  }
  throw new Error(`redirect loop from ${path} as ${role}`);
}

/** Target of a thrown next/navigation redirect. */
async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = String((error as { digest?: string }).digest);
    expect(digest).toMatch(/^NEXT_REDIRECT;/);
    return digest.split(";")[2]!;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  h.session = null;
  h.repositoryCalls.length = 0;
  h.logout.mockReset();
});

describe("homepage Lawyer card, through the real middleware", () => {
  it.each([
    ["guest", null, "/register/lawyer"],
    ["CLIENT", UserRole.CLIENT, "/lawyer-access"],
    ["LAWYER", UserRole.LAWYER, "/lawyer/workspace"],
    ["ADMIN", UserRole.ADMIN, "/lawyer/workspace"],
  ])("%s ends up on the intended page", async (_label, role, expected) => {
    expect(await follow(getHomepageProductHref("lawyer", role), role)).toBe(expected);
  });

  it("no product card sends a signed-in user to a page middleware bounces", async () => {
    for (const role of Object.values(UserRole)) {
      for (const product of ["citizen", "student", "lawyer", "firm", "team"] as const) {
        const path = getHomepageProductHref(product, role).split("#")[0]!;
        expect(await middlewareRedirect(path, role), `${role} ${product}`).toBeNull();
      }
    }
  });
});

describe("homepage Citizen card and header name, through the real middleware", () => {
  it.each([
    ["guest", null, "/legal-ai", "/login"],
    ["CLIENT", UserRole.CLIENT, "/client/dashboard", "/client/dashboard"],
    ["LAWYER", UserRole.LAWYER, "/#chat", "/lawyer/workspace"],
    ["ADMIN", UserRole.ADMIN, "/#chat", "/admin/dashboard"],
  ])("%s ends up on the intended page", async (_label, role, card, header) => {
    expect(await follow(getHomepageProductHref("citizen", role), role)).toBe(card);
    expect(await follow(getHomepageAccountHref(role), role)).toBe(header);
  });

  it.each([
    ["guest", null],
    ["CLIENT", UserRole.CLIENT],
  ])("no card or header link leaves %s on the homepage they clicked from", (_label, role) => {
    const products = ["citizen", "student", "lawyer", "firm", "team"] as const;
    const hrefs = products.map((product) => getHomepageProductHref(product, role));
    for (const href of [...hrefs, getHomepageAccountHref(role)]) {
      expect(new URL(href, "https://tore.test").pathname, href).not.toBe("/");
    }
  });
});

describe("access rules are unchanged", () => {
  it.each(["/lawyer/workspace", "/lawyer/dashboard"])(
    "middleware keeps CLIENT out of %s",
    async (path) => {
      expect(await middlewareRedirect(path, UserRole.CLIENT)).toBe("/client/dashboard");
    },
  );

  it("the /lawyer layout refuses CLIENT by itself, before loading any data", async () => {
    h.session = sessionFor(UserRole.CLIENT);
    expect(await redirectTarget(() => LawyerLayout({ children: null }))).toBe("/client/dashboard");
    expect(h.repositoryCalls).toEqual([]);
  });

  it("guests are still sent to /login from /client/dashboard", async () => {
    expect(await middlewareRedirect("/client/dashboard", null)).toBe("/login");
  });

  it("guests are still sent to /login from /lawyer/workspace", async () => {
    expect(await middlewareRedirect("/lawyer/workspace", null)).toBe("/login");
  });

  it.each([
    [UserRole.CLIENT, "/client/dashboard"],
    [UserRole.LAWYER, "/lawyer/workspace"],
    [UserRole.ADMIN, "/admin/dashboard"],
  ])("signed-in %s visiting /login still goes to %s", async (role, expected) => {
    expect(await middlewareRedirect("/login", role)).toBe(expected);
  });

  it("CLIENT keeps a safe Legal AI callback after login", async () => {
    expect(
      await middlewareRedirect("/login?callbackUrl=%2Flegal-ai", UserRole.CLIENT),
    ).toBe("/legal-ai");
  });
});

describe("/lawyer-access page", () => {
  it("shows CLIENT the explanation, a way back and a sign-out", async () => {
    h.session = sessionFor(UserRole.CLIENT);
    const html = renderToStaticMarkup(await LawyerAccessPage());
    const copy = getDictionarySync("mn").lawyerAccess;
    for (const text of Object.values(copy)) expect(html).toContain(text);
    expect(html).toContain('href="/client/dashboard"');
    expect(html).not.toContain('href="/lawyer/workspace"');
    // Would only bounce back to the dashboard while still signed in.
    expect(html).not.toContain('href="/register/lawyer"');
  });

  it("changes no role, touches no repository and does not sign the user out", async () => {
    h.session = sessionFor(UserRole.CLIENT);
    const before = structuredClone(h.session);
    renderToStaticMarkup(await LawyerAccessPage());
    expect(h.session).toEqual(before);
    expect(h.repositoryCalls).toEqual([]);
    expect(h.logout).not.toHaveBeenCalled();
  });

  it.each([UserRole.LAWYER, UserRole.ADMIN])("sends %s on to the workspace, without a loop", async (role) => {
    h.session = sessionFor(role);
    const target = await redirectTarget(() => LawyerAccessPage());
    expect(target).toBe("/lawyer/workspace");
    expect(await middlewareRedirect(target, role)).toBeNull();
  });

  it("sends a guest to /login, without a loop", async () => {
    const target = await redirectTarget(() => LawyerAccessPage());
    expect(target).toBe("/login");
    expect(await middlewareRedirect(target, null)).toBeNull();
  });

  it.each(["mn", "en", "ko", "zh"] as const)("has complete copy in %s", (locale) => {
    for (const text of Object.values(getDictionarySync(locale).lawyerAccess)) {
      expect(text.trim()).not.toBe("");
    }
  });
});
