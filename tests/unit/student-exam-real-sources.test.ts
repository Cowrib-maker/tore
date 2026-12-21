import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { parseCourtDecisionIndexFromPages, chapterFromFileName } from "@/application/student-exam/import/court-decision-index-parser";
import { parseProblemDocument, type ParseResult } from "@/application/student-exam/import/docx-problem-parser";
import { importParsedProblems } from "@/application/student-exam/import/import-problems";
import { buildImportReport } from "@/application/student-exam/import/import-report";
import { STUDENT_VISIBLE_STATUSES } from "@/domain/student/exam/types";

import { FakeStudentExamRepository } from "./helpers/fake-student-exam-repository";

/**
 * Release acceptance against the REAL source files. MANUAL: the DOCX are not in the repository, so without
 * STUDENT_EXAM_SOURCE_DIR every test here is SKIPPED (as in CI). A green CI run therefore says nothing about the
 * 48-problem manifest; run this with the corrected copies from the team's private storage:
 *   STUDENT_EXAM_SOURCE_DIR=<corrected-sources-dir>  STUDENT_EXAM_PDF_DIR=<pdf-dir>  npx vitest run tests/unit/student-exam-real-sources.test.ts
 * The import target is the in-memory fake repository: this proves the parser and the import rules on the real text, not a database.
 *
 * The manifest describes the corrected copies (see "Source corrections" in docs/student-exam-import.md). Every file is checked
 * against its SHA-256 before anything is parsed, so the uncorrected originals or any other version stop the run with a
 * message naming the file, instead of failing later on a count.
 */
const DOCX_DIR = process.env.STUDENT_EXAM_SOURCE_DIR;
const PDF_DIR = process.env.STUDENT_EXAM_PDF_DIR;

const SOURCES = [
  { area: "CRIMINAL", file: "ЭРҮҮГИЙН ЭРХ ЗҮЙН БОДЛОГО.docx", sha256: "0fad434c074992a9ada720353c5bd17d4bd05ee27dedcfe3bd57d8519ac7c3cf" },
  { area: "CIVIL", file: "Иргэний эрх зүйн бодлого.docx", sha256: "d78a96780d35aeeee857284ce65332940a9cf534e278b6274a41f4d2dfa873dd" },
  { area: "ADMINISTRATIVE", file: "ЗЭ бодлого.docx", sha256: "0e9be9ed445ae40112d99d1d714a50dfc92b351abdf22daee72c97779e746954" },
  { area: "CONSTITUTIONAL", file: "ҮНДСЭН ХУУЛИЙН ЭРХ ЗҮЙН БОДЛОГО.docx", sha256: "71e7715576582ff00a54a20bcc70ad6e66fd0004fe0e0db37a5c540da16ac6d8" },
] as const;

/** SHA-256 of the uncorrected originals of the two changed files, only to name them in the error message. */
const UNCORRECTED_ORIGINALS: Readonly<Record<string, string>> = {
  "5d8ef4e980b9b5543123d9212d1e838213d4342a814f8451031def0fc5e6d644": "ЭРҮҮГИЙН ЭРХ ЗҮЙН БОДЛОГО.docx",
  "e4de94000d9f617a1047af8cd2ee80ea4cb2e9adb2cf0095fd2833f13f96d59b": "ЗЭ бодлого.docx",
};

/** Empty when every source file exists and has the reviewed SHA-256; otherwise one line per problem file. */
function sourceHashProblems(dir: string): string[] {
  const problems: string[] = [];
  for (const s of SOURCES) {
    const full = path.join(dir, s.file);
    if (!fs.existsSync(full)) {
      problems.push(`${s.file}: missing`);
      continue;
    }
    const actual = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (actual === s.sha256) continue;
    const hint = UNCORRECTED_ORIGINALS[actual] === s.file ? " (this is the UNCORRECTED original)" : "";
    problems.push(`${s.file}: SHA-256 ${actual}${hint}, expected ${s.sha256}`);
  }
  return problems;
}

/** The reviewed manifest of the corrected files (counts established by reading the extracted text, see docs/student-exam-import.md). */
const MANIFEST = {
  records: { CRIMINAL: 15, CIVIL: 15, ADMINISTRATIVE: 14, CONSTITUTIONAL: 4 },
  // Each held-back problem has no model answer in the source; nothing else is held back.
  heldBack: ["CRIMINAL Бодлого-10", "CIVIL Бодлого 10", "ADMINISTRATIVE Бодлого-6"],
  exactDuplicatesSkipped: 0,
  courtDecisionEntries: 48,
};

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const parsed: ParseResult[] = [];
const rawByFile = new Map<string, string>();

async function load() {
  if (parsed.length) return;
  const problems = sourceHashProblems(DOCX_DIR!);
  if (problems.length) {
    throw new Error(
      `STUDENT_EXAM_SOURCE_DIR does not hold the reviewed corrected source files:\n  ${problems.join("\n  ")}\n` +
        'Use the corrected copies (docs/student-exam-import.md, "Source corrections").',
    );
  }
  // Filled only once every file has been extracted, so a failure part-way never leaves a partial set for the next test.
  const results: ParseResult[] = [];
  const raws = new Map<string, string>();
  for (const s of SOURCES) {
    const raw = (await mammoth.extractRawText({ path: path.join(DOCX_DIR!, s.file) })).value;
    raws.set(s.file, raw);
    results.push(parseProblemDocument(raw, s.area, s.file));
  }
  for (const [k, v] of raws) rawByFile.set(k, v);
  parsed.push(...results);
}

// Runs everywhere, CI included: proves the SHA-256 guard itself, without needing the real DOCX.
describe("real-source SHA-256 guard", () => {
  it("reports a missing file and a wrong file by name, and accepts nothing that is not the reviewed copy", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "student-exam-sources-"));
    try {
      fs.writeFileSync(path.join(dir, SOURCES[0].file), "not the reviewed document");
      const problems = sourceHashProblems(dir);
      expect(problems).toHaveLength(SOURCES.length);
      expect(problems[0]).toMatch(new RegExp(`^${SOURCES[0].file}: SHA-256 [0-9a-f]{64}, expected ${SOURCES[0].sha256}$`, "u"));
      for (const [i, s] of SOURCES.entries()) if (i > 0) expect(problems[i]).toBe(`${s.file}: missing`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins four distinct hashes, and none of them is an uncorrected original", () => {
    const pinned = SOURCES.map((s) => s.sha256);
    expect(new Set(pinned).size).toBe(SOURCES.length);
    for (const h of pinned) {
      expect(h).toMatch(/^[0-9a-f]{64}$/);
      expect(UNCORRECTED_ORIGINALS[h]).toBeUndefined();
    }
  });
});

describe.skipIf(!DOCX_DIR)("real DOCX sources", () => {
  it("all four files are the reviewed corrected copies (SHA-256) and parse to the reviewed manifest", async () => {
    expect(sourceHashProblems(DOCX_DIR!)).toEqual([]);
    await load();
    for (const r of parsed) expect(r.problems.length, r.sourceFile).toBe(MANIFEST.records[r.area]);
    expect(parsed.flatMap((r) => r.skipped)).toHaveLength(MANIFEST.exactDuplicatesSkipped);
  }, 30_000); // extracting the four DOCX takes 4-5 s, right at vitest's 5 s default; a timeout here also left `parsed` half-filled for the later tests

  it("holds back exactly the reviewed records, and students cannot list them", async () => {
    await load();
    const held = parsed.flatMap((r) => r.problems.filter((p) => p.reviewStatus === "NEEDS_REVIEW").map((p) => `${p.area} ${p.ordinalLabel.replace(":", "")}`));
    expect(held.sort()).toEqual([...MANIFEST.heldBack].sort());

    const repo = new FakeStudentExamRepository();
    await importParsedProblems(parsed.flatMap((r) => r.problems), { studentExamRepository: repo });
    const visible = await repo.listProblems({ statuses: STUDENT_VISIBLE_STATUSES });
    expect(visible).toHaveLength(parsed.flatMap((r) => r.problems).length - MANIFEST.heldBack.length);
    for (const v of visible) expect(v.reviewStatus).not.toBe("NEEDS_REVIEW");
    const visibleKeys = new Set(visible.map((v) => `${v.area}|${v.sourceLocator.paragraphStart}`));
    for (const r of parsed) for (const p of r.problems) if (p.reviewStatus === "NEEDS_REVIEW") expect(visibleKeys.has(`${p.area}|${p.locator.paragraphStart}`)).toBe(false);
  });

  it("every non-empty source line is preserved verbatim in some record (nothing silently discarded)", async () => {
    await load();
    for (const r of parsed) {
      const raw = rawByFile.get(r.sourceFile)!;
      const lines = raw.split(/\r?\n/).map((t, i) => ({ t: t.trim(), n: i + 1 })).filter((x) => x.t);
      const haystack = norm(r.problems.map((p) => [p.statement, ...p.questions, p.modelAnswer ?? ""].join("\n")).join("\n"));
      const missing = lines.filter((l) => {
        if (l.n === 1 || /^Бодлого[\s-]*\d+\s*[:.]?\s*$/iu.test(l.t.normalize("NFC"))) return false; // document title and problem headings (kept as labels)
        if (haystack.includes(norm(l.t))) return false;
        const body = l.t.replace(/^(?:Бодлого[\s-]*\d+[\s-]*(?:ийн|ын|ний|ны)?[\s-]*)?(?:жишиг|жишгэ)\s+(?:хариулт|харилт)\s*[:.]?\s*/iu, "");
        return body !== l.t && body !== "" ? !haystack.includes(norm(body)) : body === l.t;
      });
      expect(missing.map((m) => `${r.sourceFile}:${m.n}`), r.sourceFile).toEqual([]);
    }
  });

  it("locators point at the real paragraph ranges and the headings they name", async () => {
    await load();
    for (const r of parsed) {
      const lines = rawByFile.get(r.sourceFile)!.split(/\r?\n/);
      for (const p of r.problems) {
        expect(lines[p.locator.paragraphStart - 1]!.trim(), `${r.sourceFile} ${p.ordinalLabel}`).toBe(p.locator.heading);
        expect(p.locator.paragraphEnd).toBeGreaterThanOrEqual(p.locator.paragraphStart);
        expect(p.locator.page).toBeNull(); // DOCX has no page numbers; none is invented
      }
    }
  });

  it("topic and difficulty are never set by the importer; advisory flags never hide a problem by themselves", async () => {
    await load();
    const repo = new FakeStudentExamRepository();
    await importParsedProblems(parsed.flatMap((r) => r.problems), { studentExamRepository: repo });
    for (const p of repo.problems.values()) {
      expect(p.topic).toBeNull();
      expect(p.difficulty).toBeNull();
    }
    const advisoryOnly = parsed.flatMap((r) => r.problems).filter((p) => p.flags.length > 0 && p.flags.every((f) => ["POSSIBLY_OUTDATED_LAW", "OCR_NOISE_SUSPECTED", "MODEL_ANSWER_TRUNCATED_OR_SHORT"].includes(f)));
    expect(advisoryOnly.length).toBeGreaterThan(0);
    for (const p of advisoryOnly) expect(p.reviewStatus).toBe("IMPORTED");
  });

  it("separates the answer key from everything a student sees, using the real answers", async () => {
    await load();
    const repo = new FakeStudentExamRepository();
    const all = parsed.flatMap((r) => r.problems);
    await importParsedProblems(all, { studentExamRepository: repo });
    const publicJson = JSON.stringify(await repo.listProblems({ statuses: ["IMPORTED", "NEEDS_REVIEW", "APPROVED", "REJECTED"] }));
    for (const p of all) {
      if (!p.modelAnswer) continue;
      const sample = p.modelAnswer.slice(0, 80);
      if (p.statement.includes(sample) || p.questions.join(" ").includes(sample)) continue; // an answer that quotes the question is not a leak
      expect(publicJson.includes(sample), `${p.area} ${p.ordinalLabel}`).toBe(false);
    }
  });

  it("a second import creates nothing, and counts reconcile with the source manifest", async () => {
    await load();
    const repo = new FakeStudentExamRepository();
    const all = parsed.flatMap((r) => r.problems);
    const first = await importParsedProblems(all, { studentExamRepository: repo });
    const second = await importParsedProblems(all, { studentExamRepository: repo });
    expect(first).toMatchObject({ created: all.length, duplicate: 0, changed: 0 });
    expect(second).toMatchObject({ created: 0, unchanged: all.length, duplicate: 0, changed: 0 });
    expect(repo.problems.size).toBe(Object.values(MANIFEST.records).reduce((a, b) => a + b, 0));
    expect(repo.keys.size).toBe(repo.problems.size);
    const report = buildImportReport(parsed);
    expect(report.totals.problems).toBe(repo.problems.size);
    expect(report.totals.needsReview).toBe(MANIFEST.heldBack.length);
  });

  it("the three source corrections are in place: every record is a real problem and every answer marker names its own problem", async () => {
    await load();
    const all = parsed.flatMap((r) => r.problems);
    const find = (area: string, ordinal: number) => {
      const hits = all.filter((p) => p.area === area && p.ordinal === ordinal);
      expect(hits, `${area} ${ordinal}`).toHaveLength(1);
      return hits[0]!;
    };

    // Each area's ordinals run 1..N exactly once: no stray repeated heading is parsed as a record.
    for (const r of parsed) expect(r.problems.map((p) => p.ordinal), r.sourceFile).toEqual(r.problems.map((_, i) => i + 1));
    expect(all.filter((p) => p.flags.includes("DUPLICATE_ORDINAL"))).toEqual([]);

    // A1: the "Жич" note quoting the Disciplinary Committee rules 14.3 and 23.1 is part of Administrative problem 14's statement,
    // after the facts and before the questions, so students see it.
    const adm14 = find("ADMINISTRATIVE", 14);
    expect(adm14.statement).toMatch(/\n\nЖич: МӨХ-ны Сахилгын хорооны дүрмийн 14\.3 дахь зүйлд/u);
    expect(adm14.statement.indexOf("Жич:")).toBeGreaterThan(adm14.statement.indexOf("Иргэн “А” нь"));
    expect(adm14.questions[0]).toMatch(/^Асуулт: 1\. Шүүх нэхэмжлэлийг хүлээн авах уу\?/u);
    expect(adm14.reviewStatus).toBe("IMPORTED");

    // A2 and A3: each answer marker in every source names the problem it belongs to.
    for (const r of parsed) {
      const lines = rawByFile.get(r.sourceFile)!.split(/\r?\n/);
      for (const p of r.problems) {
        const block = lines.slice(p.locator.paragraphStart, p.locator.paragraphEnd);
        for (const l of block) {
          const m = /^Бодлого[\s-]*(\d+)[\s-]*(?:ийн|ын|ний|ны)?[\s-]*(?:жишиг|жишгэ)\s+(?:хариулт|харилт)/iu.exec(l.trim().normalize("NFC"));
          if (m) expect(Number(m[1]), `${r.sourceFile} ${p.ordinalLabel}`).toBe(p.ordinal);
        }
      }
    }
    const adm13 = find("ADMINISTRATIVE", 13);
    expect(adm13.modelAnswer).toMatch(/^Хариулт 1: Нийслэлийн Засаг даргын 541 дүгээр захирамж/u);
    expect(adm13.reviewStatus).toBe("IMPORTED");

    const crim15 = find("CRIMINAL", 15);
    expect(crim15.flags).not.toContain("NO_ANSWER_MARKER");
    expect(crim15.modelAnswer).toMatch(/^Хууль зүйн дүгнэлт хийх хэм хэмжээг тодорхойлох Бодлогын нөхцөлөөс үзэхэд Дөл/u);
    expect(crim15.statement).not.toContain("Хууль зүйн дүгнэлт хийх хэм хэмжээг");
    expect(crim15.reviewStatus).toBe("IMPORTED");
  });
});

describe.skipIf(!PDF_DIR)("real court-decision PDFs", () => {
  const files = () => fs.readdirSync(PDF_DIR!).filter((f) => chapterFromFileName(f) !== null && f.toLowerCase().endsWith(".pdf")).sort();

  it("all nine extracts are present and only the table of contents is indexed (no decision text)", async () => {
    expect(files()).toHaveLength(9);
    let total = 0;
    for (const f of files()) {
      const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(path.join(PDF_DIR!, f))));
      const { text } = await extractText(pdf, { mergePages: false });
      const r = parseCourtDecisionIndexFromPages(text, "CRIMINAL", f);
      total += r.entries.length;
      // every entry is metadata: a short topic line, a date, a case number and a page range
      for (const e of r.entries) {
        expect(e.topic.length, `${f} ${e.caseNumber}`).toBeLessThan(400);
        expect(Object.keys(e).sort()).toEqual(["area", "caseNumber", "chapter", "courtDate", "pageFrom", "pageTo", "sourceFile", "sourceKey", "topic"]);
        expect(e.pageFrom).not.toBeNull();
      }
      // the TOC is only the first page(s); the decisions themselves start after it
      expect(r.tocPages).toBeLessThanOrEqual(2);
      expect(r.tocPages).toBeLessThan(text.length);
      // leader lines that are not decisions (e.g. "Хуулийн тайлбар" sections) are reported rather than hidden
      expect(r.leaderLines - r.entries.length).toBeGreaterThanOrEqual(0);
    }
    expect(total).toBe(MANIFEST.courtDecisionEntries);
  });
});
