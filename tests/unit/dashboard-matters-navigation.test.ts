import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { en } from "@/i18n/dictionaries/en";
import { ko } from "@/i18n/dictionaries/ko";
import { mn } from "@/i18n/dictionaries/mn";
import { zh } from "@/i18n/dictionaries/zh";
import { marketplaceEn } from "@/i18n/dictionaries/marketplace/en";
import { marketplaceKo } from "@/i18n/dictionaries/marketplace/ko";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";
import { marketplaceZh } from "@/i18n/dictionaries/marketplace/zh";

/**
 * Product-flow guard: Dashboard -> My Matters -> Matter -> Matter AI ->
 * Finding. The shell nav already listed Matters; the client and lawyer
 * dashboard sidebars did not, so a user starting on their dashboard had no
 * way into a Matter. Next.js page modules may not export helpers, so the
 * sidebar arrays are read from source.
 */

const ROOT = resolve(__dirname, "../..");

function sidebarHrefs(pagePath: string, builder: string): string[] {
  const source = readFileSync(join(ROOT, pagePath), "utf8");
  const start = source.indexOf(`function ${builder}(`);
  expect(start, `${builder} not found in ${pagePath}`).toBeGreaterThan(-1);
  const listStart = source.indexOf("return [", start);
  const body = source.slice(listStart, source.indexOf("];", listStart));
  return [...body.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]!);
}

describe("dashboard sidebars reach Matters and Legal AI", () => {
  it("client dashboard: Legal AI then My Matters, each once", () => {
    const hrefs = sidebarHrefs("src/app/client/dashboard/page.tsx", "citizenSidebarItems");
    expect(hrefs.filter((h) => h === "/matters")).toHaveLength(1);
    expect(hrefs.filter((h) => h === "/legal-ai")).toHaveLength(1);
    expect(hrefs.indexOf("/matters")).toBe(hrefs.indexOf("/legal-ai") + 1);
    // Profile stays reachable from the sidebar after the quick-action swap.
    expect(hrefs).toContain("/client/profile");
  });

  it("client dashboard: a Matters quick action, with translated help text", () => {
    const source = readFileSync(join(ROOT, "src/app/client/dashboard/page.tsx"), "utf8");
    expect(source).toMatch(/title=\{d\.navMatters\}\s*description=\{cd\.mattersHelp\}\s*href="\/matters"/);
  });

  it("lawyer dashboard: My Matters and Legal AI, each once", () => {
    const hrefs = sidebarHrefs("src/app/lawyer/dashboard/page.tsx", "lawyerSidebarItems");
    expect(hrefs.filter((h) => h === "/matters")).toHaveLength(1);
    expect(hrefs.filter((h) => h === "/legal-ai")).toHaveLength(1);
    expect(hrefs).toContain("/lawyer/workspace/cases");
  });

  it("every locale has non-empty labels for the new entries", () => {
    for (const dict of [en, ko, mn, zh]) {
      expect(dict.dashboard.navMatters.trim()).not.toBe("");
      expect(dict.dashboard.navLegalChat.trim()).not.toBe("");
    }
    for (const dict of [marketplaceEn, marketplaceKo, marketplaceMn, marketplaceZh]) {
      expect(dict.clientDashboard.mattersHelp.trim()).not.toBe("");
    }
    expect(mn.dashboard.navMatters).toBe("Миний хэргүүд");
  });
});
