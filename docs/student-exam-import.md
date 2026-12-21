# Lawyer-selection examination module: import and staging steps

Status: **implemented, not applied anywhere.** No database has been written to. Nothing below has been run against staging or production.

## What is imported

| Source | Becomes |
| --- | --- |
| `ЭРҮҮГИЙН ЭРХ ЗҮЙН БОДЛОГО.docx`, `Иргэний эрх зүйн бодлого.docx`, `ЗЭ бодлого.docx`, `ҮНДСЭН ХУУЛИЙН ЭРХ ЗҮЙН БОДЛОГО.docx` | `student_exam_problems` (public part) + `student_exam_problem_keys` (model answer, outline, citations, rubric) |
| `<N>-р бүлэг … .pdf` (Supreme Court decision extracts) | `student_court_decisions`: an **index** of the table of contents (date, case number, topic, page range). No decision text is stored and nothing is linked to a problem automatically. |

DOCX files carry no page numbers, so `source_locator.page` is `null`; the paragraph range in the extracted text is recorded instead.

## Dry run (no database)

```bash
npx tsx scripts/student-exam/import-docx.ts --dir "<corrected-sources-dir>" --pdf-dir "<pdf-dir>" --report import-report.json
```

Prints and writes: problems per file, how many need review, skipped blocks (with a text excerpt), flag counts, and for each PDF the parsed index entries next to the number of dotted-leader lines found (a difference is reported, not hidden).

Missing files are reported under `missingFiles`; nothing is fabricated. Expected names are listed in `SOURCES` in the script.

## Review rules

* `IMPORTED`: parsed cleanly. Visible to students with a "not legally reviewed" notice.
* `NEEDS_REVIEW`: structure uncertain (no answer marker, empty answer, no question marker, empty statement, duplicate number). **Hidden from students** until an admin decides at `/admin/student-problems`.
* Advisory flags that do not hide a problem but are shown to students: `POSSIBLY_OUTDATED_LAW`, `OCR_NOISE_SUSPECTED`, `MODEL_ANSWER_TRUNCATED_OR_SHORT`. `POSSIBLY_OUTDATED_LAW` is a heuristic (old abbreviations such as "ЭБШ" / "ЭХ-ийн", "Эрүүгийн хууль. 2002"); it is not a legal verification and every problem is shown as "not checked against the law in force".
* Nothing is silently dropped. A stray repeated heading (e.g. a "Жич:" note) is imported as its own hidden `NEEDS_REVIEW` record; a problem whose statement repeats but whose questions or answer differ is imported and flagged `DUPLICATE_STATEMENT`. Only a byte-for-byte duplicate (same statement, questions and answer) is left out, and it is listed under `skipped` in the report. The database applies the same rule (identical statement hash **and** content hash within an area).
* Re-running the import never overwrites a reviewer's decision. If the source text changed, the problem goes back to `NEEDS_REVIEW` with `SOURCE_CHANGED`.

## Source corrections (2026-12-21)

The original four DOCX files are kept unchanged. Three source errors were corrected in copies with the same file names. The corrected set is the only one the importer and the acceptance test should be given. It is kept in the team's private storage, not in this (public) repository. In the commands below, `<corrected-sources-dir>` is a local folder holding those four files and `<pdf-dir>` is the folder with the nine court-decision PDFs.

Only `word/document.xml` of the Administrative and Criminal files changed. Every other part of those two files, and the whole Civil and Constitutional files, are byte-identical to the originals.

| # | File | Correction | Evidence in the original text |
| --- | --- | --- | --- |
| A1 | `ЗЭ бодлого.docx` | The stray second "Бодлого-11" heading at the end of the file is removed, and the "Жич:" note under it is moved into problem 14, after the statement and before "Асуулт: 1." | The note quotes the Disciplinary Committee rules 14.3 and 23.1, which problem 14's statement cites by number (membership dues, revocation of the licence). Problem 11 is about a civil registrar's dismissal and has its own statement, question and answer. The file contains no problem 15. |
| A2 | `ЗЭ бодлого.docx` | Problem 13's answer marker "Бодлого 14-ийн жишиг хариулт" becomes "Бодлого 13-ын жишиг хариулт". | The answer discusses "Нийслэлийн Засаг даргын 541 дүгээр захирамж", the subject of problem 13's questions. Problem 14 has its own marked answer. |
| A3 | `ЭРҮҮГИЙН ЭРХ ЗҮЙН БОДЛОГО.docx` | The missing marker "Бодлого 15-ын жишиг хариулт:" is added before problem 15's answer, formatted like problem 14's marker. | The answer opens with the same sentence as the marked answers of problems 13 and 14 ("Хууль зүйн дүгнэлт хийх хэм хэмжээг тодорхойлох"). |

No other text was changed. The paragraph repeated in Criminal problem 1's answer ("УДШ-ийн 1988 оны … тогтоолд зааснаар:") is an introduction to two different definitions, not a duplicate, and is left as is.

### SHA-256 of the source files

| File | Original | Corrected copy (use this) |
| --- | --- | --- |
| `ЭРҮҮГИЙН ЭРХ ЗҮЙН БОДЛОГО.docx` | `5d8ef4e980b9b5543123d9212d1e838213d4342a814f8451031def0fc5e6d644` | `0fad434c074992a9ada720353c5bd17d4bd05ee27dedcfe3bd57d8519ac7c3cf` (A3) |
| `Иргэний эрх зүйн бодлого.docx` | `d78a96780d35aeeee857284ce65332940a9cf534e278b6274a41f4d2dfa873dd` | same file, unchanged |
| `ЗЭ бодлого.docx` | `e4de94000d9f617a1047af8cd2ee80ea4cb2e9adb2cf0095fd2833f13f96d59b` | `0e9be9ed445ae40112d99d1d714a50dfc92b351abdf22daee72c97779e746954` (A1, A2) |
| `ҮНДСЭН ХУУЛИЙН ЭРХ ЗҮЙН БОДЛОГО.docx` | `71e7715576582ff00a54a20bcc70ad6e66fd0004fe0e0db37a5c540da16ac6d8` | same file, unchanged |

The acceptance test pins the right-hand column. It refuses any other file, naming it, and says so when it is given an uncorrected original.

### Original vs corrected: what differs when parsed

| | Originals | Corrected copies |
| --- | --- | --- |
| Records | 49 (Administrative 15) | 48 (Administrative 14) |
| Visible to students (`IMPORTED`) | 44 | 45 |
| Held back (`NEEDS_REVIEW`) | 5: Criminal 10 and 15, Civil 10, Administrative 6, stray Administrative "Бодлого-11" | 3: Criminal 10, Civil 10, Administrative 6 |
| Administrative 14 statement | without the "Жич:" note | with the note, before the questions |
| Administrative 13 answer marker | names problem 14 | names problem 13 |
| Criminal 15 | answer present but unmarked (`NO_ANSWER_MARKER`) | marked answer, `IMPORTED` |

## Source manifest (the corrected copies)

| File | Records | Held back (NEEDS_REVIEW) |
| --- | --- | --- |
| Criminal | 15 | Бодлого-10 (marker present, no answer text) |
| Civil | 15 | Бодлого 10 (no answer in the source) |
| Administrative | 14 | Бодлого-6 (no answer in the source) |
| Constitutional | 4 | none |
| **Total** | **48** | **3** (45 visible to students) |

Every record is a real problem; each held-back problem lacks a model answer in the source and stays hidden until one is supplied. Every non-empty line of the four files is present in exactly these records (headings are kept as labels). 0 records are left out as exact duplicates. The nine PDFs yield 48 table-of-contents entries (the chapter 10 PDF also lists 3 "Хуулийн тайлбар" sections that are reported, not indexed).

## 48-problem acceptance check (manual, before a release)

**CI does not check this manifest.** The DOCX are not in the repository, so with `STUDENT_EXAM_SOURCE_DIR` unset (as in CI and a plain `npm test`), every test in the `real DOCX sources` block of `tests/unit/student-exam-real-sources.test.ts` is reported as **skipped**. A green CI run proves the parser and import rules on synthetic fixtures and the SHA-256 guard itself, nothing about the real 48 problems. Only a run with the corrected copies, as below, does.

1. Download the four corrected DOCX from the team's private storage into an empty local folder, `<corrected-sources-dir>`. Do not commit them or put them anywhere public.
2. Check them against the right-hand column of the SHA-256 table above, for example:
   ```bash
   sha256sum "<corrected-sources-dir>"/*.docx          # Git Bash / Linux / macOS (shasum -a 256 on macOS)
   ```
   ```powershell
   Get-FileHash "<corrected-sources-dir>\*.docx" -Algorithm SHA256   # PowerShell
   ```
3. Run the acceptance test without a database. `DATABASE_URL` is not needed and should be unset:
   ```bash
   STUDENT_EXAM_SOURCE_DIR="<corrected-sources-dir>" STUDENT_EXAM_PDF_DIR="<pdf-dir>" npx vitest run tests/unit/student-exam-real-sources.test.ts
   ```
   Expected: no test skipped except the court-decision index test when `STUDENT_EXAM_PDF_DIR` is not given. If a file is not the reviewed copy, the run stops with `STUDENT_EXAM_SOURCE_DIR does not hold the reviewed corrected source files:` followed by the file name and its hash.
4. Optionally, run the dry run (no database): `npx tsx scripts/student-exam/import-docx.ts --dir "<corrected-sources-dir>"`. It must print `"problems": 48`, `"imported": 45`, `"needsReview": 3`, `"skipped": 0`, `"missingFiles": []` and `Dry run: no database was touched.`

Report the result as "manual acceptance with the corrected sources, SHA-256 verified". Do not report it as a CI result.

## Applying to a disposable or staging database (operator steps)

**Order matters.** Run the real-database tests (step 3) on the EMPTY migrated database, before importing the real problems (step 4): the exam test draws its random exams from every visible problem in the database, so imported real problems could be drawn instead of the test's own and make its assertions fail. Use one dedicated database for steps 1-5 and delete it afterwards.

1. **You create** an empty database on a PostgreSQL you own, with a name the test guard accepts: `tore_student_progress_test` or `tore_student_progress_test_<suffix>` (letters/digits only after the underscore). Example: `createdb tore_student_progress_test_acc1`. The URL host must be exactly `localhost`, `127.0.0.1` or `::1`. The test refuses anything else, and "local" alone is never treated as proof that a database is disposable. Never reuse a database that holds real data.
2. Apply the migrations to that database only (the two Student ones are `20261003000000_student_learning_progress` and `20261003120000_student_lawyer_exam`; both are additive and sort before the Spell migrations):
   ```bash
   DATABASE_URL="postgresql://<user>:<password>@localhost:5432/tore_student_progress_test_acc1" npx prisma migrate deploy
   ```
   (`prisma.config.ts` also refuses a non-local `DATABASE_URL` for mutating commands.)
3. Real-database acceptance tests. They create and remove their own users, and refuse a database that already contains any user:
   ```bash
   STUDENT_PROGRESS_TEST_DATABASE_URL="postgresql://<user>:<password>@localhost:5432/tore_student_progress_test_acc1" \
   STUDENT_PROGRESS_TEST_DB_DISPOSABLE=I_CONFIRM_THIS_DATABASE_IS_DISPOSABLE npm run test:student-db
   ```
4. Import the real sources, twice (the script refuses a non-local database and requires the confirmation variable; for staging, review and relax that guard deliberately, do not bypass it). The second run must report `created: 0`, `unchanged: 48`, `duplicate: 0`:
   ```bash
   DATABASE_URL="postgresql://<user>:<password>@localhost:5432/tore_student_progress_test_acc1" \
   STUDENT_EXAM_IMPORT_DB_CONFIRM=I_CONFIRM_THIS_DATABASE_IS_DISPOSABLE_OR_AUTHORIZED \
     npx tsx scripts/student-exam/import-docx.ts --dir "<corrected-sources-dir>" --pdf-dir "<pdf-dir>" --write
   ```
   A database that already holds an import of the uncorrected originals is not fully reconciled by importing the corrected copies into it (simulated without a database: 47 `unchanged`, 1 `changed`). Only Administrative 14 comes back as `changed` (`NEEDS_REVIEW` with `SOURCE_CHANGED`). Criminal 15 and Administrative 13 report `unchanged`, because the parser strips answer markers and their stored text is identical, so Criminal 15 keeps its old `NEEDS_REVIEW` status. The old stray "Бодлого-11" record stays behind, because the importer never deletes. In such a database an admin must approve Criminal 15, re-approve Administrative 14 and reject the stray record in `/admin/student-problems`. Starting from an empty database avoids all three.
5. Reconcile the database with the manifest above (expected: 48 problems = 15 criminal + 15 civil + 14 administrative + 4 constitutional; 48 keys; 45 `IMPORTED` + 3 `NEEDS_REVIEW`; 48 court decisions):
   ```sql
   SELECT area, review_status, count(*) FROM student_exam_problems GROUP BY 1, 2 ORDER BY 1, 2;
   SELECT count(*) FROM student_exam_problem_keys;
   SELECT count(*) FROM student_court_decisions;
   ```
6. Browser pass with two test users: run the built app with `DATABASE_URL` pointing at the same dedicated database, register two test accounts through the app's own registration page, promote one to `ADMIN` in that database to review problems, then: as user A browse/filter, study and submit a problem (the model answer appears only afterwards), start a timed exam, reload, let the timer run out, submit, self-assess; as user B confirm A's attempts, results and progress are not reachable. Check desktop and a phone-width viewport, and the loading/failure/retry/empty states.
7. As an admin, open `/admin/student-problems`, review the `NEEDS_REVIEW` items (and spot-check the `IMPORTED` ones against the DOCX), then approve.

## What is deliberately not done

* No AI grading. The score is the student's own assessment against a visible rubric, computed on the server and locked after saving. The automatic provision-coverage indicator is guidance only.
* No automatic link between problems and court decisions; no current-law verification.
* Topic and difficulty are not stated by the sources, so they stay empty until a reviewer sets them (the exam draw treats unrated problems as eligible).
