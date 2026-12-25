import { describe, expect, it } from 'bun:test';
import { richText, codeSpans } from './richtext.js';

describe('richText', () => {
  it('escapes markup before anything else', () => {
    expect(richText('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(richText('`<b>`')).toBe('<p><code>&lt;b&gt;</code></p>');
  });

  it('reads code, bold and italics', () => {
    expect(richText('En `dev`, **una baja** y *no* un borrado')).toBe('<p>En <code>dev</code>, <strong>una baja</strong> y <em>no</em> un borrado</p>');
  });

  it('does not read bold inside code', () => {
    expect(richText('`a **b** c`')).toBe('<p><code>a **b** c</code></p>');
  });

  it('makes lists of dash and numbered lines', () => {
    expect(richText('Antes:\n- uno\n- dos')).toBe('<p>Antes:</p><ul><li>uno</li><li>dos</li></ul>');
    expect(richText('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
  });

  it('keeps paragraphs apart and lines of one paragraph together', () => {
    expect(richText('a\nb\n\nc')).toBe('<p>a<br>b</p><p>c</p>');
  });

  it('joins an indented line to the item above', () => {
    expect(richText('- uno\n  sigue')).toBe('<ul><li>uno sigue</li></ul>');
  });

  it('counts code spans', () => {
    expect(codeSpans('`a` y `b` pero no c')).toBe(2);
  });
});
