// The first failing step of one document (core/KNOWLEDGE-RESOLUTION.md section 7.1).

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDocument, stepOf, STEPS, type InvalidCode, type Loaded } from '../src/loading.ts';
import { location } from '../src/location.ts';
import { expectations, fixturesDir } from './expectations.ts';
import { baseline, contract, document, record, toolError } from './tree.ts';

const DATE = '2026-12-31';
const KINDS = ['contract', 'baseline', 'skill-manifest'] as const;

/** Where the type of a file calls for it to sit. */
function placeFor(expected: Loaded['expected'], path: string, content: string) {
  const field = (name: string, otherwise: string) =>
    new RegExp(`^${name}: ([a-z][a-z-]*)`, 'm').exec(content)?.[1] ?? otherwise;
  if (expected === 'skill-manifest') {
    return location('skill', field('id', 'code-review'), 'patstack.yaml');
  }
  const name = `${field('contract', 'review').toUpperCase()}.md`;
  if (expected === 'contract') return location('repository', null, name);
  const profile = field('profile', 'acme-eng');
  return path.includes('reference-standard')
    ? location('skill', profile, `references/${name}`)
    : location('organization', profile, name);
}

const fixtures = KINDS.flatMap((expected) =>
  ['valid', 'invalid'].flatMap((top) =>
    readdirSync(join(fixturesDir, top, expected)).map((name) => ({
      expected,
      top,
      number: name.slice(0, 3),
      path: `${top}/${expected}/${name}`,
    })),
  ),
);

function loadFixture({ expected, path }: (typeof fixtures)[number]): Loaded {
  const bytes = readFileSync(join(fixturesDir, path));
  const date = expectations.find((e) => e.path === path)?.evaluation_date ?? DATE;
  return loadDocument(bytes, placeFor(expected, path, bytes.toString()), expected, date);
}

const ALL = null; // every fixture of the kind that no other row takes
type Row = [InvalidCode | 'valid', Loaded['expected'], string | null];
const ROWS: Row[] = [
  ['syntax-invalid', 'contract', '001 009 012 013 014 015 016 024 025 026 027 029 030 031 032'],
  ['yaml-invalid', 'contract', '006'],
  ['schema-invalid', 'contract', '002 003 004 005 007 011 020 021 022 033 034 035 037'],
  ['schema-invalid', 'baseline', ALL],
  ['schema-invalid', 'skill-manifest', ALL],
  ['duplicate-id', 'contract', '008 028'],
  ['unresolved-reference', 'contract', '023 036'],
  ['valid', 'contract', '010'],
  ['valid', 'skill-manifest', '009 013'],
];

function codeFor(expected: Loaded['expected'], number: string): string | undefined {
  const rows = ROWS.filter(([, kind]) => kind === expected);
  const named = rows.find(([, , numbers]) => numbers?.split(' ').includes(number));
  return (named ?? rows.find(([, , numbers]) => numbers === ALL))?.[0];
}

it('gives each invalid fixture its code', () => {
  const invalid = fixtures.filter((f) => f.top === 'invalid');
  const found = invalid.map((f) => [f.path, loadFixture(f).failure?.code ?? 'valid']);
  const wanted = invalid.map((f) => [f.path, codeFor(f.expected, f.number) ?? 'in no row']);
  expect(found).toEqual(wanted);
});

it.each(fixtures.filter((f) => f.top === 'valid'))('accepts $path', (fixture) => {
  expect(loadFixture(fixture).failure).toBeNull();
});

const REPO = location('repository', null, 'REVIEW.md');
const load = (content: string | Uint8Array | null, expected: Loaded['expected'] = 'contract') =>
  loadDocument(
    typeof content === 'string' ? Buffer.from(content) : content,
    expected === 'skill-manifest' ? location('skill', 'code-review', 'patstack.yaml') : REPO,
    expected,
    DATE,
  );

const EFFECTIVE = ['status: approved'];

it('reports what it read of a valid document', () => {
  const found = load(contract());
  expect(found).toMatchObject({
    place: REPO,
    expected: 'contract',
    failure: null,
    data: { contract: 'review' },
    tagged: true,
  });
  expect(found.parsed?.frontMatter).not.toBeNull();
});

it('reports the version before the schema', () => {
  const found = load(
    document(['patstack: contract/0.2', 'contract: review', 'status: proposed', 'colour: red']),
  );
  expect(found.failure).toMatchObject({ step: '4', code: 'version-incompatible', line: null });
  expect(found.tagged).toBe(true);
});

it('reports the first step only', () => {
  const rules = '- [REV-001] MUST: a.\n- [REV-001] MUST: b.\n- [REV-002] MUTS: c.';
  expect(load(contract(rules)).failure).toMatchObject({
    step: '6',
    code: 'syntax-invalid',
    message: expect.stringContaining('REV-002') as string,
    line: 10,
  });
});

it('separates the YAML and schema of a record', () => {
  const schemaError = record('REV-001', ['status: nonsense']);
  const broken = record('REV-002', ['status: approved', 'status: approved']);
  expect(load(contract('', schemaError)).failure).toMatchObject({
    step: '7',
    code: 'schema-invalid',
  });
  const found = load(contract('', schemaError + broken)).failure;
  expect(found).toMatchObject({ step: '7', code: 'yaml-invalid' });
  expect(found?.line).toBeGreaterThan(schemaError.split('\n').length);
});

it('finds two effective records on a topic', () => {
  const records = record('REV-001', EFFECTIVE) + record('REV-002', EFFECTIVE);
  expect(load(contract('', records)).failure).toMatchObject({
    step: '8b',
    code: 'duplicate-topic',
  });
});

it('refuses another kind', () => {
  const found = load(baseline('acme-eng'));
  expect(found.failure).toMatchObject({ step: '3', code: 'schema-invalid', line: null });
  expect(found.tagged).toBe(false);
});

it('refuses a tag that does not match its pattern', () => {
  const found = load(document(['patstack: contract/00.1', 'contract: review', 'status: proposed']));
  expect(found.failure).toMatchObject({ step: '3', code: 'schema-invalid' });
  expect(found.tagged).toBe(false);
});

it('reports an unreadable file', () => {
  expect(load(null)).toMatchObject({
    failure: { code: 'schema-invalid', line: null },
    data: {},
    tagged: false,
    parsed: null,
  });
});

it('takes a manifest that is not text as failing the YAML step', () => {
  expect(load(Uint8Array.of(0xff, 0xfe), 'skill-manifest')).toMatchObject({
    failure: { step: '2', code: 'yaml-invalid', message: 'the file is not valid UTF-8' },
    data: {},
    tagged: false,
    parsed: null,
  });
});

it('gives the line of a YAML violation in the front matter', () => {
  const found = load(document(['patstack: contract/0.1', 'contract: &a review']));
  expect(found.failure).toMatchObject({ step: '2', code: 'yaml-invalid', line: 3 });
});

describe('the size of a document', () => {
  const LIMIT = 128 * 1024;
  const sized = (size: number) => {
    const text = contract('', '\u00e9');
    return Buffer.from(text + '\n'.repeat(size - Buffer.byteLength(text)));
  };

  it('is limited, in bytes', () => {
    expect(load(sized(LIMIT)).failure).toBeNull();
    const { code, message } = toolError(() => load(sized(LIMIT + 1)));
    expect(code).toBe('document-too-large');
    expect(message).toContain('repo:REVIEW.md');
  });

  // Each takes under a second alone, but one has taken 13 seconds on a busy machine.
  const STALLED = 30_000;
  it.each([
    ['spaces in a scalar', `x-a: a${' '.repeat(120_000)}b`, null],
    ['spaces in a quoted scalar', `x-a: "a${' '.repeat(120_000)}\n  b"`, null],
    [
      'many keys',
      `x-a:\n${Array.from({ length: 10_000 }, (_, i) => `  k${String(i + 10_000)}: 1`).join('\n')}`,
      null,
    ],
    ['nested keys', `x-a:\n  ${'? '.repeat(60_000)}`, 'yaml-invalid'],
  ])(
    'keeps the YAML reader from stalling: %s',
    (_, line, code) => {
      const front = ['patstack: contract/0.1', 'contract: review', 'status: proposed', line];
      expect(load(document(front)).failure?.code ?? null).toBe(code);
    },
    STALLED,
  );
});

it('asks a reference standard its filename and profile, not its placement', () => {
  const at = (path: string, profile: string) =>
    loadDocument(
      Buffer.from(baseline(profile)),
      location('skill', 'code-review', path),
      'baseline',
      DATE,
    ).failure;
  expect(at('references/deep/REVIEW.md', 'code-review')).toBeNull();
  expect(at('references/OTHER.md', 'code-review')?.message).toContain('REVIEW.md');
  expect(at('references/REVIEW.md', 'acme-eng')?.message).toContain('/profile');
});

describe('the step table', () => {
  // Names that no run-time validation of a document can report, and why.
  const LEFT_OUT = {
    'copied-rule': 'CHK-030 is drift (section 7.1, last paragraph)',
    'copied-item': 'CHK-030 is drift (section 7.1, last paragraph)',
    'schema-tag': 'a record in a file of its own is at no discovery location',
  };
  const sources = ['checks/document.ts', 'checks/data.ts', 'checks/record.ts', 'grammar.ts'];
  const NAMED = /\b(?:violation|duplicates|reject|report)\(\s*'([a-z-]+)'/g;
  const RELABELLED = /\brelabel\([^;]*?,\s*'([a-z-]+)'\)/g;

  it('knows the step of every assertion', () => {
    const names = sources.flatMap((file) => {
      const source = readFileSync(resolve(import.meta.dirname, '../src', file), 'utf8');
      return [NAMED, RELABELLED].flatMap((pattern) =>
        [...source.matchAll(pattern)].map((match) => match[1]),
      );
    });
    const known = Object.values(STEPS).flatMap((steps) => Object.keys(steps));
    // Both ways, so that a name the patterns miss shows too.
    expect(new Set(names)).toEqual(new Set([...known, ...Object.keys(LEFT_OUT)]));
  });

  it('refuses an assertion it does not know', () => {
    expect(() => stepOf('CHK-024', 'new-rule')).toThrow('CHK-024 "new-rule"');
    expect(() => stepOf('CHK-099', 'schema')).toThrow('CHK-099 "schema"');
  });
});
