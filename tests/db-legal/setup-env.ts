import { classifyDatabaseUrl } from "../../scripts/lib/database-url-safety";

/**
 * Fail-closed guards for the legal knowledge PostgreSQL integration tests.
 * These tests INSERT and DELETE legal_knowledge_* / legal_source_archives rows,
 * so they refuse to run unless ALL of these hold:
 *  1. LEGAL_TEST_DATABASE_URL is set and its host is an exact local address
 *     (127.0.0.1 / localhost / ::1 / 0.0.0.0) — Neon Preview and Production
 *     hosts are remote and therefore always rejected;
 *  2. the database name is a dedicated throw-away name
 *     (tore_legal_it or tore_legal_it_<suffix>);
 *  3. the operator explicitly confirmed the database is disposable.
 * "Local host" alone is never treated as proof that a database is disposable.
 * The URL itself is never echoed — it may contain credentials.
 */
const url = process.env.LEGAL_TEST_DATABASE_URL;
const classification = classifyDatabaseUrl(url);
if (classification.kind !== "local") {
  throw new Error(
    `LEGAL_TEST_DATABASE_URL must point at a local, migrated database (got: ${classification.kind}).`,
  );
}
const dbName = decodeURIComponent(new URL(url!).pathname.replace(/^\//, ""));
if (!/^tore_legal_it(_[a-z0-9]+)?$/.test(dbName)) {
  throw new Error("The database name must be tore_legal_it or tore_legal_it_<suffix>.");
}
if (process.env.LEGAL_IT_DB_DISPOSABLE !== "I_CONFIRM_THIS_DATABASE_IS_DISPOSABLE") {
  throw new Error(
    "Set LEGAL_IT_DB_DISPOSABLE=I_CONFIRM_THIS_DATABASE_IS_DISPOSABLE to confirm the database can be written and deleted from.",
  );
}
process.env.DATABASE_URL = url;
process.env.AUTH_SECRET ??= "test-auth-secret-minimum-32-characters";
