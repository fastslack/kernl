/**
 * Personal details and secrets that should not leave in a file meant for other
 * people: office packs, exported agents and offices. A safety net, not a
 * guarantee: it knows shapes (an address, a key, a path), not meanings, so
 * whoever shares the file still reads it first.
 */
const REDACTIONS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[secret]"],
  // Credentials inside a URL, before the address rule eats half of them.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[secret]@"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[secret]"],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|glpat)[-_][A-Za-z0-9_-]{12,}\b/g, "[secret]"],
  [/\b(?:AIza[0-9A-Za-z_-]{30,}|A(?:KIA|SIA)[A-Z0-9]{16})\b/g, "[secret]"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g, "Bearer [secret]"],
  [/\b(password|passwd|secret|token|api[_-]?key)(\s*[:=]\s*["']?)(?=[^\s"']*\d)[^\s"'[\]]{8,}/gi, "$1$2[secret]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hex]"],
  [/\/(?:Users|home)\/[^/\s"'`]+/g, "~"],
  [/\b[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~"],
  // Addresses of the owner's own network.
  [/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/g, "[address]"],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, by] of REDACTIONS) out = out.replace(re, by);
  // Phone numbers: 9+ digits with the usual separators — not dates, versions or times.
  return out.replace(/(?<![\w.:])\+?\d[\d\s().-]{7,}\d(?![\w.:])/g, (m) =>
    (m.match(/\d/g) ?? []).length >= 9 && !/^\d{4}-\d{2}-\d{2}/.test(m.trim()) ? "[phone]" : m,
  );
}

/** Every string inside a JSON value, keys left alone. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  }
  return value;
}
