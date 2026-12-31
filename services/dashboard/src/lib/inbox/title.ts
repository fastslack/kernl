/**
 * A title taken apart so each piece can be set in its own type: the ticket it names, the part of it, what kind of work
 * it is, what it says, and, when a question repeats its ticket after the title, what is being asked.
 * «acme/web#12:api: BUG - Login fails: web#12 (api): retry?» → web#12 · api · BUG · «Login fails» · «retry?»
 */
export type Tone = 'bug' | 'fix' | 'new' | 'info' | 'tag';
export interface TitleParts { ref: string; part: string; kind: string; tone: Tone; text: string; ask: string }

const KINDS: Record<string, Tone> = {
  BUG: 'bug', HOTFIX: 'bug', FIX: 'fix', PERF: 'fix', IMP: 'new', FEAT: 'new', NEW: 'new', INFO: 'info', DOCS: 'info', TASK: 'info', TEST: 'info', CHORE: 'info',
};
const REF = /^(?:[\w.-]+\/)*([\w.-]+#\d+)(?::([\w.-]+))?\s*[:\s]\s*(?=\S)/;
const KIND = /^(?:\[([A-Za-z]+)\]\s*(?:[-–—:]\s*)?|([A-Za-z]+)\s*[-–—:]\s+)(?=\S)/;
const TAG = /^\[([^\]]{1,24})\]\s*(?=\S)/;

export function titleParts(title: string): TitleParts {
  let text = title.trim();
  const out: TitleParts = { ref: '', part: '', kind: '', tone: 'tag', text, ask: '' };
  const ref = REF.exec(text);
  if (ref) { out.ref = ref[1]; out.part = ref[2] ?? ''; text = text.slice(ref[0].length); }
  const kind = KIND.exec(text);
  const name = (kind?.[1] ?? kind?.[2] ?? '').toUpperCase();
  const tag = TAG.exec(text);
  if (kind && KINDS[name]) { out.kind = name; out.tone = KINDS[name]; text = text.slice(kind[0].length); }
  else if (tag) { out.kind = tag[1]; text = text.slice(tag[0].length); }
  if (out.ref) {
    // The same ticket again: from there on it is the question, not the title.
    const again = text.indexOf(`: ${out.ref}`);
    if (again > 0) {
      const rest = text.slice(again + 2 + out.ref.length).replace(/^\s*(?:\([^)]*\))?\s*:?\s*/, '');
      if (rest) { out.ask = rest.charAt(0).toUpperCase() + rest.slice(1); text = text.slice(0, again); }
    }
  }
  out.text = text;
  return out;
}
