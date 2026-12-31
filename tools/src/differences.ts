// What differs between a contract at the trusted revision and in the working tree
// (core/KNOWLEDGE-RESOLUTION.md section 6.3). The working tree may be the change under review, so
// what is missed here is content that is trusted without anyone seeing it.

import { isMap, isScalar, isSeq, parseDocument, type Scalar } from 'yaml';
import type { Loaded } from './loading.ts';
import { YAML_OPTIONS } from './yaml.ts';

export interface Difference {
  path: string;
  element: 'document' | 'front-matter' | 'item' | 'section';
  name: string | null; // null for a document
  change: 'added' | 'removed' | 'changed';
  text: string; // the rendered line of KNOWLEDGE-RESOLUTION section 6.3
}

export interface Version {
  loaded: Loaded;
  bytes: Uint8Array | null; // null: it exists and cannot be read
}

type Element = Exclude<Difference['element'], 'document'>;

const PREAMBLE = '(preamble)';

function difference(
  { loaded }: Version,
  element: Difference['element'],
  name: string | null,
  change: Difference['change'],
  detail: string = change,
): Difference {
  const path = loaded.place.token;
  return { path, element, name, change, text: visible(`${path}: ${detail}`) };
}

function wholeDocument(version: Version, change: 'added' | 'removed'): Difference {
  const { parsed } = version.loaded;
  const count = (parsed?.rules.length ?? 0) + (parsed?.records.length ?? 0);
  return difference(version, 'document', null, change, `${change} (${String(count)} items)`);
}

// Latin-1 gives every byte its own character, so that bytes that are not UTF-8 stay distinct.
const normalized = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('latin1').replace(/\r\n?/g, '\n');

/** Whether the two are known to hold the same text. Two unreadable files are not. */
const sameText = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a !== null && b !== null && normalized(a) === normalized(b);

/** The exact value of a number in plain decimal; any other form stands for itself. */
function exact(source: string): string {
  const parts = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(source);
  if (!parts) return `as written ${source}`; // hexadecimal or octal
  const [, sign, whole = '', fraction = '', exponent = '0'] = parts;
  const digits = (whole + fraction).replace(/^0+/, '');
  // Not `/0+$/`, which takes quadratic time over a long run of zeros inside the number.
  let end = digits.length;
  while (digits[end - 1] === '0') end -= 1;
  const significant = digits.slice(0, end);
  if (significant === '') return '0';
  const power = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length);
  return `${sign === '-' ? '-' : ''}${significant}e${String(power)}`;
}

/**
 * A YAML value of a valid document as one string, the same for two values that are deeply equal
 * as JSON. Numbers are written from their source text, which a double would round.
 */
function canonical(node: unknown): string {
  if (isMap(node)) {
    const pairs = node.items.map(({ key, value }) => `${canonical(key)}:${canonical(value)}`);
    return `{${pairs.sort().join(',')}}`;
  }
  if (isSeq(node)) return `[${node.items.map(canonical).join(',')}]`;
  const value = isScalar(node) ? node.value : null;
  if (typeof value === 'number') return exact((node as Scalar).source ?? String(value));
  return JSON.stringify(value);
}

/** The entries of a YAML mapping, by key. */
function entries(text: string): Map<string, string> {
  const { contents } = parseDocument(text, YAML_OPTIONS);
  const pairs = isMap(contents) ? contents.items : [];
  return new Map(
    pairs.map(({ key, value }) => [String(isScalar(key) ? key.value : key), canonical(value)]),
  );
}

// What `text` must not hold as it is: it would break, hide or reorder the line on a screen. The
// backslash is escaped too, so that no name can spell an escape.
const UNPRINTABLE = /[\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

const visible = (line: string): string =>
  line.replace(UNPRINTABLE, (char) =>
    char === '\\' ? '\\\\' : `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
  );

// The byte order of UTF-8 is the order of the code points.
const byCodePoint = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a), Buffer.from(b));

/** What differs between two maps, by name in code-point order. */
function compareMaps(
  trusted: Map<string, string>,
  working: Map<string, string>,
): [string, Difference['change']][] {
  const names = [...new Set([...trusted.keys(), ...working.keys()])].sort(byCodePoint);
  return names.flatMap((name): [string, Difference['change']][] => {
    if (!trusted.has(name)) return [[name, 'added']];
    if (!working.has(name)) return [[name, 'removed']];
    return trusted.get(name) === working.get(name) ? [] : [[name, 'changed']];
  });
}

interface Item {
  id: string;
  line: number; // its first line, that of the fence for a record
  value: string;
}

/** The rules and decision records of a valid document. */
function items({ parsed }: Loaded): Item[] {
  const rules = (parsed?.rules ?? []).map(({ id, keyword, text, line }) => ({
    id,
    line,
    value: JSON.stringify([keyword, text]),
  }));
  const records = (parsed?.records ?? []).map(({ text, line }) => {
    const { contents } = parseDocument(text, YAML_OPTIONS);
    const id = isMap(contents) ? String(contents.get('id')) : '';
    return { id, line: line - 1, value: canonical(contents) };
  });
  return [...rules, ...records];
}

const byId = (found: Item[]): Map<string, string> =>
  new Map(found.map(({ id, value }) => [id, value]));

/** A line of text, or the ids of the items that stand together between two of them. */
type Part = string | string[];

/**
 * The lines that are neither blank nor part of an item, by `##` heading; `null` is the preamble,
 * which no heading can be mistaken for. Among them stand the items of `shared`, each run of them
 * as a sorted list, so that one that moves across a line shows and a reordered run does not.
 */
function sections(
  { parsed }: Loaded,
  found: Item[],
  shared: Set<string>,
): Map<string | null, Part[]> {
  let section: Part[] = [];
  const all = new Map<string | null, Part[]>([[null, section]]);
  if (!parsed?.body) return all;
  const { text, line: first } = parsed.body;
  const headings = new Map(
    parsed.headings.filter(({ level }) => level === 2).map(({ line, text }) => [line, text]),
  );
  const inItems = new Set(
    parsed.itemLines.flatMap(({ first, last }) =>
      Array.from({ length: last - first + 1 }, (_, index) => first + index),
    ),
  );
  const starts = new Map(found.map(({ id, line }) => [line, id]));
  let run: string[] | null = null;
  for (const [index, line] of text.split('\n').entries()) {
    const number = first + index;
    const heading = headings.get(number);
    const id = starts.get(number);
    if (heading !== undefined) {
      section = all.get(heading) ?? [];
      all.set(heading, section);
      run = null;
    } else if (id !== undefined && shared.has(id)) {
      if (!run) section.push((run = []));
      run.push(id);
    } else if (!inItems.has(number) && !/^[ \t]*$/.test(line)) {
      section.push(line);
      run = null;
    }
  }
  // Once each run is complete: sorting at every item would take quadratic time.
  for (const parts of all.values()) {
    for (const part of parts) if (Array.isArray(part)) part.sort(byCodePoint);
  }
  return all;
}

/** The headings under which the section text differs, in code-point order. */
function changedSections(before: Map<string | null, Part[]>, after: typeof before): string[] {
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter((heading) => JSON.stringify(before.get(heading)) !== JSON.stringify(after.get(heading)))
    .map((heading) => heading ?? PREAMBLE);
  return [...new Set(changed)].sort(byCodePoint);
}

const frontMatter = ({ parsed }: Loaded): Map<string, string> =>
  entries(parsed?.frontMatter?.text ?? '');

/** What differs between the two versions of one path; `null` where there is none. */
export function compareVersions(trusted: Version | null, working: Version | null): Difference[] {
  if (!trusted) return working ? [wholeDocument(working, 'added')] : [];
  if (!working) return [wholeDocument(trusted, 'removed')];
  // The items of an invalid document cannot be extracted reliably.
  if (trusted.loaded.failure || working.loaded.failure) {
    return sameText(trusted.bytes, working.bytes)
      ? []
      : [difference(working, 'document', null, 'changed')];
  }
  const found = (element: Element, name: string, change: Difference['change'], detail: string) =>
    difference(working, element, name, change, detail);
  const [before, after] = [items(trusted.loaded), items(working.loaded)];
  const [beforeById, afterById] = [byId(before), byId(after)];
  const shared = new Set([...beforeById.keys()].filter((id) => afterById.has(id)));
  return [
    ...compareMaps(frontMatter(trusted.loaded), frontMatter(working.loaded)).map(([key, change]) =>
      found('front-matter', key, change, `front matter ${key} ${change}`),
    ),
    ...compareMaps(beforeById, afterById).map(([id, change]) =>
      found('item', id, change, `${id} ${change}`),
    ),
    ...changedSections(
      sections(trusted.loaded, before, shared),
      sections(working.loaded, after, shared),
    ).map((heading) => found('section', heading, 'changed', `section text changed: ${heading}`)),
  ];
}
