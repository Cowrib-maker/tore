# ADR-009 — Matter Work Products v1 (Matter Findings)

| Field | Value |
|-------|-------|
| **ADR** | 009 |
| **Title** | Matter Work Products v1 and the `authorizeMatter` seam |
| **Status** | Proposed |
| **Date** | 2026-11-29 |
| **Related** | [ADR-001](./adr-001-tenant-model.md), [ADR-003](./adr-003-organization-model.md), [ADR-004](./adr-004-membership-model.md) |

## Context

Matter Research (`/api/matters/[id]/research`) and matter AI chat (`/matters/[id]/ai`) already produce grounded, cited answers through the guarded `LegalAiService.createTurn` pipeline (entitlement, rate limit, verified authorities, `guardUngroundedCitations`). The answers exist only as `AIMessage` / `AICitation` rows inside a conversation: a lawyer cannot keep a reviewed result on the Matter, mark it reviewed, or find it again. This is TORE NEXT milestone M1, the first foundational workflow of the Legal OS architecture (persistent, reviewable legal work products).

## Decision

1. **Two new tables, file-only migration** `20261129120000_add_matter_work_products`:
   - `matter_work_products`: kind (`RESEARCH_MEMO` | `AI_ANSWER`), title, status (`DRAFT` | `REVIEWED` | `ARCHIVED`), source conversation/message ids, review/archive attribution.
   - `matter_work_product_versions`: immutable content plus a frozen citation snapshot (JSON), provider/model. V1 writes exactly version 1.
   - Purely additive. The only link to existing data is a cascading FK to `matters`. CHECK constraints back the lifecycle invariants.
2. **Server-side copy, never client content.** `POST /api/matters/[id]/work-products` accepts only `sourceMessageId` (plus an optional `kind` label and `title`). The use case verifies, in order:
   1. Matter access (`authorizeMatter`).
   2. The message exists.
   3. Its conversation's `matterId` is this Matter.
   4. The conversation's `userId` is the actor.
   5. `role = ASSISTANT` with non-empty content.

   Content and citations are then copied from the database. A message from another Matter or user fails exactly like a missing one (404).
3. **Citation snapshot is client-safe.** Each `AICitation` row is normalised with the same `toSafeLegalAiCitation` used by chat/research: title, article, paragraph and source URL, plus an HTML-stripped, capped excerpt. Every entry is typed `VERIFIED_LEGAL_SOURCE`. The raw `reference` (engine document/version/node ids) is never stored. `MATTER_DOCUMENT` and `FIRM_KNOWLEDGE` citation types arrive with the milestones that produce them.
4. **No duplicates.** A unique `(matter_id, source_message_id)` constraint is the race-safe backstop. A repeat save returns the existing work product (`200`, `created: false`) instead of creating another; a lost race resolves to the winner.
5. **Fixed lifecycle** (`matter-work-product-status.ts`):
   - DRAFT → REVIEWED / ARCHIVED
   - REVIEWED → DRAFT / ARCHIVED
   - ARCHIVED → DRAFT

   Same-status and ARCHIVED → REVIEWED are rejected (409). REVIEWED stamps reviewer and time; DRAFT clears them. Archived items cannot be renamed. Content and citations are immutable through `PATCH`.
6. **`authorizeMatter(actor, matterId, action, repo)`** is the single Matter access seam, with actions `view` | `edit` | `use_ai` | `save_work_product` | `review_work_product`. In M1 every action is exactly the previous owner-only rule (missing → NotFound, unowned → Forbidden). `requireOwnedMatter` is now a thin `view` call into it, so no existing caller changes behaviour. Organization-scoped access (M3) extends this one function.
7. **No AI cost.** Saving, listing, reviewing and archiving make no model calls and consume no entitlement. The AI work already happened (and was billed) in the guarded research or chat turn.
8. **HTTP surface.** All handlers require `requireActor`. Writes also require a verified email and a per-user rate limit of 60 per 15 minutes, keyed `matter-work-product-write:{userId}`, defined beside the feature so the shared limiter module is untouched. NOT_FOUND and FORBIDDEN both map to the same 404 body.
   - `GET/POST /api/matters/[matterId]/work-products`
   - `GET/PATCH /api/matters/[matterId]/work-products/[workProductId]`
9. **UI.**
   - "Хэрэгт хадгалах" (Save to matter) on Matter Research results and on persisted assistant messages in matter chat (including reopened history).
   - A "Хадгалсан дүгнэлтүүд" (Saved findings) card on the matter page.
   - A detail page `/matters/[id]/work-products/[wpId]` with content, the citation snapshot, rename, review, archive and restore.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Accept content and citations from the browser | Lets a client forge "reviewed legal work" with fabricated citations; breaks provenance. |
| FK from work product to `ai_messages` | Deleting a conversation would delete or orphan reviewed work; the snapshot must outlive its source. |
| Reuse `CaseAiAnalysis` / `CaseDraft` | FK'd to the lawyer-only `CaseFile` engine container; Matter is the generic container (unifying the two is a later milestone). |
| A single table with content inline | Editing (later milestones) would rewrite reviewed history; versions keep it append-only from day one. |
| A placeholder enum covering every future kind | Unused kinds look like features that do not exist; kinds are added with their generators. |

## Consequences

- One more pending migration joins the release gate. It is additive and independent of the existing drift (the seven 20261003 student tables). Never use `prisma db push` or schema sync to apply it; apply it only through the normal reviewed migration path after the Production preflight.
- `LegalAiStoredMessage` gains an optional `id`. `listMessages` selects it; `toModelHistory` still maps role and content only, so nothing new reaches a model.
- Research responses now include `messageId`.

## Out of scope (later milestones)

Firm or organization sharing, per-matter members, reviewer assignment, editing into new versions, document and contract analysis, agent runs, the new AppShell or command palette.
