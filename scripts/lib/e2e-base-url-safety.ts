/**
 * Fail-closed guard for the HTTP/browser destination every tests/e2e/**
 * file resolves its real `fetch`/Playwright calls against. Built in direct
 * response to a reproduced incident: every E2E file computes its target as
 * `process.env.TORE_E2E_BASE_URL ?? process.env.NEXT_PUBLIC_APP_URL ??
 * "http://localhost:3000"`, and `.env` sets `NEXT_PUBLIC_APP_URL` to the
 * real production domain (`https://www.tore.mn`). With `TORE_E2E_BASE_URL`
 * unset, that fallback chain silently resolved to production — and a real
 * run sent a live `/api/health` request, a live `/api/auth/csrf` request,
 * and one live (rejected) login POST to `https://www.tore.mn` before this
 * guard existed. No production data was mutated (the login was rejected
 * before any write path), but nothing had ever verified the destination at
 * all.
 *
 * Mirrors scripts/lib/e2e-database-safety.ts: pure functions only — no
 * process.exit, no console output, no network I/O — so this stays trivially
 * unit-testable, and the same exact-match local-hostname allowlist
 * discipline as scripts/lib/database-url-safety.ts (an allowlist of known
 * local addresses is the fail-closed direction; a denylist of "known remote
 * patterns" is not).
 */

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

export type E2eBaseUrlClassification =
  | { kind: "local"; hostname: string }
  | { kind: "remote"; hostname: string }
  | { kind: "missing" }
  | { kind: "malformed" };

/**
 * Reproduces the exact fallback chain every tests/e2e/*.e2e.test.ts file
 * uses for its own `baseUrl` constant, so this guard evaluates the SAME
 * value the test is about to send real requests to — not a guess at it.
 */
export function resolveE2eBaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env.TORE_E2E_BASE_URL ?? env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

export function classifyE2eBaseUrl(raw: string | undefined | null): E2eBaseUrlClassification {
  if (!raw || !raw.trim()) {
    return { kind: "missing" };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { kind: "malformed" };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { kind: "malformed" };
  }

  if (LOCAL_HOSTNAMES.has(hostname)) {
    return { kind: "local", hostname };
  }
  return { kind: "remote", hostname };
}

export class UnsafeE2eBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeE2eBaseUrlError";
  }
}

/**
 * The fail-closed entry point. Call once, early, before any E2E test file
 * sends a real request — e.g. from tests/e2e/setup-env.ts, right alongside
 * assertE2eDatabaseWriteIsSafe. Throws unless the resolved base URL's
 * hostname is local, refusing the entire suite rather than letting even one
 * request reach a non-local destination.
 */
export function assertE2eBaseUrlIsSafe(
  env: Record<string, string | undefined> = process.env,
): void {
  const resolved = resolveE2eBaseUrl(env);
  const classification = classifyE2eBaseUrl(resolved);
  if (classification.kind === "local") {
    return;
  }

  const reason =
    classification.kind === "remote"
      ? `it resolves to a non-local host ("${classification.hostname}")`
      : classification.kind === "malformed"
        ? "it could not be parsed as a URL"
        : "it is not set";

  throw new UnsafeE2eBaseUrlError(
    [
      `Refusing to run E2E tests: the resolved base URL (TORE_E2E_BASE_URL ?? NEXT_PUBLIC_APP_URL ??`,
      `"http://localhost:3000") is not local — ${reason}.`,
      "Every tests/e2e/**/*.e2e.test.ts file sends real HTTP/browser requests to this exact URL.",
      `Set TORE_E2E_BASE_URL="http://localhost:3000" (or another local address) explicitly before`,
      "running this suite — never rely on NEXT_PUBLIC_APP_URL's production default.",
    ].join(" "),
  );
}
