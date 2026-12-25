/**
 * What a table column holds, read from its values, so the table can size and draw it without the view saying so:
 *
 * - `id`: a short reference to the record (`#227`, `MIN-12`, `42`), the same shape on every row. A narrow, muted
 *   column: it names the row, the row's title says what it is.
 * - `tag`: a handful of short words repeated down the column (`seguridad`, `utilidad`; `chico`, `mediano`). Read as
 *   chips and offered as quick filters, like a state. As plain text each one took a wide column of its own.
 *
 * Anything else is left to `kindOf`.
 */
export type ColumnShape = 'id' | 'tag' | null;

const ID = /^#?[A-Za-z]{0,4}[-_]?\d{1,7}$/;

export function columnShape(values: unknown[]): ColumnShape {
  const vals = values.map((v) => (v === null || v === undefined ? '' : String(v).trim())).filter((s) => s !== '');
  if (!vals.length) return null;
  if (vals.every((s) => s.length <= 10 && ID.test(s)) && vals.some((s) => /\D/.test(s))) return 'id';
  // A tag column repeats itself: few distinct values, each a word or two, and more rows than values.
  const distinct = new Set(vals.map((s) => s.toLowerCase()));
  if (vals.length >= 3 && distinct.size <= 6 && distinct.size < vals.length && vals.every((s) => s.length <= 18 && !/\d{3,}/.test(s))) return 'tag';
  return null;
}
