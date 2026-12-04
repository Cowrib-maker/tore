import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Client/server boundary guard.
 *
 * Walks the static import graph of every "use client" module under src/ and
 * fails if a Node built-in (node:crypto, fs, ...) is reachable. Webpack cannot
 * bundle those for the browser (UnhandledSchemeError node:crypto, seen when
 * email-verification-otp-form pulled in email-verification-token).
 *
 * Imports of "use server" modules are action references, not bundled code, so
 * the walk stops there. Type-only imports are erased and skipped too.
 */

const ROOT = resolve(__dirname, "../..");
const SRC = join(ROOT, "src");
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "crypto", "dns", "fs", "fs/promises",
  "http", "https", "net", "os", "path", "stream", "tls", "url", "util", "zlib",
  "worker_threads", "perf_hooks", "async_hooks",
]);

const IMPORT_RE =
  /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listSourceFiles(full, out);
    else if (/\.(tsx?|jsx?)$/.test(entry)) out.push(full);
  }
  return out;
}

function directive(source: string): "client" | "server" | null {
  const head = source.replace(/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  if (/^["']use client["']/.test(head)) return "client";
  if (/^["']use server["']/.test(head)) return "server";
  return null;
}

/**
 * Memo for one walk over all client entries. Many entries share the same
 * modules (ui/button, lib/utils, ...), so without it every entry re-reads and
 * re-resolves them from disk. Created inside the test, never module-level, so
 * nothing leaks between tests or runs; the tree is not modified while it lives.
 */
type WalkCache = {
  sources: Map<string, string>;
  /** Keyed by the absolute base path; the probe result depends on nothing else. */
  resolutions: Map<string, string | null>;
};

function createWalkCache(): WalkCache {
  return { sources: new Map(), resolutions: new Map() };
}

function readSource(file: string, cache: WalkCache): string {
  let source = cache.sources.get(file);
  if (source === undefined) {
    source = readFileSync(file, "utf8");
    cache.sources.set(file, source);
  }
  return source;
}

function resolveLocal(fromFile: string, spec: string, cache: WalkCache): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  else return null;
  if (cache.resolutions.has(base)) return cache.resolutions.get(base)!;
  const resolved = probe(base);
  cache.resolutions.set(base, resolved);
  return resolved;
}

function probe(base: string): string | null {
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  for (const ext of EXTENSIONS) {
    const index = join(base, `index${ext}`);
    if (existsSync(index)) return index;
  }
  return null;
}

function isNodeBuiltin(spec: string): boolean {
  return spec.startsWith("node:") || NODE_BUILTINS.has(spec);
}

function findViolations(entry: string, cache: WalkCache): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();
  const stack: { file: string; chain: string[] }[] = [{ file: entry, chain: [] }];
  while (stack.length) {
    const { file, chain } = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readSource(file, cache);
    if (file !== entry && directive(source) === "server") continue;
    const here = [...chain, relative(ROOT, file).replace(/\\/g, "/")];
    const specs: string[] = [];
    for (const m of source.matchAll(IMPORT_RE)) if (!m[2]) specs.push(m[3]!);
    for (const m of source.matchAll(DYNAMIC_RE)) specs.push(m[1]!);
    for (const spec of specs) {
      if (isNodeBuiltin(spec)) {
        violations.push(`${here.join(" -> ")} imports "${spec}"`);
        continue;
      }
      const next = resolveLocal(file, spec, cache);
      if (next) stack.push({ file: next, chain: here });
    }
  }
  return violations;
}

describe("client bundles never reach Node built-ins", () => {
  const clientEntries = listSourceFiles(SRC).filter(
    (file) => directive(readFileSync(file, "utf8")) === "client",
  );

  it("finds the client modules to check", () => {
    expect(clientEntries.length).toBeGreaterThan(20);
  });

  it("no 'use client' module statically imports a Node built-in (transitively)", () => {
    const cache = createWalkCache();
    const violations = clientEntries.flatMap((entry) => findViolations(entry, cache));
    expect([...new Set(violations)]).toEqual([]);
  });

  it("the email-verification OTP UI uses the browser-safe module", () => {
    for (const file of [
      "src/components/auth/email-verification-otp-form.tsx",
      "src/components/auth/otp-input.tsx",
    ]) {
      const source = readFileSync(join(ROOT, file), "utf8");
      expect(source).not.toContain("@/domain/services/email-verification-token");
    }
    const format = readFileSync(
      join(SRC, "domain/services/email-verification-otp-format.ts"),
      "utf8",
    );
    expect(format).not.toMatch(/from\s+["'](node:)?crypto["']/);
  });
});
