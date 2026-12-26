/**
 * Typed text as an FTS5 MATCH expression that only names words.
 *
 * FTS5 has its own query language: a stray quote or dash is a syntax error, and
 * operators reach code paths a word search never needs. Everything but letters
 * and digits separates words, and each word is quoted so FTS5 reads it literally.
 * Returns "" when no word is left; the caller skips the search.
 */
export function ftsWords(raw: string, join: "AND" | "OR" = "AND"): string {
  const words = raw.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.map((w) => `"${w}"`).join(join === "OR" ? " OR " : " ");
}
