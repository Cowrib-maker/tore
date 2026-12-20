import { describe, expect, it } from "vitest";

import {
  assertE2eBaseUrlIsSafe,
  classifyE2eBaseUrl,
  resolveE2eBaseUrl,
  UnsafeE2eBaseUrlError,
} from "../../scripts/lib/e2e-base-url-safety";

/**
 * Incident regression coverage: tests/e2e/lawyer-journey.e2e.test.ts (and
 * every sibling tests/e2e/*.e2e.test.ts file) sent real HTTP/browser
 * requests to https://www.tore.mn — production — because its own baseUrl
 * fallback (TORE_E2E_BASE_URL ?? NEXT_PUBLIC_APP_URL ?? "http://localhost:3000")
 * silently resolved to NEXT_PUBLIC_APP_URL's production value whenever
 * TORE_E2E_BASE_URL was unset. These tests exercise only pure URL/env
 * classification — no real HTTP request, local or remote, is ever sent
 * here.
 */

describe("resolveE2eBaseUrl", () => {
  it("prefers TORE_E2E_BASE_URL over everything else", () => {
    expect(
      resolveE2eBaseUrl({
        TORE_E2E_BASE_URL: "http://localhost:3000",
        NEXT_PUBLIC_APP_URL: "https://www.tore.mn",
      }),
    ).toBe("http://localhost:3000");
  });

  it("reproduces the exact incident: falls back to NEXT_PUBLIC_APP_URL (production) when TORE_E2E_BASE_URL is unset", () => {
    expect(resolveE2eBaseUrl({ NEXT_PUBLIC_APP_URL: "https://www.tore.mn" })).toBe(
      "https://www.tore.mn",
    );
  });

  it("falls back to localhost:3000 when neither is set", () => {
    expect(resolveE2eBaseUrl({})).toBe("http://localhost:3000");
  });

  it("strips trailing slashes", () => {
    expect(resolveE2eBaseUrl({ TORE_E2E_BASE_URL: "http://localhost:3000///" })).toBe(
      "http://localhost:3000",
    );
  });
});

describe("classifyE2eBaseUrl", () => {
  it.each(["127.0.0.1", "localhost", "0.0.0.0"])(
    "classifies %s as local",
    (host) => {
      expect(classifyE2eBaseUrl(`http://${host}:3000`)).toEqual({
        kind: "local",
        hostname: host,
      });
    },
  );

  it("classifies the real production domain as remote", () => {
    expect(classifyE2eBaseUrl("https://www.tore.mn")).toEqual({
      kind: "remote",
      hostname: "www.tore.mn",
    });
  });

  it("classifies a missing value as missing, not local", () => {
    expect(classifyE2eBaseUrl(undefined)).toEqual({ kind: "missing" });
    expect(classifyE2eBaseUrl("")).toEqual({ kind: "missing" });
  });

  it("classifies an unparseable value as malformed, not local", () => {
    expect(classifyE2eBaseUrl("not a url")).toEqual({ kind: "malformed" });
  });
});

describe("assertE2eBaseUrlIsSafe", () => {
  it("passes silently when TORE_E2E_BASE_URL is explicitly local", () => {
    expect(() =>
      assertE2eBaseUrlIsSafe({ TORE_E2E_BASE_URL: "http://localhost:3000" }),
    ).not.toThrow();
  });

  it("refuses — reproducing the exact incident — when only the production NEXT_PUBLIC_APP_URL is set", () => {
    expect(() =>
      assertE2eBaseUrlIsSafe({ NEXT_PUBLIC_APP_URL: "https://www.tore.mn" }),
    ).toThrow(UnsafeE2eBaseUrlError);
  });

  it("passes when nothing is set at all, since the hardcoded fallback is itself local", () => {
    expect(() => assertE2eBaseUrlIsSafe({})).not.toThrow();
  });

  it("refuses a malformed TORE_E2E_BASE_URL rather than silently falling through", () => {
    expect(() => assertE2eBaseUrlIsSafe({ TORE_E2E_BASE_URL: "not a url" })).toThrow(
      UnsafeE2eBaseUrlError,
    );
  });
});
