import { describe, expect, it } from "vitest";

import manifestTitles from "../fixtures/legalinfo-manifest-titles.json";
import { detectExactCitation } from "@/engine/citation";
import {
  canonicalLawEntryById,
  LABOR_LAW_LAW_ID,
  lawIdlessExclusionTitles,
  REPEALED_LABOR_LAW_ID,
  resolveCanonicalLawIdentity,
} from "@/engine/citation/canonical-law-titles";
import {
  classifyActTitle,
  documentIsCanonicalLaw,
  isRelatedActOf,
  isSatelliteActTitle,
  namesSatelliteAct,
  normalizeLawTitle,
  rankAcrossLawsRoundRobin,
} from "@/engine/citation/law-title-identity";
import { canonicalizeLawTitle } from "@/infrastructure/legal-web-research/legalinfo-title-discovery";

/**
 * Law identity helpers (law-title-identity.ts). Titles below are real
 * legalinfo.mn titles; tests/fixtures/legalinfo-manifest-titles.json is the
 * {lawId, title} projection of the 947-document discovery manifest.
 */
const TITLES = manifestTitles as { lawId: string; title: string }[];
const titleOf = (lawId: string) => {
  const found = TITLES.find((entry) => entry.lawId === lawId);
  if (!found) throw new Error(`fixture has no lawId ${lawId}`);
  return found.title;
};

const LABOR_LAW = canonicalLawEntryById(LABOR_LAW_LAW_ID)!;
const LABOR_REVISED_TITLE = titleOf("16230709635751"); // ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/
const LABOR_REPEALING_TITLE = titleOf("16230709584961"); // ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ
const LABOR_IMPLEMENTING_TITLE = titleOf("16230709602851"); // ...-ИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ

describe("normalizeLawTitle", () => {
  it("I1. folds the revised edition, the plain title and a citation hint to one key", () => {
    for (const variant of [LABOR_REVISED_TITLE, "ХӨДӨЛМӨРИЙН ТУХАЙ", "Хөдөлмөрийн тухай хууль", "Хөдөлмөрийн тухай"]) {
      expect(normalizeLawTitle(variant)).toBe("хөдөлмөрийн");
    }
  });

  it("I2. strips HTML markup that some stored titles carry", () => {
    expect(normalizeLawTitle('<span lang="EN-US">ИРГЭНИЙ ХУУЛЬ</span>')).toBe("иргэний");
  });

  it("I3. never folds a repealing or implementing act onto the law it names", () => {
    expect(normalizeLawTitle(LABOR_REPEALING_TITLE)).not.toBe("хөдөлмөрийн");
    expect(normalizeLawTitle(LABOR_IMPLEMENTING_TITLE)).not.toBe("хөдөлмөрийн");
  });

  it("I9. stays in step with the official-web tier's canonicalizeLawTitle on every manifest title", () => {
    const mismatches = TITLES.filter((entry) => !entry.title.includes("<")).filter(
      (entry) => normalizeLawTitle(entry.title) !== canonicalizeLawTitle(entry.title),
    );
    expect(mismatches).toEqual([]);
  });
});

describe("documentIsCanonicalLaw", () => {
  it("I4. accepts the canonical lawId with an accepted title", () => {
    expect(documentIsCanonicalLaw({ lawId: LABOR_LAW_LAW_ID, title: LABOR_REVISED_TITLE }, LABOR_LAW)).toEqual({
      ok: true,
      via: "law_id",
    });
  });

  it("I5. rejects a row without lawId as identity_unproven, even with the exact title", () => {
    for (const lawId of [null, undefined, "", "   "]) {
      expect(documentIsCanonicalLaw({ lawId, title: "ХӨДӨЛМӨРИЙН ТУХАЙ" }, LABOR_LAW)).toEqual({
        ok: false,
        reason: "identity_unproven",
      });
    }
  });

  it("I6. rejects the repealed 1999 Labor Law (lawId 565) despite an identical title", () => {
    expect(documentIsCanonicalLaw({ lawId: "565", title: "ХӨДӨЛМӨРИЙН ТУХАЙ" }, LABOR_LAW)).toEqual({
      ok: false,
      reason: "law_id_mismatch",
    });
  });

  it("I7. rejects the canonical lawId paired with another law's title (mis-tagged row)", () => {
    expect(
      documentIsCanonicalLaw({ lawId: LABOR_LAW_LAW_ID, title: titleOf("564") }, LABOR_LAW),
    ).toEqual({ ok: false, reason: "title_conflict" });
  });

  it("I8. rejects satellite acts whatever lawId they carry", () => {
    for (const lawId of [LABOR_LAW_LAW_ID, "16230709584961", null]) {
      expect(documentIsCanonicalLaw({ lawId, title: LABOR_REPEALING_TITLE }, LABOR_LAW)).toEqual({
        ok: false,
        reason: "related_act",
      });
    }
    expect(documentIsCanonicalLaw({ lawId: LABOR_LAW_LAW_ID, title: titleOf("9406") }, LABOR_LAW)).toEqual({
      ok: false,
      reason: "satellite_act",
    });
  });
});

describe("classifyActTitle — 947 manifest titles", () => {
  it("C1. classifies the whole manifest into the measured buckets", () => {
    const counts: Record<string, number> = {};
    for (const entry of TITLES) {
      const { kind } = classifyActTitle(entry.title);
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    expect(TITLES).toHaveLength(947);
    expect(counts).toEqual({ REPEALING: 232, IMPLEMENTING: 126, AMENDING: 1, CONSTITUTION: 1, LAW: 587 });
  });

  it("C2. relates only the Labor Law's own repealing / implementing acts to the Labor Law", () => {
    const related = TITLES.filter((entry) => isRelatedActOf(entry.title, "ХӨДӨЛМӨРИЙН ТУХАЙ")).map(
      (entry) => entry.lawId,
    );
    expect(related.sort()).toEqual(["16230709584961", "16230709602851"]);

    // Other labour-titled acts and laws are not the Labor Law's satellites.
    for (const lawId of ["9406", "11754", "12463", "16760149877381", "563", "564", "566"]) {
      expect(isRelatedActOf(titleOf(lawId), "ХӨДӨЛМӨРИЙН ТУХАЙ")).toBe(false);
    }
  });

  it("C3. unwraps a nested satellite act to its root law", () => {
    const nested = "ГАЗРЫН ТУХАЙ ХУУЛИЙГ ДАГАЖ МӨРДӨХ ЖУРМЫН ТУХАЙ ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ";
    expect(classifyActTitle(nested)).toEqual({ kind: "REPEALING", rootSubject: "газрын" });
    expect(isRelatedActOf(nested, "ГАЗРЫН ТУХАЙ")).toBe(true);
  });

  it("C4. does not treat a title that mentions repeal mid-sentence as a repealing act", () => {
    expect(classifyActTitle(titleOf("17333257341971")).kind).toBe("LAW");
    expect(classifyActTitle(titleOf("364")).kind).toBe("LAW");
  });

  it("C5. a repealing act that names no law relates to no law", () => {
    const subjectless = "ХУУЛЬ ХҮЧИНГҮЙ БОЛСОНД ТООЦОХ ТУХАЙ";
    expect(classifyActTitle(subjectless)).toEqual({ kind: "REPEALING", rootSubject: null });
    expect(isRelatedActOf(subjectless, "ХӨДӨЛМӨРИЙН ТУХАЙ")).toBe(false);
    expect(isSatelliteActTitle(subjectless)).toBe(true);
  });

  it("C6. amending acts are their own kind, never the law itself", () => {
    const amending = "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬД НЭМЭЛТ, ӨӨРЧЛӨЛТ ОРУУЛАХ ТУХАЙ";
    expect(classifyActTitle(amending)).toEqual({ kind: "AMENDING", rootSubject: "хөдөлмөрийн" });
    expect(documentIsCanonicalLaw({ lawId: LABOR_LAW_LAW_ID, title: amending }, LABOR_LAW).ok).toBe(false);
    expect(classifyActTitle(titleOf("368")).kind).toBe("AMENDING");
    expect(classifyActTitle(titleOf("367")).kind).toBe("CONSTITUTION");
  });
});

describe("citation hints that name a satellite act", () => {
  it("does not map the Labor Law's repealing act onto the Labor Law entry", () => {
    expect(namesSatelliteAct("Хөдөлмөрийн тухай хууль хүчингүй болсонд тооцох тухай")).toBe(true);
    expect(resolveCanonicalLawIdentity({ titleHint: "Хөдөлмөрийн тухай хууль хүчингүй болсонд тооцох тухай" }).entry).toBeNull();
    expect(resolveCanonicalLawIdentity({ titleHint: "Хөдөлмөрийн тухай" }).entry?.lawId).toBe(LABOR_LAW_LAW_ID);
  });

  it("ordinary questions and law names are not satellite-act requests", () => {
    for (const text of ["Хөдөлмөрийн гэрээг цуцлах", "Иргэний хуулийн 310 дугаар зүйл", "хууль бусаар халсан"]) {
      expect(namesSatelliteAct(text)).toBe(false);
    }
  });
});

describe("rankAcrossLawsRoundRobin", () => {
  const item = (id: string, score: number) => ({ item: id, score });

  it("gives every law with a match its best item before filling by score", () => {
    const labor = [item("Х1", 0.6), item("Х2", 0.58)];
    const civil = [item("И1", 0.95), item("И2", 0.9), item("И3", 0.85)];
    expect(rankAcrossLawsRoundRobin([labor, civil], 3)).toEqual(["Х1", "И1", "И2"]);
  });

  it("breaks score ties by plan order and handles empty groups", () => {
    expect(rankAcrossLawsRoundRobin([[], [item("И1", 0.8)]], 3)).toEqual(["И1"]);
    expect(rankAcrossLawsRoundRobin([[item("Х1", 0.8), item("Х2", 0.7)], [item("И1", 0.8), item("И2", 0.7)]], 4)).toEqual([
      "Х1",
      "И1",
      "Х2",
      "И2",
    ]);
  });

  it("never exceeds the limit, even when there are more laws than slots", () => {
    expect(rankAcrossLawsRoundRobin([[item("A", 1)], [item("B", 1)], [item("C", 1)]], 2)).toEqual(["A", "B"]);
  });
});

describe("canonical law resolution is an exact title match, never a substring (H1)", () => {
  it.each([
    "Иргэний хэрэг шүүхэд хянан шийдвэрлэх тухай хуулийн 1 дүгээр зүйл",
    "Иргэний бүртгэлийн тухай хуулийн 1 дүгээр зүйл",
    "Эрүүгийн хэрэг хянан шийдвэрлэх тухай хуулийн 1 дүгээр зүйл",
  ])("a law whose name only contains a canonical alias is not that law: %s", (query) => {
    const citation = detectExactCitation(query);
    expect(citation).not.toBeNull();
    expect(citation?.preferredLawIds).toEqual([]);
    expect(resolveCanonicalLawIdentity(citation!).entry).toBeNull();
  });

  it.each([
    ["Иргэний хуулийн 1 дүгээр зүйл", "299"],
    ["Монгол Улсын Иргэний хуулийн 1 дүгээр зүйл", "299"],
    ["2015 оны 6 сарын 1-нд Иргэний хуулийн 1 дүгээр зүйл", "299"],
    ["Эрүүгийн хуулийн 17.1 дүгээр зүйл", "11634"],
    ["МУ-ын Эрүүгийн хуулийн 1 дүгээр зүйл", "11634"],
    ["Монгол Улсын Үндсэн хуулийн 16 дугаар зүйл", "367"],
    ["Хөдөлмөрийн тухай хуулийн 80 дугаар зүйл", LABOR_LAW_LAW_ID],
    ["Хөдөлмөрийн хуулийн 80 дугаар зүйл", LABOR_LAW_LAW_ID],
  ])("the canonical name or alias still resolves: %s", (query, lawId) => {
    expect(detectExactCitation(query)?.preferredLawIds).toEqual([lawId]);
  });

  it("the Constitutional Court law resolves by its own title, not via the Constitution", () => {
    expect(resolveCanonicalLawIdentity({ titleHint: "Монгол Улсын Үндсэн хуулийн цэцийн тухай" }).preferredLawIds).toEqual(["365"]);
    expect(resolveCanonicalLawIdentity({ titleHint: "Үндсэн хуулийн цэц" }).preferredLawIds).toEqual(["365"]);
  });
});

describe("REPEALED_LABOR_LAW_ID (L1)", () => {
  it("is the 1999 Labor Law id, exported from the canonical registry", () => {
    expect(REPEALED_LABOR_LAW_ID).toBe("565");
    expect(canonicalLawEntryById(REPEALED_LABOR_LAW_ID)).toBeNull();
  });
});

describe("canonical key ignores parser leftovers that are never part of a law's name (H1)", () => {
  it("resolves a chained cross-reference's second law, but not a law that only contains the alias", () => {
    expect(resolveCanonicalLawIdentity({ titleHint: "заасны дагуу Иргэний" }).preferredLawIds).toEqual(["299"]);
    expect(
      resolveCanonicalLawIdentity({ titleHint: "заасны дагуу Иргэний хэрэг шүүхэд хянан шийдвэрлэх тухай" }).entry,
    ).toBeNull();
  });
});

describe("lawIdlessExclusionTitles — exact Labor Law title forms for lawId-less rows (M2b)", () => {
  const titles = lawIdlessExclusionTitles(LABOR_LAW_LAW_ID);

  it("lists the bare, \"ХУУЛЬ\" and revised-edition forms of the Labor Law's accepted title", () => {
    expect(titles).toEqual([
      "ХӨДӨЛМӨРИЙН ТУХАЙ",
      "ХӨДӨЛМӨРИЙН ТУХАЙ /Шинэчилсэн найруулга/",
      "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ",
      "ХӨДӨЛМӨРИЙН ТУХАЙ ХУУЛЬ /Шинэчилсэн найруулга/",
    ]);
  });

  it("every form is the Labor Law by canonical identity and none is a satellite act", () => {
    for (const title of titles) {
      expect(normalizeLawTitle(title)).toBe(normalizeLawTitle("ХӨДӨЛМӨРИЙН ТУХАЙ"));
      expect(isSatelliteActTitle(title)).toBe(false);
    }
  });

  it("over all 947 manifest titles it matches exactly the Labor Law itself — no other law, repealing or implementing act", () => {
    const wanted = new Set(titles.map((title) => title.toLocaleLowerCase("mn-MN")));
    const matched = TITLES.filter((entry) => wanted.has(entry.title.toLocaleLowerCase("mn-MN")));
    expect(matched.map((entry) => entry.lawId)).toEqual([LABOR_LAW_LAW_ID]);
  });

  it("is empty for an id outside the registry", () => {
    expect(lawIdlessExclusionTitles("does-not-exist")).toEqual([]);
  });
});
