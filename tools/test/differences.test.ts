// What differs between a contract at the trusted revision and in the working tree
// (core/KNOWLEDGE-RESOLUTION.md section 6.3).

import { describe, expect, it } from 'vitest';
import { compareVersions, type Version } from '../src/differences.ts';
import { parseDocument } from '../src/grammar.ts';
import { loadDocument } from '../src/loading.ts';
import { location } from '../src/location.ts';
import { contract, document, record } from './tree.ts';

const PLACE = location('repository', null, 'REVIEW.md');
const FRONT = ['patstack: contract/0.1', 'contract: review', 'status: proposed'];
const FENCE = '```';

const loaded = (bytes: Uint8Array | null): Version => ({
  loaded: loadDocument(bytes, PLACE, 'contract', '2026-12-31'),
  bytes,
});
const version = (text: string): Version => loaded(new TextEncoder().encode(text));

const compare = (trusted: string | null, working: string | null) =>
  compareVersions(
    trusted === null ? null : version(trusted),
    working === null ? null : version(working),
  );
const lines = (trusted: string | null, working: string | null): string[] =>
  compare(trusted, working).map(({ text }) => text);

/** A valid contract whose `body` starts inside "## Rules". */
const source = (body: string, front = FRONT, preamble = ''): string =>
  ['---', ...front, '---', preamble, '## Decisions', '## Applicability', '## Rules', body].join(
    '\n',
  );

const decision = (id: string, ...fields: string[]) => record(id, ['status: approved', ...fields]);

const RULE = '- [REV-001] MUST: Tests pass.';
const TWO_ITEMS = contract(RULE, decision('REV-002'));
const INVALID = 'no front matter\n';

describe('differences between two versions', () => {
  it('lists the example of the core', () => {
    const example = (keyword: string, applicability: string) =>
      [
        '---',
        'patstack: contract/0.1',
        'contract: review',
        'status: approved',
        'approved_by: Jane Doe',
        'approved_on: "2026-11-20"',
        '---',
        '## Applicability',
        '',
        applicability,
        '',
        '## Rules',
        '',
        `- [REV-002] ${keyword}: Every public API change includes regression tests.`,
        '',
        '## Decisions',
      ].join('\n');
    const all = 'Applies to all production code in this repository.';
    const trusted = version(example('MUST', all));
    const working = version(example('WITHDRAWN', `${all.slice(0, -1)} except \`legacy/\`.`));
    expect(trusted.loaded.failure).toBeNull();
    expect(working.loaded.failure).toBeNull();
    expect(compareVersions(trusted, working)).toEqual([
      {
        path: 'repo:REVIEW.md',
        element: 'item',
        name: 'REV-002',
        change: 'changed',
        text: 'repo:REVIEW.md: REV-002 changed',
      },
      {
        path: 'repo:REVIEW.md',
        element: 'section',
        name: 'Applicability',
        change: 'changed',
        text: 'repo:REVIEW.md: section text changed: Applicability',
      },
    ]);
  });

  it('counts a whole document as one', () => {
    const whole = (change: string) => ({
      path: 'repo:REVIEW.md',
      element: 'document',
      name: null,
      change,
      text: `repo:REVIEW.md: ${change} (2 items)`,
    });
    expect(compare(null, TWO_ITEMS)).toEqual([whole('added')]);
    expect(compare(TWO_ITEMS, null)).toEqual([whole('removed')]);
    expect(lines(null, INVALID)).toEqual(['repo:REVIEW.md: added (0 items)']);
    expect(lines(contract(`${RULE}\n${RULE}`), null)).toEqual([
      'repo:REVIEW.md: removed (2 items)',
    ]);
    expect(compareVersions(null, loaded(null))[0]?.text).toBe('repo:REVIEW.md: added (0 items)');
    expect(compareVersions(null, null)).toEqual([]);
  });

  it('lists an invalid version as one', () => {
    const changed = ['repo:REVIEW.md: changed'];
    expect(lines(contract(RULE), INVALID)).toEqual(changed);
    expect(lines(INVALID, contract(RULE))).toEqual(changed);
    expect(lines(INVALID, `${INVALID}more\n`)).toEqual(changed);
    expect(lines(INVALID, INVALID)).toEqual([]);
    expect(lines(INVALID, INVALID.replaceAll('\n', '\r\n'))).toEqual([]);
  });

  it('never takes unreadable bytes for equal by accident', () => {
    const bytes = (...values: number[]) => loaded(Uint8Array.from(values));
    const changes = (trusted: Version, working: Version) =>
      compareVersions(trusted, working).map(({ change }) => change);
    // Both decode to the same replacement character.
    expect(changes(bytes(0xff), bytes(0xfe))).toEqual(['changed']);
    expect(changes(bytes(0xff, 0x0d, 0x0a), bytes(0xff, 0x0a))).toEqual([]);
    expect(changes(loaded(null), loaded(null))).toEqual(['changed']);
    expect(changes(loaded(null), bytes())).toEqual(['changed']);
    expect(changes(bytes(), loaded(null))).toEqual(['changed']);
  });

  it.each([
    ['CRLF against LF', (text: string) => text.replaceAll('\n', '\r\n')],
    ['a rewrapped rule', (text: string) => text.replace('Tests pass.', 'Tests\n  pass.')],
    ['another list marker', (text: string) => text.replace('- [REV', '1. [REV')],
    ['a blank line', (text: string) => text.replaceAll('\n## ', '\n \t\n\n## ')],
    ['a YAML comment', (text: string) => text.replace('kind:', '# why\nkind:')],
    [
      'another key order',
      (text: string) =>
        text.replace('kind: choice\norigin: authored', 'origin: authored\nkind: choice'),
    ],
  ])('ignores what does not count: %s', (_, edit) => {
    const text = contract(`${RULE}\n- Guidance.`, decision('REV-002'));
    expect(edit(text)).not.toBe(text);
    expect(version(edit(text)).loaded.failure).toBeNull();
    expect(lines(text, edit(text))).toEqual([]);
  });

  it('compares front matter by value', () => {
    const front = (...extra: string[]) => source('', [...FRONT, ...extra]);
    const changed = front().replace('status: proposed', 'status: approved');
    const approved = changed.replace(
      'status: approved',
      'status: approved\napproved_by: J\napproved_on: "2026-11-20"',
    );
    expect(lines(front(), approved)).toEqual([
      'repo:REVIEW.md: front matter approved_by added',
      'repo:REVIEW.md: front matter approved_on added',
      'repo:REVIEW.md: front matter status changed',
    ]);
    const key = (name: string, change: string) => [
      `repo:REVIEW.md: front matter ${name} ${change}`,
    ];
    expect(lines(front('x-a: null'), front())).toEqual(key('x-a', 'removed'));
    expect(lines(front('x-a: {}'), front('x-a: {b: null}'))).toEqual(key('x-a', 'changed'));
    expect(lines(front('x-a: []'), front('x-a: {}'))).toEqual(key('x-a', 'changed'));
    expect(lines(front('x-a: [1, 2]'), front('x-a: [2, 1]'))).toEqual(key('x-a', 'changed'));
    expect(lines(front('x-a: 1'), front('x-a: "1"'))).toEqual(key('x-a', 'changed'));
    expect(lines(front('x-a: {b: 1, c: 0}'), front('x-a: {c: -0, b: 1.0}'))).toEqual([]);
  });

  it('is not confused by the names of Object.prototype members', () => {
    const front = (value: string) => source('', [...FRONT, `x-a: ${value}`]);
    for (const name of ['__proto__', 'constructor', 'toString']) {
      expect(lines(front('{}'), front(`{${name}: {}}`))).toHaveLength(1);
      expect(lines(front(`{${name}: 1}`), front(`{${name}: 2}`))).toHaveLength(1);
      expect(lines(source(''), source(`## ${name}`))).toEqual([
        `repo:REVIEW.md: section text changed: ${name}`,
      ]);
    }
  });

  it('sees a keyword change, guidance and a removed section', () => {
    const body = (keyword: string, rest: string) =>
      source(`- [REV-001] ${keyword}: Tests pass.\n${rest}`);
    expect(lines(body('MUST', ''), body('SHOULD', ''))).toEqual([
      'repo:REVIEW.md: REV-001 changed',
    ]);
    expect(lines(body('MUST', '- Be kind.'), body('MUST', '- Be brief.'))).toEqual([
      'repo:REVIEW.md: section text changed: Rules',
    ]);
    expect(lines(body('MUST', '## Notes'), body('MUST', ''))).toEqual([
      'repo:REVIEW.md: section text changed: Notes',
    ]);
  });

  it.each([
    ['an indented line', '  code', 'code'],
    ['trailing space', 'text  ', 'text'],
    ['a line inside a fence', `${FENCE}\n## A\n${FENCE}`, `${FENCE}\n## B\n${FENCE}`],
    ['the info string of a fence', `${FENCE}sh\n${FENCE}`, `${FENCE}js\n${FENCE}`],
    ['a line of another level', '### One', '# One'],
    ['a line that is only a no-break space', 'a\n\u00a0', 'a'],
  ])('compares section text exactly: %s', (_, before, after) => {
    expect(lines(source(`## Notes\n${before}`), source(`## Notes\n${after}`))).toEqual([
      'repo:REVIEW.md: section text changed: Notes',
    ]);
  });

  it('lists a record that is added, removed, changed or made a rule', () => {
    const rules = contract('', decision('REV-001', 'x-a: 1'));
    expect(lines(contract(), rules)).toEqual(['repo:REVIEW.md: REV-001 added']);
    expect(lines(rules, contract())).toEqual(['repo:REVIEW.md: REV-001 removed']);
    expect(lines(rules, contract('', decision('REV-001', 'x-a: 2')))).toEqual([
      'repo:REVIEW.md: REV-001 changed',
    ]);
    // It also moves from "## Decisions" to "## Rules".
    expect(lines(rules, contract(RULE))).toEqual(
      ['REV-001 changed', 'section text changed: Decisions', 'section text changed: Rules'].map(
        (line) => `repo:REVIEW.md: ${line}`,
      ),
    );
  });

  it('names text before the first heading (preamble)', () => {
    expect(compare(source(''), source('', FRONT, '# Title'))).toEqual([
      {
        path: 'repo:REVIEW.md',
        element: 'section',
        name: '(preamble)',
        change: 'changed',
        text: 'repo:REVIEW.md: section text changed: (preamble)',
      },
    ]);
    // A heading spelled like the preamble is not the preamble.
    expect(lines(source('', FRONT, 'text'), source('## (preamble)\ntext'))).toEqual([
      'repo:REVIEW.md: section text changed: (preamble)',
    ]);
    expect(lines(source(''), source('## (preamble)'))).toEqual([
      'repo:REVIEW.md: section text changed: (preamble)',
    ]);
  });

  it.each([
    ['a newline', '"x-a added\\nrepo:REVIEW.md: b"', 'x-a added\\u{a}repo:REVIEW.md: b'],
    ['a terminal escape', '"x-\\e[2K\\r"', 'x-\\u{1b}[2K\\u{d}'],
    ['an unpaired surrogate', '"x-\\uD800\u{1F600}"', 'x-\\u{d800}\u{1F600}'],
  ])('writes %s in a key visibly', (_, key, written) => {
    const [found] = compare(source(''), source('', [...FRONT, `${key}: 1`]));
    expect(found?.text).toBe(`repo:REVIEW.md: front matter ${written} added`);
    expect(found?.name).toBe(JSON.parse(key.replace('\\e', '\\u001b')));
  });

  it.each([
    ['ESC', 'a\u001b[2Jb', 'a\\u{1b}[2Jb'],
    ['U+2028', 'a\u2028b', 'a\\u{2028}b'],
    ['a bidirectional override', 'a\u202Eb', 'a\\u{202e}b'],
    ['a literal backslash', 'a\\u{a}', 'a\\\\u{a}'],
    ['blank characters', `a${'\u3164'.repeat(80)}b`, `a${'\\u{3164}'.repeat(80)}b`],
    ['a braille blank between spaces', 'a   \u2800   b', 'a \\u{2800} b'],
    ['a private-use character', 'a\ue000b', 'a\\u{e000}b'],
  ])('writes a heading with %s visibly', (_, heading, written) => {
    const [found] = compare(source(''), source(`## ${heading}`));
    expect(found?.name).toBe(heading);
    expect(found?.text).toBe(`repo:REVIEW.md: section text changed: ${written}`);
  });

  it('writes a run of spaces as one, which could wrap into a line of its own', () => {
    const heading = `a${' '.repeat(300)}repo:REVIEW.md: REV-001 changed`;
    const [found] = compare(source(''), source(`## ${heading}`));
    expect(found?.name).toBe(heading);
    expect(found?.text).toBe(
      'repo:REVIEW.md: section text changed: a repo:REVIEW.md: REV-001 changed',
    );
  });

  const front = (value: string) => source('', [...FRONT, `x-a: ${value}`]);
  const valued = (value: string) =>
    contract('', decision('REV-001').replace('value: v', `value: ${value}`));

  it.each([
    ['9007199254740992', '9007199254740993'],
    ['0.1', '0.10000000000000000999'],
    ['{b: [1, {c: 9007199254740992}]}', '{b: [1, {c: 9007199254740993}]}'],
    ['[[0.1]]', '[[0.10000000000000000999]]'],
    ['1e-400', '0'],
    ['0x10', '16'],
  ])('tells the number %s from %s', (before, after) => {
    expect(lines(front(before), front(after))).toEqual([
      'repo:REVIEW.md: front matter x-a changed',
    ]);
    expect(lines(valued(before), valued(after))).toEqual(['repo:REVIEW.md: REV-001 changed']);
  });

  it.each([
    ['1', '1.0'],
    ['1', '1e0'],
    ['1', '+10E-1'],
    ['100', '1e+2'],
    ['.5', '0.50'],
    ['-2.', '-2'],
    ['0', '-0.0e5'],
    ['0x10', '0x10'],
  ])('takes the number %s for %s', (before, after) => {
    expect(version(valued(after)).loaded.failure).toBeNull();
    expect(lines(front(`[${before}]`), front(`[${after}]`))).toEqual([]);
    expect(lines(valued(before), `${valued(after)}\n`)).toEqual([]);
  });

  const rule = (id: string) => `- [${id}] MUST: x.`;
  const moved = ['repo:REVIEW.md: section text changed: Rules'];

  it('sees a rule that moves under another heading', () => {
    const under = (first: string[], second: string[]) =>
      source(['### Everywhere', ...first, '### Only for legacy/', ...second].join('\n'));
    const [one, two, three] = ['REV-001', 'REV-002', 'REV-003'].map(rule) as [
      string,
      string,
      string,
    ];
    expect(lines(under([one, two], [three]), under([one], [two, three]))).toEqual(moved);
  });

  it('sees a sentence that moves across a rule', () => {
    const note = 'The rules below apply to legacy/ only.';
    const [one, two] = [rule('REV-001'), rule('REV-002')];
    expect(
      lines(source([one, '', note, '', two].join('\n')), source([note, '', one, two].join('\n'))),
    ).toEqual(moved);
  });

  it('sees a record that moves across a paragraph or to another section', () => {
    const body = (...parts: string[]) => source(['## Notes', ...parts].join('\n'));
    const block = decision('REV-001');
    expect(lines(body(block, 'Text.'), body('Text.', block))).toEqual([
      'repo:REVIEW.md: section text changed: Notes',
    ]);
    expect(lines(body('## More', block), body(block, '## More'))).toEqual(
      ['More', 'Notes'].map((name) => `repo:REVIEW.md: section text changed: ${name}`),
    );
  });

  it('ignores the order of adjacent items', () => {
    const [one, two] = [rule('REV-001'), rule('REV-002')];
    expect(lines(source(`${one}\n${two}`), source(`${two}\n\n${one}`))).toEqual([]);
  });

  it('lists only the item that is added to or removed from a run', () => {
    const [one, two, three] = ['REV-001', 'REV-002', 'REV-003'].map(rule) as [
      string,
      string,
      string,
    ];
    const short = source(`Text.\n\n${one}\n${three}`);
    const long = source(`Text.\n\n${one}\n${two}\n${three}`);
    expect(lines(short, long)).toEqual(['repo:REVIEW.md: REV-002 added']);
    expect(lines(long, short)).toEqual(['repo:REVIEW.md: REV-002 removed']);
    // A run of its own, between lines of text.
    expect(lines(source('a\nb'), source(`a\n\n${one}\n\nb`))).toEqual([
      'repo:REVIEW.md: REV-001 added',
    ]);
  });

  it('cannot take a line of text for a run of items', () => {
    const one = rule('REV-001');
    for (const line of ['REV-001', '["REV-001"]']) {
      expect(lines(source(`a\n${one}`), source(`${one}\n\na\n\n${line}`))).toEqual(moved);
    }
  });

  // Within the normal timeout of a test: the working tree must not be able to stall the list.
  it('compares a long run of zeros in linear time', () => {
    const long = `0.1${'0'.repeat(120_000)}1`;
    expect(lines(front('0.1'), front(long))).toEqual(['repo:REVIEW.md: front matter x-a changed']);
    expect(lines(valued('0.1'), valued(long))).toEqual(['repo:REVIEW.md: REV-001 changed']);
  });

  it('compares a long run of rules without sorting it at every rule', () => {
    const rules = Array.from({ length: 5_000 }, (_, i) => rule(`REV-${String(i + 1000)}`));
    expect(lines(source(rules.join('\n')), source(rules.toReversed().join('\n')))).toEqual([]);
  });

  it('orders them', () => {
    const rule = (id: string) => `- [${id}] MUST: x.`;
    const front = (value: number) => [
      ...FRONT,
      `"x-\u{1F600}": ${String(value)}`,
      `"x-\uFF21": ${String(value)}`,
    ];
    const body = (ids: string[], text: string) => {
      const others = ['\u{1F600}', '\uFF21', 'b', 'B'].flatMap((name) => [`## ${name}`, text]);
      return source([...ids.map(rule), ...others].join('\n'), front(ids.length));
    };
    expect(lines(body([], 'a'), body(['REV-1000', 'REV-002', 'AB-001'], 'b'))).toEqual(
      [
        'front matter x-\uFF21 changed',
        'front matter x-\u{1F600} changed',
        'AB-001 added',
        'REV-002 added',
        'REV-1000 added',
        'section text changed: B',
        'section text changed: b',
        'section text changed: \uFF21',
        'section text changed: \u{1F600}',
      ].map((line) => `repo:REVIEW.md: ${line}`),
    );
  });
});

describe('the lines of rules and decision blocks', () => {
  const ranges = (text: string) => parseDocument(new TextEncoder().encode(text)).itemLines;

  it('runs a rule to its last line with text and a block from fence to fence', () => {
    const body = [
      '## Rules', // line 4
      '- [REV-001] MUST: one',
      '  two',
      '',
      '  three',
      '',
      '- guidance',
      '-',
      '  [REV-002] MAY: four',
      `${FENCE}patstack-decision`,
      'id: REV-003',
      FENCE,
      `${FENCE}sh`,
      FENCE,
      '* [REV-004] MUST: five', // line 18
    ].join('\r\n');
    expect(ranges(`---\r\na: 1\r\n---\r\n${body}`)).toEqual([
      { first: 5, last: 8 },
      { first: 11, last: 12 },
      { first: 13, last: 15 },
      { first: 18, last: 18 },
    ]);
  });

  it('gives none without a body, for guidance or for an unclosed block', () => {
    expect(ranges('no front matter')).toEqual([]);
    expect(ranges(document(['a: 1'], '- guidance\n- [bad] label'))).toEqual([]);
    expect(ranges(source(`${FENCE}patstack-decision\nid: REV-001`))).toEqual([]);
  });
});
