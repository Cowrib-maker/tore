import { config as loadDotenv } from "dotenv";

import { assertE2eBaseUrlIsSafe } from "../../scripts/lib/e2e-base-url-safety";
import { assertE2eDatabaseWriteIsSafe } from "../../scripts/lib/e2e-database-safety";

/**
 * Load local env before any E2E file imports app modules (@/lib/env).
 * Secrets stay in environment files — never in source.
 *
 * Mirrors Next.js's own `.env.local` > `.env` precedence (plain
 * `dotenv.config()` only ever reads `.env`, which silently diverges from
 * what `npm run dev` actually sees): load `.env.local` first so its values
 * win, then `.env` without override so it only fills in anything
 * `.env.local` didn't set. Found via a real divergence — `npm run dev`
 * started cleanly with local-only overrides in `.env.local`, but this
 * suite's own env validation still failed on the original `.env` values.
 */
loadDotenv({ path: ".env.local" });
loadDotenv({ path: ".env" });

/**
 * Fail-closed incident response: an earlier run of this suite wrote real
 * seed/test data to a remote Neon-hosted DATABASE_URL because nothing here
 * ever checked what it was pointed at. This runs before any E2E test file
 * in this directory — every one of them writes through the real `prisma`
 * singleton — and refuses the entire suite unless DATABASE_URL is
 * hostname-local, its database name matches the disposable-test naming
 * convention, AND it is explicitly, deliberately confirmed disposable —
 * all three required together. See scripts/lib/e2e-database-safety.ts for
 * why hostname alone is not enough.
 */
assertE2eDatabaseWriteIsSafe({ databaseUrl: process.env.DATABASE_URL, env: process.env });

/**
 * Fail-closed incident response #2: a real run of this suite sent live
 * requests (a /api/health probe, a /api/auth/csrf fetch, and one rejected
 * login POST) to https://www.tore.mn — production — because every
 * tests/e2e/*.e2e.test.ts file's own `baseUrl` falls back to
 * NEXT_PUBLIC_APP_URL (which .env sets to that production domain) whenever
 * TORE_E2E_BASE_URL is unset. Nothing here ever verified the destination
 * before this guard existed, mirroring exactly the missing-check shape that
 * caused the DATABASE_URL incident above. See
 * scripts/lib/e2e-base-url-safety.ts for the resolution logic this
 * reproduces and checks before any test file gets to use it for real.
 */
assertE2eBaseUrlIsSafe(process.env);
