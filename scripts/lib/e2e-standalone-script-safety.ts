/**
 * Fail-closed guard for the standalone browser E2E scripts
 * (scripts/marketplace-e2e.ts, scripts/spell-purchase-e2e.ts).
 *
 * Unlike tests/e2e/** (guarded by tests/e2e/setup-env.ts through
 * vitest.e2e.config.ts), these scripts are run directly with `npx tsx`, seed
 * and delete rows through the real Prisma client, and drive a browser at
 * $BASE. Nothing checked either destination before this guard: a shell with
 * a remote DATABASE_URL exported, or BASE pointed at a deployed site, would
 * have written to / exercised that environment.
 *
 * Reuses the existing helpers unchanged and adds only stricter checks:
 * - BASE must be set explicitly (no implicit localhost default), parse as an
 *   http(s) URL, and resolve to a local hostname.
 * - DATABASE_URL must pass evaluateE2eDatabaseSafety: local hostname, the
 *   approved disposable name (tore_e2e_test / tore_e2e_test_<suffix>), and
 *   the explicit TORE_E2E_DATABASE_IS_DISPOSABLE confirmation — all three.
 * There is deliberately no bypass flag.
 */
import { classifyE2eBaseUrl } from "./e2e-base-url-safety";
import { evaluateE2eDatabaseSafety } from "./e2e-database-safety";

export const STANDALONE_E2E_BASE_URL_ENV_VAR = "BASE";

export type StandaloneE2eSafetyResult =
  | { safe: true; baseUrl: string }
  | { safe: false; reasons: string[] };

export class UnsafeStandaloneE2eScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeStandaloneE2eScriptError";
  }
}

function baseUrlProblem(raw: string | undefined): string | null {
  if (raw === undefined || !raw.trim()) {
    return `${STANDALONE_E2E_BASE_URL_ENV_VAR} is not set (it must be given explicitly, e.g. http://localhost:3100)`;
  }
  let protocol: string;
  try {
    protocol = new URL(raw.trim()).protocol;
  } catch {
    return `${STANDALONE_E2E_BASE_URL_ENV_VAR} could not be parsed as a URL`;
  }
  if (protocol !== "http:" && protocol !== "https:") {
    return `${STANDALONE_E2E_BASE_URL_ENV_VAR} must use http:// or https:// (got "${protocol}")`;
  }
  const classification = classifyE2eBaseUrl(raw.trim());
  if (classification.kind === "malformed" || classification.kind === "missing") {
    return `${STANDALONE_E2E_BASE_URL_ENV_VAR} could not be parsed as a URL`;
  }
  if (classification.kind !== "local") {
    return `${STANDALONE_E2E_BASE_URL_ENV_VAR} resolves to a non-local host ("${classification.hostname}")`;
  }
  return null;
}

/** Pure decision: never throws, never logs, never echoes a connection string. */
export function evaluateStandaloneE2eScriptSafety(
  env: Record<string, string | undefined>,
): StandaloneE2eSafetyResult {
  const reasons: string[] = [];

  const baseProblem = baseUrlProblem(env[STANDALONE_E2E_BASE_URL_ENV_VAR]);
  if (baseProblem) reasons.push(baseProblem);

  const database = evaluateE2eDatabaseSafety({ databaseUrl: env.DATABASE_URL, env });
  if (!database.safe) reasons.push(database.reason);

  if (reasons.length > 0) return { safe: false, reasons };
  return {
    safe: true,
    baseUrl: env[STANDALONE_E2E_BASE_URL_ENV_VAR]!.trim().replace(/\/+$/, ""),
  };
}

/**
 * Call at module top level, before main() and before any Prisma query or
 * browser launch. Returns the validated base URL; throws otherwise.
 */
export function assertStandaloneE2eScriptIsSafe(
  scriptName: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const result = evaluateStandaloneE2eScriptSafety(env);
  if (result.safe) return result.baseUrl;
  throw new UnsafeStandaloneE2eScriptError(
    [
      `Refusing to run ${scriptName}:`,
      ...result.reasons.map((reason) => `  - ${reason}`),
      "This script seeds and deletes real rows and drives a browser at BASE. It only runs against a local dev server",
      "and a local, disposable tore_e2e_test database explicitly confirmed via TORE_E2E_DATABASE_IS_DISPOSABLE.",
    ].join("\n"),
  );
}
