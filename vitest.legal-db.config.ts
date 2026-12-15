import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Real-PostgreSQL integration tests for legal knowledge retrieval (PR1 CIVIL
 * candidate exclusion). Isolated from `npm test` and from the Spell DB suite.
 * It only runs against a database that passes every guard in
 * tests/db-legal/setup-env.ts. CI runs it on PostgreSQL 18 with the builtin
 * C.UTF-8 locale provider, matching Neon (job `legal-db`).
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/db-legal/**/*.db.test.ts"],
    setupFiles: ["tests/db-legal/setup-env.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    server: { deps: { inline: [/next-auth/, /@auth\/core/] } },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "next/server": path.resolve(__dirname, "./node_modules/next/server.js"),
    },
  },
});
