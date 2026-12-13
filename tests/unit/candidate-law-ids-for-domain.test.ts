import { describe, expect, it } from "vitest";

import { candidateLawIdsForDomain } from "@/engine/citation/canonical-law-titles";

describe("candidateLawIdsForDomain", () => {
  it("maps CRIMINAL to the Criminal Code only", () => {
    expect(candidateLawIdsForDomain("CRIMINAL")).toEqual(["11634"]);
  });

  it("maps CIVIL to the Civil Code only — the Labor Law is chosen per question, never added automatically", () => {
    expect(candidateLawIdsForDomain("CIVIL")).toEqual(["299"]);
  });

  it("is case-insensitive", () => {
    expect(candidateLawIdsForDomain("civil")).toEqual(["299"]);
  });

  it("returns an empty list for ADMINISTRATIVE — no canonical entry yet, never guesses", () => {
    expect(candidateLawIdsForDomain("ADMINISTRATIVE")).toEqual([]);
  });

  it("returns an empty list for null or an unknown domain", () => {
    expect(candidateLawIdsForDomain(null)).toEqual([]);
    expect(candidateLawIdsForDomain("SOMETHING_ELSE")).toEqual([]);
  });
});
