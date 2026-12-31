import { describe, it, expect } from 'bun:test';
import { titleParts } from './title.js';

const parts = (t: string) => { const { ref, part, kind, tone, text, ask } = titleParts(t); return [ref, part, kind, tone, text, ask]; };

describe('titleParts', () => {
  it('takes apart a question about a ticket', () => {
    expect(parts('web#12:api: BUG - Login fails: web#12 (api): retry it?')).toEqual(['web#12', 'api', 'BUG', 'bug', 'Login fails', 'Retry it?']);
    expect(parts('acme/web#12: [FIX] Slow list')).toEqual(['web#12', '', 'FIX', 'fix', 'Slow list', '']);
    expect(parts('web#12: noindex on x.com/SDK: web#12: no changes')).toEqual(['web#12', '', '', 'tag', 'noindex on x.com/SDK', 'No changes']);
  });
  it('a kind or a tag with no ticket', () => {
    expect(parts('IMP - New header')).toEqual(['', '', 'IMP', 'new', 'New header', '']);
    expect(parts('[Security] web: update ws')).toEqual(['', '', 'Security', 'tag', 'web: update ws', '']);
  });
  it('leaves any other title as it is, and never an empty one', () => {
    for (const t of ['example.com: publish /pricing', 'Reply to Ana - today', 'web#12', 'BUG - ', '[x]', 'Info for the team', '']) expect(titleParts(t)).toMatchObject({ kind: '', text: t.trim(), ask: '' });
  });
});
