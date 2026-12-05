import { describe, expect, it } from "vitest";

import {
  assertE2eDatabaseWriteIsSafe,
  evaluateE2eDatabaseSafety,
  E2E_DATABASE_NAME_PATTERN,
  E2E_DISPOSABLE_DATABASE_ENV_VAR,
  isE2eDisposableDatabaseConfirmed,
  UnsafeE2eDatabaseError,
} from "../../scripts/lib/e2e-database-safety";

/**
 * Incident regression coverage: tests/e2e/lawyer-journey.e2e.test.ts wrote
 * real seed/test data to a remote Neon-hosted DATABASE_URL because nothing
 * in the E2E harness ever checked what it was pointed at. These tests
 * exercise only pure URL/env classification — no real database, local or
 * remote, is ever contacted here.
 */

const CONFIRMED = E2E_DISPOSABLE_DATABASE_ENV_VAR;
const CONFIRMED_VALUE = "YES_I_CONFIRMED_THIS_DATABASE_IS_DISPOSABLE_FOR_E2E_TESTS";

describe("isE2eDisposableDatabaseConfirmed", () => {
  it("is false when the env var is unset", () => {
    expect(isE2eDisposableDatabaseConfirmed({})).toBe(false);
  });

  it("is false for a plausible-but-wrong value (guards against accidental truthy values)", () => {
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: "1" })).toBe(false);
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: "true" })).toBe(false);
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: "yes" })).toBe(false);
  });

  it("is true only for the exact documented value", () => {
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: CONFIRMED_VALUE })).toBe(true);
  });

  it("is false for a case-variant of the correct value (not case-insensitive)", () => {
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: CONFIRMED_VALUE.toLowerCase() })).toBe(
      false,
    );
  });

  it("is false for the correct value with incidental whitespace (realistic copy-paste error)", () => {
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: ` ${CONFIRMED_VALUE}` })).toBe(false);
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: `${CONFIRMED_VALUE}\n` })).toBe(false);
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: `${CONFIRMED_VALUE} ` })).toBe(false);
  });

  it("is false for the correct value truncated or extended by one character", () => {
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: CONFIRMED_VALUE.slice(0, -1) })).toBe(
      false,
    );
    expect(isE2eDisposableDatabaseConfirmed({ [CONFIRMED]: `${CONFIRMED_VALUE}X` })).toBe(false);
  });
});

describe("evaluateE2eDatabaseSafety", () => {
  it("is safe only when ALL THREE of hostname, database name, and explicit confirmation agree", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "postgresql://postgres@127.0.0.1:5432/tore_e2e_test",
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(true);
  });

  it("accepts a suffixed database name matching the documented pattern", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "postgresql://postgres@localhost:5432/tore_e2e_test_alice",
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(true);
  });

  it("is NOT safe for a local hostname when the explicit confirmation is missing", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "postgresql://postgres@localhost:5432/tore_e2e_test",
      env: {},
    });
    expect(result.safe).toBe(false);
    if (!result.safe) {
      expect(result.reason).toContain(CONFIRMED);
      expect(result.classification.kind).toBe("local");
    }
  });

  it("is NOT safe for a local hostname with the right confirmation but a non-matching database name — the demonstrated gap this round closes", () => {
    for (const databaseName of [
      "tore_dev",
      "postgres",
      "tore_e2e_tests",
      "tore_e2e",
      "test",
      // production-like names a contributor could plausibly have locally
      // (e.g. a local clone/restore of prod, or the real app's dev db
      // pointed at by a copy-pasted DATABASE_URL) — must never pass even
      // with a local hostname and the right confirmation flag set.
      "production",
      "prod",
      "neondb",
      "tore",
    ]) {
      const result = evaluateE2eDatabaseSafety({
        databaseUrl: `postgresql://postgres@localhost:5432/${databaseName}`,
        env: { [CONFIRMED]: CONFIRMED_VALUE },
      });
      expect(result.safe).toBe(false);
      if (!result.safe) {
        expect(result.reason).toContain("database name");
        expect(result.classification.kind).toBe("local");
      }
    }
  });

  it("is NOT safe when the database name is missing entirely (bare URL with no path)", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "postgresql://postgres@localhost:5432/",
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(false);
    if (!result.safe) {
      expect(result.reason).toContain("database name");
      expect(result.classification.kind).toBe("local");
    }
  });

  it("E2E_DATABASE_NAME_PATTERN matches the documented examples and nothing else", () => {
    expect(E2E_DATABASE_NAME_PATTERN.test("tore_e2e_test")).toBe(true);
    expect(E2E_DATABASE_NAME_PATTERN.test("tore_e2e_test_alice")).toBe(true);
    expect(E2E_DATABASE_NAME_PATTERN.test("tore_e2e_test_ci123")).toBe(true);
    expect(E2E_DATABASE_NAME_PATTERN.test("tore_dev")).toBe(false);
    expect(E2E_DATABASE_NAME_PATTERN.test("tore_e2e_tests")).toBe(false);
    expect(E2E_DATABASE_NAME_PATTERN.test("my_tore_e2e_test")).toBe(false);
  });

  it("is NOT safe for a remote hostname even WITH the explicit confirmation set (hostname is necessary too)", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl:
        "postgresql://neondb_owner@ep-morning-recipe-azj1asek.c-3.ap-southeast-1.aws.neon.tech/neondb",
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(false);
    if (!result.safe) {
      expect(result.reason).toContain("ep-morning-recipe-azj1asek.c-3.ap-southeast-1.aws.neon.tech");
      expect(result.classification.kind).toBe("remote");
    }
  });

  it("is NOT safe when DATABASE_URL is missing", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: undefined,
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(false);
  });

  it("is NOT safe when DATABASE_URL is malformed", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "not-a-valid-url",
      env: { [CONFIRMED]: CONFIRMED_VALUE },
    });
    expect(result.safe).toBe(false);
  });

  it("never echoes a raw connection string's credentials in its reason", () => {
    const result = evaluateE2eDatabaseSafety({
      databaseUrl: "postgresql://neondb_owner:supersecretpassword@ep-x.neon.tech/neondb",
      env: {},
    });
    expect(result.safe).toBe(false);
    expect(JSON.stringify(result)).not.toContain("supersecretpassword");
    expect(JSON.stringify(result)).not.toContain("neondb_owner:");
  });
});

describe("assertE2eDatabaseWriteIsSafe — the fail-closed guard", () => {
  it("allows a local DATABASE_URL with the exact explicit confirmation", () => {
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "postgresql://postgres@127.0.0.1:5432/tore_e2e_test",
        env: { [CONFIRMED]: CONFIRMED_VALUE },
      }),
    ).not.toThrow();
  });

  it("blocks a local DATABASE_URL without the explicit confirmation (hostname alone is not enough)", () => {
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "postgresql://postgres@localhost:5432/tore_e2e_test",
        env: {},
      }),
    ).toThrow(UnsafeE2eDatabaseError);
  });

  it("blocks a local, confirmed DATABASE_URL pointed at a non-test-named database (hostname + confirmation together are still not enough)", () => {
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "postgresql://postgres@localhost:5432/tore_dev",
        env: { [CONFIRMED]: CONFIRMED_VALUE },
      }),
    ).toThrow(UnsafeE2eDatabaseError);
  });

  it("blocks the exact incident scenario: a remote Neon host, confirmation set or not", () => {
    const databaseUrl =
      "postgresql://neondb_owner@ep-morning-recipe-azj1asek.c-3.ap-southeast-1.aws.neon.tech/neondb";
    expect(() =>
      assertE2eDatabaseWriteIsSafe({ databaseUrl, env: {} }),
    ).toThrow(UnsafeE2eDatabaseError);
    expect(() =>
      assertE2eDatabaseWriteIsSafe({ databaseUrl, env: { [CONFIRMED]: CONFIRMED_VALUE } }),
    ).toThrow(UnsafeE2eDatabaseError);
  });

  it("blocks a merely truthy confirmation value", () => {
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "postgresql://postgres@127.0.0.1:5432/tore_e2e_test",
        env: { [CONFIRMED]: "1" },
      }),
    ).toThrow(UnsafeE2eDatabaseError);
  });

  it("blocks when DATABASE_URL is missing or malformed, confirmation set or not", () => {
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: undefined,
        env: { [CONFIRMED]: CONFIRMED_VALUE },
      }),
    ).toThrow(UnsafeE2eDatabaseError);
    expect(() =>
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "not-a-valid-url",
        env: { [CONFIRMED]: CONFIRMED_VALUE },
      }),
    ).toThrow(UnsafeE2eDatabaseError);
  });

  it("error message never contains the connection string or credentials", () => {
    try {
      assertE2eDatabaseWriteIsSafe({
        databaseUrl: "postgresql://neondb_owner:supersecretpassword@ep-x.neon.tech/neondb",
        env: {},
      });
      expect.unreachable("expected assertE2eDatabaseWriteIsSafe to throw");
    } catch (error) {
      expect(String(error)).not.toContain("supersecretpassword");
      expect(String(error)).not.toContain("neondb_owner:");
    }
  });
});
