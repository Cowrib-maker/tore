-- TORE NEXT M1: Work Product v1 (Matter Findings). Purely additive: two new
-- enums and two new tables; the only link to existing data is a FK to matters.
-- File only: never applied to Preview/Production as part of this change.

-- CreateEnum
CREATE TYPE "MatterWorkProductKind" AS ENUM ('RESEARCH_MEMO', 'AI_ANSWER');

-- CreateEnum
CREATE TYPE "MatterWorkProductStatus" AS ENUM ('DRAFT', 'REVIEWED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "matter_work_products" (
    "id" TEXT NOT NULL,
    "matter_id" TEXT NOT NULL,
    "kind" "MatterWorkProductKind" NOT NULL,
    "title" TEXT NOT NULL,
    "status" "MatterWorkProductStatus" NOT NULL DEFAULT 'DRAFT',
    "source_conversation_id" TEXT NOT NULL,
    "source_message_id" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "matter_work_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "matter_work_product_versions" (
    "id" TEXT NOT NULL,
    "work_product_id" TEXT NOT NULL,
    "version_number" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "citations" JSONB NOT NULL,
    "provider" "AIProvider",
    "model" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "matter_work_product_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "matter_work_products_matter_id_created_at_idx" ON "matter_work_products"("matter_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "matter_work_products_matter_id_source_message_id_key" ON "matter_work_products"("matter_id", "source_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "matter_work_product_versions_work_product_id_version_number_key" ON "matter_work_product_versions"("work_product_id", "version_number");

-- AddForeignKey
ALTER TABLE "matter_work_products" ADD CONSTRAINT "matter_work_products_matter_id_fkey" FOREIGN KEY ("matter_id") REFERENCES "matters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matter_work_product_versions" ADD CONSTRAINT "matter_work_product_versions_work_product_id_fkey" FOREIGN KEY ("work_product_id") REFERENCES "matter_work_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Database-level backstops for the application invariants.
ALTER TABLE "matter_work_products" ADD CONSTRAINT "matter_work_products_title_not_blank" CHECK (length(btrim("title")) > 0 AND length("title") <= 200);
ALTER TABLE "matter_work_products" ADD CONSTRAINT "matter_work_products_reviewed_fields" CHECK ("status" <> 'REVIEWED' OR ("reviewed_by_user_id" IS NOT NULL AND "reviewed_at" IS NOT NULL));
ALTER TABLE "matter_work_products" ADD CONSTRAINT "matter_work_products_archived_fields" CHECK (("status" = 'ARCHIVED') = ("archived_at" IS NOT NULL));
ALTER TABLE "matter_work_product_versions" ADD CONSTRAINT "matter_work_product_versions_number_positive" CHECK ("version_number" >= 1);
