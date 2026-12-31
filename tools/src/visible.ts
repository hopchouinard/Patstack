// How text of a document, of a file name or of Git is written where a person reads it. It comes
// from a repository that is not trusted.

// What a line must not hold as it is: it would break, hide or reorder the line on a screen. The
// backslash is escaped too, so that no name can spell an escape.
const UNPRINTABLE = /[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

// An escape that `visible` wrote, or one character.
const UNIT = /\\(?:\\|u\{[0-9a-f]+\})|[^]/gu;

const MAX_LENGTH = 200;

/** The text on one line. A run of spaces, which could wrap into what looks like another, is one. */
export const visible = (text: string): string =>
  text
    .replace(/\p{Zs}{2,}/gu, ' ')
    .replace(UNPRINTABLE, (char) =>
      char === '\\' ? '\\\\' : `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
    );

/** A visible text, cut when it is long, but never within an escape. */
export function cut(text: string): string {
  if (text.length <= MAX_LENGTH) return text;
  let end = 0;
  for (const [unit] of text.matchAll(UNIT)) {
    if (end + unit.length > MAX_LENGTH) break;
    end += unit.length;
  }
  return `${text.slice(0, end)}... [cut]`;
}

/** A piece of foreign text, as a finding quotes it. */
export const excerpt = (text: string): string => cut(visible(text));
