// The renderer lives with the extensions' shared library, so extension pages (the agenda's day sheet) and the
// dashboard's panels render a record's text the same way. Relative path: bun test does not read the $shared alias.
export { richText, codeSpans } from '../../../../kernel/assets/extensions/_shared/richtext';
