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

describe('a character that shows as nothing', () => {
  const BLANK = [
    ...[0x3164, 0x115f, 0x1160, 0xffa0, 0x034f, 0xfe0f, 0xe0100, 0x200b, 0x00ad], // ignorable
    ...[
      0x2800, 0xfffc, 0x11d45, 0x11d97, 0x13441, 0x13442, 0x16fe4, 0x1d159, 0x1da7f, 0x1da80,
      0x11f48,
    ], // blank
    ...[0xe000, 0x10fffd, 0x0378, 0xffff], // private use, unassigned
  ];

  it.each(BLANK.map((code) => code.toString(16)))('is an escape: U+%s', (hex) => {
    const char = String.fromCodePoint(parseInt(hex, 16));
    const escape = `\\u{${hex}}`;
    expect(visible(`a${char}b`)).toBe(`a${escape}b`);
    expect(visible(char.repeat(300))).toBe(escape.repeat(300));
    // Each run of spaces beside it is still one.
    const spaces = ' '.repeat(300);
    expect(visible(`a${spaces}${char}${spaces}b`)).toBe(`a ${escape} b`);
  });

  it('leaves ordinary text as it is', () => {
    const texts = [
      'L\u2019\u00e9l\u00e8ve na\u00eff a d\u00e9j\u00e0 re\u00e7u \u00ab\u00a0No\u00ebl\u00a0\u00bb \u00e0 l\u2019\u0153uvre.',
      'e\u0301le\u0300ve',
      '\u8a2d\u8a08\u3068\u5b9f\u88c5\u3001\ud55c\uad6d\uc5b4',
      '\u0440\u0435\u0448\u0435\u043d\u0438\u0435 \u{1f600}',
    ];
    for (const text of texts) expect(visible(text)).toBe(text);
  });

  it('takes no more than linear time', () => {
    const long = ' \u3164  '.repeat(250_000);
    const start = performance.now();
    visible(long);
    expect(performance.now() - start).toBeLessThan(2000);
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
