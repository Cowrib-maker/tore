/**
 * Fail-closed guard for E2E test suites that write real data through the
 * app's own `prisma` singleton (tests/e2e/**). Built directly in response
 * to an incident: `tests/e2e/lawyer-journey.e2e.test.ts` ran against a
 * remote Neon-hosted DATABASE_URL instead of a local/disposable one,
 * because nothing in the E2E harness ever checked — `.env.local` simply
 * didn't define DATABASE_URL, so `.env`'s value (a non-local host) won by
 * default, and the test itself has no reason to know or care what database
 * it's pointed at.
 *
 * Deliberately does NOT rely on the hostname check alone (classifyDatabaseUrl,
 * from ./database-url-safety) being sufficient by itself: hostname is
 * necessary but not sufficient here, by design. Requires THREE independent
 * signals, matching (and originally missing relative to) the stricter
 * pre-existing sibling pattern already used by
 * tests/db-student/setup-env.ts for the same class of risk:
 *   1. Hostname is local (classifyDatabaseUrl).
 *   2. The database NAME itself (parsed from the URL path only — never the
 *      credentials) matches an expected test-only naming convention.
 *   3. An explicit, deliberately-set confirmation env var — mirroring the
 *      existing PRODUCTION_MIGRATION_OVERRIDE_ENV_VAR pattern in
 *      database-url-safety.ts, but inverted: there, the explicit flag
 *      authorizes an exceptional remote write; here, it's required for
 *      EVERY E2E run, including against localhost, so a contributor is
 *      forced to consciously confirm the target at least once rather than
 *      silently inheriting whatever `.env` happens to resolve.
 * No single signal is sufficient alone — a local hostname with the right
 * db name but no confirmation still refuses, and vice versa.
 *
 * Pure functions only — no process.exit, no console output, no I/O, no
 * database connection — so this stays trivially unit-testable without ever
 * touching a real database, local or remote (same discipline as
 * database-url-safety.ts).
 */

import { classifyDatabaseUrl, type DatabaseUrlClassification } from "./database-url-safety";

/**
 * Matches the operator-facing naming convention (see
 * docs/release/TORE-KNOWN-LIMITATIONS.md): `tore_e2e_test`, or that name
 * with a `_<suffix>` — same shape as tests/db-student/setup-env.ts's own
 * pattern for the sibling guard. Deliberately requires the literal
 * substring "test" in a dedicated `tore_e2e` prefix, not just any name
 * containing "test" anywhere, so a real personal dev database
 * (e.g. `tore_dev`) can never satisfy it by accident.
 */
export const E2E_DATABASE_NAME_PATTERN = /^tore_e2e_test(_[a-z0-9]+)?$/i;

/**
 * Extracts only the database name from the URL's path — never touches
 * userinfo (username/password), which a standard postgres URL never puts
 * in the path anyway. Returns null for anything that doesn't parse, so
 * callers never need to handle a thrown error from malformed input.
 */
function extractDatabaseName(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const pathname = new URL(raw).pathname;
    const name = decodeURIComponent(pathname.replace(/^\//, ""));
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Deliberately long and specific — must never be set by ordinary
 * `.env`/`.env.local` loading or by copy-pasting a typical boolean flag.
 * An operator sets this only as its own separate, deliberate step, after
 * personally confirming the target database is disposable.
 */
export const E2E_DISPOSABLE_DATABASE_ENV_VAR = "TORE_E2E_DATABASE_IS_DISPOSABLE";
const E2E_DISPOSABLE_DATABASE_VALUE =
  "YES_I_CONFIRMED_THIS_DATABASE_IS_DISPOSABLE_FOR_E2E_TESTS";

export function isE2eDisposableDatabaseConfirmed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[E2E_DISPOSABLE_DATABASE_ENV_VAR] === E2E_DISPOSABLE_DATABASE_VALUE;
}

export class UnsafeE2eDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeE2eDatabaseError";
  }
}

export type E2eDatabaseSafetyResult =
  | { safe: true; classification: DatabaseUrlClassification }
  | { safe: false; classification: DatabaseUrlClassification; reason: string };

/**
 * The actual decision, as a pure value — never throws, never logs, never
 * echoes the raw URL. `assertE2eDatabaseWriteIsSafe` below is the
 * throwing wrapper tests/e2e/setup-env.ts actually calls.
 */
export function evaluateE2eDatabaseSafety(input: {
  databaseUrl: string | undefined | null;
  env?: Record<string, string | undefined>;
}): E2eDatabaseSafetyResult {
  const classification = classifyDatabaseUrl(input.databaseUrl);

  if (classification.kind !== "local") {
    const reason =
      classification.kind === "remote"
        ? `DATABASE_URL resolves to a non-local host ("${classification.hostname}")`
        : classification.kind === "missing"
          ? "DATABASE_URL is not set"
          : "DATABASE_URL could not be parsed as a URL";
    return { safe: false, classification, reason };
  }

  const databaseName = extractDatabaseName(input.databaseUrl);
  const nameMatches = databaseName !== null && E2E_DATABASE_NAME_PATTERN.test(databaseName);
  const explicitlyConfirmed = isE2eDisposableDatabaseConfirmed(input.env ?? process.env);

  if (nameMatches && explicitlyConfirmed) {
    return { safe: true, classification };
  }

  if (!nameMatches) {
    return {
      safe: false,
      classification,
      reason:
        "DATABASE_URL's hostname is local, but its database name does not match the required " +
        `tore_e2e_test(_<suffix>) naming convention (${E2E_DATABASE_NAME_PATTERN})`,
    };
  }

  // Hostname and database name both look right, but the independent,
  // deliberate human confirmation is missing — neither signal alone, nor
  // both together, is ever sufficient without it.
  return {
    safe: false,
    classification,
    reason: `DATABASE_URL looks local and disposably-named, but ${E2E_DISPOSABLE_DATABASE_ENV_VAR} is not set to its exact confirmation value`,
  };
}

/**
 * The fail-closed entry point. Call once, early, before any E2E test file
 * imports app modules that construct a real Prisma client — e.g. from
 * tests/e2e/setup-env.ts. Throws (and refuses to let the suite proceed)
 * unless the target is hostname-local, database-name-local-convention, AND
 * explicitly, deliberately confirmed disposable via
 * E2E_DISPOSABLE_DATABASE_ENV_VAR — all three required together.
 */
export function assertE2eDatabaseWriteIsSafe(input: {
  databaseUrl: string | undefined | null;
  env?: Record<string, string | undefined>;
}): void {
  const result = evaluateE2eDatabaseSafety(input);
  if (result.safe) return;

  throw new UnsafeE2eDatabaseError(
    [
      `Refusing to run database-writing E2E tests: ${result.reason}.`,
      "This guard requires ALL THREE of: a local DATABASE_URL hostname, a database name matching",
      `${E2E_DATABASE_NAME_PATTERN}, AND an explicit, deliberate confirmation via`,
      `${E2E_DISPOSABLE_DATABASE_ENV_VAR} — no single signal is ever sufficient alone, by design`,
      "(this guard exists because a hostname check that is only ever run as an afterthought is",
      "exactly what let an E2E run reach a remote database once).",
      `Set DATABASE_URL in .env.local to a real local Postgres database named tore_e2e_test`,
      `(or tore_e2e_test_<suffix>), then set`,
      `${E2E_DISPOSABLE_DATABASE_ENV_VAR}="${E2E_DISPOSABLE_DATABASE_VALUE}" yourself, as its own`,
      "deliberate step, only after you have personally confirmed that exact database is disposable.",
    ].join(" "),
  );
}
