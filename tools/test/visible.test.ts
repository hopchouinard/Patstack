import { describe, expect, it } from 'vitest';
import { cut, excerpt, visible } from '../src/visible.ts';

describe('visible', () => {
  it('writes what would break, hide or reorder a line as an escape', () => {
    expect(visible('a\u202eb\u0085c\u2028d\\e\ud800f')).toBe(
      'a\\u{202e}b\\u{85}c\\u{2028}d\\\\e\\u{d800}f',
    );
  });

  it('writes a run of spaces of any kind as one, and keeps a single one', () => {
    expect(visible(`a${' '.repeat(300)}b\u2003\u3000c\u00a0d e`)).toBe('a b c\u00a0d e');
  });
});

describe('cut', () => {
  it('cuts at 200 characters, with a sign', () => {
    const whole = 'a'.repeat(200);
    expect(cut(whole)).toBe(whole);
    expect(cut(`${whole}b`)).toBe(`${whole}... [cut]`);
  });

  it('never cuts an escape or a character in two', () => {
    const before = 'a'.repeat(199);
    for (const char of ['\u202e', '\\', '\u{1f600}']) {
      expect(excerpt(`${before}${char}b`)).toBe(`${before}... [cut]`);
    }
    expect(excerpt(`${'a'.repeat(198)}\\b`)).toBe(`${'a'.repeat(198)}\\\\... [cut]`);
  });
});
