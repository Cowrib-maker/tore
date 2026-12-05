import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertStandaloneE2eScriptIsSafe,
  evaluateStandaloneE2eScriptSafety,
  UnsafeStandaloneE2eScriptError,
} from "../../scripts/lib/e2e-standalone-script-safety";

const CONFIRM = {
  TORE_E2E_DATABASE_IS_DISPOSABLE: "YES_I_CONFIRMED_THIS_DATABASE_IS_DISPOSABLE_FOR_E2E_TESTS",
};
const SAFE: Record<string, string | undefined> = {
  BASE: "http://localhost:3100",
  DATABASE_URL: "postgresql://postgres:local-only@127.0.0.1:55432/tore_e2e_test_rc",
  ...CONFIRM,
};

const with_ = (overrides: Record<string, string | undefined>) => ({ ...SAFE, ...overrides });

function reasonsFor(env: Record<string, string | undefined>): string {
  const result = evaluateStandaloneE2eScriptSafety(env);
  expect(result.safe).toBe(false);
  return result.safe ? "" : result.reasons.join(" | ");
}

describe("standalone E2E script guard — accepted configuration", () => {
  it("accepts an explicit local BASE with a local, approved, confirmed disposable database", () => {
    expect(evaluateStandaloneE2eScriptSafety(SAFE)).toEqual({ safe: true, baseUrl: "http://localhost:3100" });
    for (const base of ["http://127.0.0.1:3100/", "http://[::1]:3100", "https://localhost:3443"]) {
      expect(evaluateStandaloneE2eScriptSafety(with_({ BASE: base })).safe, base).toBe(true);
    }
    expect(assertStandaloneE2eScriptIsSafe("x", with_({ BASE: "http://localhost:3100///" }))).toBe("http://localhost:3100");
  });

  it("accepts the bare approved name and a suffixed one", () => {
    for (const name of ["tore_e2e_test", "tore_e2e_test_rc"]) {
      const env = with_({ DATABASE_URL: `postgresql://postgres@localhost:5432/${name}` });
      expect(evaluateStandaloneE2eScriptSafety(env).safe, name).toBe(true);
    }
  });
});

describe("standalone E2E script guard — base URL refusals", () => {
  it("refuses a missing or blank BASE instead of defaulting to localhost", () => {
    expect(reasonsFor(with_({ BASE: undefined }))).toMatch(/BASE is not set/);
    expect(reasonsFor(with_({ BASE: "" }))).toMatch(/BASE is not set/);
    expect(reasonsFor(with_({ BASE: "   " }))).toMatch(/BASE is not set/);
  });

  it("refuses an unparseable BASE", () => {
    expect(reasonsFor(with_({ BASE: "localhost:3100" }))).toMatch(/http:\/\/ or https:\/\/|could not be parsed/);
    expect(reasonsFor(with_({ BASE: "not a url" }))).toMatch(/could not be parsed/);
  });

  it("refuses non-http(s) schemes even on a local host", () => {
    for (const base of ["file://localhost/etc", "ftp://127.0.0.1/", "javascript://localhost/%0Aalert(1)"]) {
      expect(reasonsFor(with_({ BASE: base })), base).toMatch(/must use http/);
    }
  });

  it("refuses production, Preview and lookalike remote hosts", () => {
    for (const base of [
      "https://www.tore.mn",
      "https://tore.mn",
      "https://tore-git-release-mvp-tore4.vercel.app",
      "http://localhost.tore.mn:3100",
      "http://127.0.0.1.nip.io:3100",
      "http://10.0.0.5:3100",
    ]) {
      expect(reasonsFor(with_({ BASE: base })), base).toMatch(/non-local host/);
    }
  });

  it("ignores NEXT_PUBLIC_APP_URL / TORE_E2E_BASE_URL — only an explicit BASE counts", () => {
    const env = with_({ BASE: undefined, NEXT_PUBLIC_APP_URL: "http://localhost:3000", TORE_E2E_BASE_URL: "http://localhost:3000" });
    expect(reasonsFor(env)).toMatch(/BASE is not set/);
  });
});

describe("standalone E2E script guard — database refusals", () => {
  it("refuses a missing or unparseable DATABASE_URL", () => {
    expect(reasonsFor(with_({ DATABASE_URL: undefined }))).toMatch(/DATABASE_URL is not set/);
    expect(reasonsFor(with_({ DATABASE_URL: "" }))).toMatch(/DATABASE_URL is not set/);
    expect(reasonsFor(with_({ DATABASE_URL: "::not-a-url::" }))).toMatch(/could not be parsed/);
  });

  it("refuses a remote database host even with the approved name and confirmation", () => {
    const remote = "postgresql://role:pw@ep-example-123456.ap-southeast-1.aws.neon.tech/tore_e2e_test?sslmode=require";
    expect(reasonsFor(with_({ DATABASE_URL: remote }))).toMatch(/non-local host/);
  });

  it("refuses a local database whose name is not the approved disposable name", () => {
    for (const name of ["tore", "neondb", "tore_preview", "tore_e2e", "tore_e2e_testing", "prod_tore_e2e_test", "tore_e2e_test-prod"]) {
      const env = with_({ DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${name}` });
      expect(reasonsFor(env), name).toMatch(/naming convention/);
    }
  });

  it("refuses without the explicit disposable confirmation, or with any other value", () => {
    expect(reasonsFor(with_({ TORE_E2E_DATABASE_IS_DISPOSABLE: undefined }))).toMatch(/TORE_E2E_DATABASE_IS_DISPOSABLE/);
    for (const value of ["1", "true", "yes", "YES"]) {
      expect(reasonsFor(with_({ TORE_E2E_DATABASE_IS_DISPOSABLE: value })), value).toMatch(/TORE_E2E_DATABASE_IS_DISPOSABLE/);
    }
  });

  it("reports every problem at once and never echoes a password", () => {
    const env = {
      BASE: "https://www.tore.mn",
      DATABASE_URL: "postgresql://role:SuperSecretPw123@ep-example.neon.tech/neondb",
    };
    const result = evaluateStandaloneE2eScriptSafety(env);
    expect(result.safe).toBe(false);
    if (!result.safe) expect(result.reasons).toHaveLength(2);
    expect(() => assertStandaloneE2eScriptIsSafe("scripts/marketplace-e2e.ts", env)).toThrow(UnsafeStandaloneE2eScriptError);
    try {
      assertStandaloneE2eScriptIsSafe("scripts/marketplace-e2e.ts", env);
    } catch (error) {
      expect((error as Error).message).toContain("Refusing to run scripts/marketplace-e2e.ts");
      expect((error as Error).message).not.toContain("SuperSecretPw123");
    }
  });

  it("has no bypass: no extra env var turns an unsafe configuration safe", () => {
    const unsafe = with_({ DATABASE_URL: "postgresql://r:p@db.example.com/tore_e2e_test" });
    const withBypassAttempts = {
      ...unsafe,
      TORE_ALLOW_REMOTE_E2E: "1",
      E2E_ALLOW_REMOTE: "1",
      PRISMA_ALLOW_REMOTE_MIGRATION_I_UNDERSTAND_THE_RISK: "1",
      TORE_ALLOW_INSECURE_URLS: "1",
    };
    expect(evaluateStandaloneE2eScriptSafety(withBypassAttempts).safe).toBe(false);
  });
});

describe("both standalone scripts run the guard first", () => {
  for (const script of ["scripts/marketplace-e2e.ts", "scripts/spell-purchase-e2e.ts"]) {
    it(`${script} validates before any Prisma query, browser launch or main()`, () => {
      const source = fs.readFileSync(path.join(process.cwd(), script), "utf8");
      const guard = source.indexOf(`assertStandaloneE2eScriptIsSafe("${script}")`);
      expect(guard).toBeGreaterThan(-1);
      // No implicit localhost fallback for the base URL any more.
      expect(source).not.toMatch(/process\.env\.BASE\s*\?\?/);
      // The guard's call sits before every database query, browser launch and the main() call.
      const firstQuery = source.search(/\bprisma\.[a-zA-Z$]/);
      const firstLaunch = source.indexOf("chromium.launch(");
      const mainCall = source.lastIndexOf("main().catch(");
      for (const later of [firstQuery, firstLaunch, mainCall]) {
        expect(later).toBeGreaterThan(guard);
      }
    });
  }
});
