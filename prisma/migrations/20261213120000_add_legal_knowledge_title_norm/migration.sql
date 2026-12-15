-- title_norm: a normalized copy of "title" for exact title matching in SQL.
--   1. every run of whitespace ([[:space:]]) becomes one space;
--   2. leading / trailing spaces are removed (btrim);
--   3. the result is lower-cased (lower(), the database collation).
-- No other change: punctuation, "/…/" suffixes and trailing words such as
-- "тухай" / "хууль" are kept, so equality never widens to another law.
--
-- GENERATED ALWAYS ... STORED: PostgreSQL computes it for every existing row
-- when the column is added (this rewrites the table) and for every insert /
-- update afterwards. "title" itself is not modified, and the column cannot be
-- written by the application. The expression uses only immutable built-ins
-- (regexp_replace, btrim, lower), as generated columns require.
--
-- Prisma has no schema attribute for generated columns, so the field is
-- declared as an optional String in schema.prisma and must never be written.
ALTER TABLE "legal_knowledge_documents"
  ADD COLUMN "title_norm" TEXT
  GENERATED ALWAYS AS (lower(btrim(regexp_replace("title", '[[:space:]]+', ' ', 'g')))) STORED;
