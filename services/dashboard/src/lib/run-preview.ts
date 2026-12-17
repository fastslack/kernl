const fields = ['answer', 'comment', 'summary', 'message', 'text', 'content', 'result', 'output', 'error', 'description', 'title', 'data'];

// Graph previews can end mid-string. Keep only the readable part of a known field.
function partialText(raw: string): string {
  for (const field of fields) {
    const match = raw.match(new RegExp('"' + field + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)'));
    if (!match?.[1]) continue;
    try { return JSON.parse('"' + match[1] + '"'); } catch { return ''; }
  }
  return '';
}

function readable(value: unknown, depth = 0): string {
  if (depth > 5 || !value) return '';
  if (typeof value === 'string') {
    const raw = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').replace(/^json\s*(?=[{[])/i, '');
    if (!/^(?:\{\s*(?:"|\})|\[\s*(?:\{|"|\]|\d)|"\s*[{[])/.test(raw)) return raw;
    try { return readable(JSON.parse(raw), depth + 1); }
    catch { return readable(partialText(raw), depth + 1); }
  }
  if (typeof value !== 'object') return '';
  const items = Array.isArray(value) ? value : fields.map(key => (value as Record<string, unknown>)[key]);
  for (const item of items) {
    const text = readable(item, depth + 1);
    if (text) return text;
  }
  return '';
}

export function runPreview(value?: string): string {
  return readable(value).replace(/[*`]/g, '').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 400);
}

// Preserve the existing markdown renderer for ordinary prose and SDK envelopes.
export function resultSections(text: string) {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').replace(/^json\s*/i, '');
  if (!raw.startsWith('{')) return [];
  try {
    const obj = JSON.parse(raw);
    const keys = ['answer', 'comment', 'summary', 'reasoning', 'evidence', 'unverified', 'recommendation', 'next_steps'];
    return keys.flatMap(key => {
      const value = obj[key];
      const lines = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && !!v.trim());
      return lines.length ? [{ key, lines }] : [];
    });
  } catch {
    const preview = runPreview(text);
    return preview ? [{ key: 'text', lines: [preview] }] : [];
  }
}
