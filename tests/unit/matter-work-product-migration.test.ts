import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS = path.join(process.cwd(), "prisma/migrations");
const NAME = "20261129120000_add_matter_work_products";
const sql = readFileSync(path.join(MIGRATIONS, NAME, "migration.sql"), "utf8");
const statements = sql
  .split(/;\s*(?:\r?\n|$)/)
  .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);

describe("Matter work products migration", () => {
  it("sorts after every earlier migration (including the pending student attempts one)", () => {
    const all = readdirSync(MIGRATIONS).filter((d) => /^\d{14}_/.test(d)).sort();
    expect(all).toContain(NAME);
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261115040000_add_student_attempts"));
  });

  it("is purely additive: no DROP/TRUNCATE/DELETE/UPDATE/RENAME", () => {
    for (const statement of statements) {
      // FK referential actions ("ON DELETE CASCADE ON UPDATE CASCADE") are
      // not data changes; strip them before looking for destructive DML/DDL.
      const ddl = statement.replace(/\bON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|NO ACTION)\b/gi, "");
      expect(ddl, statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE|UPDATE|RENAME)\b/i);
    }
  });

  it("only creates the two new enums/tables and alters only those tables", () => {
    for (const statement of statements) {
      const ok =
        /^CREATE TYPE "MatterWorkProduct(Kind|Status)"/.test(statement) ||
        /^CREATE TABLE "matter_work_product(s|_versions)"/.test(statement) ||
        /^CREATE (UNIQUE )?INDEX "[^"]+" ON "matter_work_product(s|_versions)"/.test(statement) ||
        /^ALTER TABLE "matter_work_product(s|_versions)" ADD CONSTRAINT/.test(statement);
      expect(ok, statement.slice(0, 100)).toBe(true);
    }
  });

  it("references existing data only through the cascading matters FK", () => {
    const refs = [...sql.matchAll(/REFERENCES "([^"]+)"/g)].map((m) => m[1]);
    expect(refs.sort()).toEqual(["matter_work_products", "matters"]);
    expect(sql).toMatch(/REFERENCES "matters"\("id"\) ON DELETE CASCADE/);
  });

  it("backs the duplicate-save rule and lifecycle invariants at the database level", () => {
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "matter_work_products_matter_id_source_message_id_key" ON "matter_work_products"("matter_id", "source_message_id")',
    );
    expect(sql).toContain("matter_work_products_reviewed_fields");
    expect(sql).toContain("matter_work_products_archived_fields");
    expect(sql).toContain("matter_work_products_title_not_blank");
  });
});
