// What differs between a contract at the trusted revision and in the working tree
// (core/KNOWLEDGE-RESOLUTION.md section 6.3). The working tree may be the change under review, so
// what is missed here is content that is trusted without anyone seeing it.

import { isMapping, type Mapping } from './checks/data.ts';
import type { Loaded } from './loading.ts';
import { readYaml } from './yaml.ts';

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
  return { path, element, name, change, text: `${path}: ${detail}` };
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

/** JSON deep equality. `isDeepStrictEqual` would tell -0 from 0. */
function equal(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return a === b; // no NaN: it is not a JSON value, and makes a document invalid
  }
  const keys = Object.keys(a);
  return (
    Array.isArray(a) === Array.isArray(b) &&
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal((a as Mapping)[key], (b as Mapping)[key]))
  );
}

// The byte order of UTF-8 is the order of the code points.
const byCodePoint = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a), Buffer.from(b));

/** What differs between two maps, by name in code-point order. */
function compareMaps(
  trusted: Map<string, unknown>,
  working: Map<string, unknown>,
): [string, Difference['change']][] {
  const names = [...new Set([...trusted.keys(), ...working.keys()])].sort(byCodePoint);
  return names.flatMap((name): [string, Difference['change']][] => {
    if (!trusted.has(name)) return [[name, 'added']];
    if (!working.has(name)) return [[name, 'removed']];
    return equal(trusted.get(name), working.get(name)) ? [] : [[name, 'changed']];
  });
}

/** The rules and decision records of a valid document, by item id. */
function items({ parsed }: Loaded): Map<string, unknown> {
  const rules = (parsed?.rules ?? []).map(({ id, keyword, text }): [string, unknown] => [
    id,
    { keyword, text },
  ]);
  const records = (parsed?.records ?? []).map(({ text, line }): [string, unknown] => {
    const { data } = readYaml(text, line);
    return [isMapping(data) ? String(data['id']) : '', { record: data }];
  });
  return new Map([...rules, ...records]);
}

/**
 * The lines that are neither blank nor part of an item, by `##` heading; `null` is the preamble,
 * which no heading can be mistaken for.
 */
function sections({ parsed }: Loaded): Map<string | null, string[]> {
  let section: string[] = [];
  const found = new Map<string | null, string[]>([[null, section]]);
  if (!parsed?.body) return found;
  const { text, line: first } = parsed.body;
  const headings = new Map(
    parsed.headings.filter(({ level }) => level === 2).map(({ line, text }) => [line, text]),
  );
  const inItems = new Set(
    parsed.itemLines.flatMap(({ first, last }) =>
      Array.from({ length: last - first + 1 }, (_, index) => first + index),
    ),
  );
  for (const [index, line] of text.split('\n').entries()) {
    const heading = headings.get(first + index);
    if (heading !== undefined) {
      section = found.get(heading) ?? [];
      found.set(heading, section);
    } else if (!inItems.has(first + index) && !/^[ \t]*$/.test(line)) {
      section.push(line);
    }
  }
  return found;
}

/** The headings under which the section text differs, in code-point order. */
function changedSections(trusted: Loaded, working: Loaded): string[] {
  const [before, after] = [sections(trusted), sections(working)];
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter((heading) => !equal(before.get(heading), after.get(heading)))
    .map((heading) => heading ?? PREAMBLE);
  return [...new Set(changed)].sort(byCodePoint);
}

const frontMatter = ({ data }: Loaded): Map<string, unknown> => new Map(Object.entries(data));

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
  return [
    ...compareMaps(frontMatter(trusted.loaded), frontMatter(working.loaded)).map(([key, change]) =>
      found('front-matter', key, change, `front matter ${key} ${change}`),
    ),
    ...compareMaps(items(trusted.loaded), items(working.loaded)).map(([id, change]) =>
      found('item', id, change, `${id} ${change}`),
    ),
    ...changedSections(trusted.loaded, working.loaded).map((heading) =>
      found('section', heading, 'changed', `section text changed: ${heading}`),
    ),
  ];
}
