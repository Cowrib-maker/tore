/**
 * Unicode White_Space — the characters PostgreSQL's [[:space:]] matches under
 * the builtin C.UTF-8 provider (Neon / CI legal-db). JavaScript's \s differs
 * (adds U+FEFF, drops U+0085), so the set is spelled out by code point.
 */
const WHITE_SPACE_CODE_POINTS: readonly number[] = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];

const STORE_WHITESPACE_RUN = new RegExp(`[${String.fromCodePoint(...WHITE_SPACE_CODE_POINTS)}]+`, "gu");

/**
 * TypeScript mirror of the generated column legal_knowledge_documents.title_norm
 * (migration 20261213120000_add_legal_knowledge_title_norm):
 *   lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g')))
 * Whitespace runs → one space, outer spaces removed, lower-cased. Nothing
 * else: punctuation, "/…/" suffixes and trailing "тухай" / "хууль" stay, so an
 * equality on this value never widens to another law or a satellite act.
 * Not normalizeLawTitle, which is for law identity, not for store matching.
 *
 * Dependency-free on purpose: imported by both the in-memory search
 * (article-search.ts) and canonical-law-titles.ts without an import cycle.
 */
export function titleNormForStore(title: string): string {
  return title.replace(STORE_WHITESPACE_RUN, " ").replace(/^ +| +$/g, "").toLowerCase();
}
