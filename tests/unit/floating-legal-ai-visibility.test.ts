import { describe, expect, it } from "vitest";

import { shouldHideFloatingLegalAi } from "@/components/legal-ai/floating-legal-ai-widget";

describe("shouldHideFloatingLegalAi", () => {
  it("keeps the existing rules: hidden on unknown path, home and every /legal-ai route", () => {
    expect(shouldHideFloatingLegalAi(null)).toBe(true);
    expect(shouldHideFloatingLegalAi("/")).toBe(true);
    expect(shouldHideFloatingLegalAi("/legal-ai")).toBe(true);
    expect(shouldHideFloatingLegalAi("/legal-ai/anything")).toBe(true);
  });

  it("hides inside a Matter, where the widget's chat could not be linked or saved to that Matter", () => {
    expect(shouldHideFloatingLegalAi("/matters/matter-abc123")).toBe(true);
    expect(shouldHideFloatingLegalAi("/matters/matter-abc123/ai")).toBe(true);
    expect(shouldHideFloatingLegalAi("/matters/m1/work-products/wp1")).toBe(true);
  });

  it("still shows on the Matters list, the new-Matter form and every other page", () => {
    expect(shouldHideFloatingLegalAi("/matters")).toBe(false);
    expect(shouldHideFloatingLegalAi("/matters/new")).toBe(false);
    expect(shouldHideFloatingLegalAi("/client/dashboard")).toBe(false);
    expect(shouldHideFloatingLegalAi("/lawyer/workspace")).toBe(false);
    expect(shouldHideFloatingLegalAi("/mattersx")).toBe(false);
  });
});
