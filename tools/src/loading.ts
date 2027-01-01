// Loads one document of a run and finds the first step of the validation order that it fails
// (core/KNOWLEDGE-RESOLUTION.md section 7.1).

import { closeSync, openSync, readSync } from 'node:fs';
import { isMapping, type Mapping } from './checks/data.ts';
import { checkDocument, readDocument } from './checks/document.ts';
import { checkManifest } from './checks/manifest.ts';
import { ToolError } from './errors.ts';
import type { ParsedDocument } from './grammar.ts';
import type { Location } from './location.ts';
import { hasForm, readTag, validateSchema } from './schemas.ts';
import type { CheckResult, Violation } from './types.ts';
import { readYaml, readYamlFile } from './yaml.ts';

export type InvalidCode =
  | 'syntax-invalid'
  | 'yaml-invalid'
  | 'schema-invalid'
  | 'version-incompatible'
  | 'duplicate-id'
  | 'duplicate-topic'
  | 'unresolved-reference';

export interface Failure {
  step: string;
  code: InvalidCode;
  message: string;
  line: number | null;
}

export interface Loaded {
  place: Location;
  expected: 'contract' | 'baseline' | 'skill-manifest';
  failure: Failure | null; // null: valid
  data: Mapping; // empty when it cannot be read
  tagged: boolean; // it carries a valid tag of the expected kind
  parsed: ParsedDocument | null; // null for a manifest or an unreadable file
}

// The code of each step. "0" is the reading of the file, which comes before step 1. The names
// sort in the order of the steps.
const CODES = {
  '0': 'schema-invalid',
  '1': 'syntax-invalid',
  '2': 'yaml-invalid',
  '3': 'schema-invalid',
  '4': 'version-incompatible',
  '5': 'schema-invalid',
  '6': 'syntax-invalid',
  '7': 'schema-invalid', // "yaml-invalid" when a block is not YAML
  '8a': 'duplicate-id',
  '8b': 'duplicate-topic',
  '8c': 'unresolved-reference',
  '8d': 'schema-invalid',
} satisfies Record<string, InvalidCode>;

type Step = keyof typeof CODES;

/** The step that each assertion of each check belongs to. Steps 2 and 3 are no check's. */
export const STEPS: Record<string, Record<string, Step>> = {
  'CHK-002': { schema: '5', 'duplicate-entry': '5' },
  'CHK-004': { 'core-version': '4' },
  'CHK-013': { 'core-version': '4' },
  'CHK-019': {
    encoding: '1',
    'byte-order-mark': '1',
    'front-matter': '1',
    'lone-marker': '6',
    'nested-fence': '6',
    'decision-fence': '6',
    'unclosed-fence': '6',
  },
  'CHK-020': { schema: '5', 'calendar-date': '5', 'duplicate-entry': '5' },
  'CHK-021': { 'reserved-type': '5', filename: '5', placement: '5' },
  'CHK-022': { heading: '8d', placeholder: '8d' },
  'CHK-023': { 'rule-label': '6' },
  'CHK-024': { 'duplicate-id': '8a', 'reserved-prefix': '8d' },
  'CHK-025': { 'record-schema': '7', 'embedded-tag': '7', 'calendar-date': '7' },
  'CHK-026': { 'duplicate-topic': '8b', 'topic-prefix': '8d' },
  'CHK-027': {
    'duplicate-option': '8d',
    'recommended-option': '8d',
    'selected-option': '8d',
    'option-value': '8d',
  },
  'CHK-028': { unresolved: '8c', 'not-reciprocal': '8c', 'not-in-effect': '8c' },
  'CHK-032': { profile: '5' },
  'CHK-034': { 'missing-force': '8d' },
};

// The manifest checks that are not part of run-time validation (sections 7.1 and 7.6).
const STATIC_ONLY = new Set(['CHK-005', 'CHK-006', 'CHK-009', 'CHK-011', 'CHK-014', 'CHK-016']);

/** The step of an assertion, or `null` for one that run-time validation leaves out. */
export function stepOf(check: string, assertion: string): Step | null {
  if (STATIC_ONLY.has(check)) return null;
  const step = STEPS[check]?.[assertion];
  // A new check must not be ignored without anyone deciding so.
  if (!step) throw new Error(`no validation step for ${check} "${assertion}"`);
  return step;
}

interface Found {
  step: Step;
  violation: Pick<Violation, 'message' | 'line'>;
}

const fromChecks = (checks: CheckResult[]): Found[] =>
  checks.flatMap(({ check, violations }) =>
    violations.flatMap((violation) => {
      const step = stepOf(check, violation.assertion);
      return step ? [{ step, violation }] : [];
    }),
  );

const fromYaml = (violations: Violation[]): Found[] =>
  violations.map((violation) => ({ step: '2', violation }));

function hasTag(data: unknown, kind: Loaded['expected']): data is Mapping {
  return (
    isMapping(data) && readTag(data)?.kind === kind && hasForm(`schema-tag-${kind}`, data.patstack)
  );
}

/** The first of what was found in the earliest step. */
function firstFailure(found: Found[], parsed: ParsedDocument | null): Failure | null {
  const [first] = [...found].sort((a, b) => (a.step < b.step ? -1 : a.step > b.step ? 1 : 0));
  if (!first) return null;
  const { step } = first;
  let { violation } = first;
  let code: InvalidCode = CODES[step];
  // Any block that is not YAML comes before any that fails its schema.
  const [yaml] =
    step === '7'
      ? (parsed?.records.flatMap(({ text, line }) => readYaml(text, line).violations) ?? [])
      : [];
  if (yaml) [violation, code] = [yaml, 'yaml-invalid'];
  return { step, code, message: violation.message, line: violation.line };
}

/** What was read, before it is judged. */
function read(
  bytes: Uint8Array,
  place: Location,
  expected: Loaded['expected'],
  evaluationDate: string,
): { data: unknown; parsed: ParsedDocument | null; found: Found[] } {
  if (expected === 'skill-manifest') {
    const { data, violations } = readYamlFile(bytes);
    const schema = validateSchema(expected, data);
    const found = [...fromYaml(violations), ...fromChecks(checkManifest(data, violations, schema))];
    return { data, parsed: null, found };
  }
  const document = readDocument(expected, bytes);
  // Baselines are for CHK-030, which is not part of run-time validation.
  const checks = checkDocument({ ...document, evaluationDate, location: place, baselines: null });
  const found = [...fromYaml(document.yaml), ...fromChecks(checks)];
  return { data: document.data, parsed: document.parsed, found };
}

// The YAML library takes quadratic time over some texts, which at this size is seconds.
const MAX_BYTES = 128 * 1024;
/** As much of a larger document as `loadDocument` needs to refuse it. */
export const ENOUGH_BYTES = MAX_BYTES + 1;

/** The contents of a file, of a larger one the first `ENOUGH_BYTES`. */
export function readLimited(path: string): Uint8Array {
  const buffer = Buffer.alloc(ENOUGH_BYTES);
  const file = openSync(path, 'r');
  try {
    let length = 0;
    for (let count = -1; count !== 0; length += count) {
      count = readSync(file, buffer, length, buffer.length - length, null);
    }
    return buffer.subarray(0, length);
  } finally {
    closeSync(file);
  }
}

export function loadDocument(
  bytes: Uint8Array | null, // null: it exists and cannot be read
  place: Location,
  expected: Loaded['expected'],
  evaluationDate: string,
): Loaded {
  if (bytes === null) {
    const violation = { message: 'the file cannot be read', line: null };
    const failure = firstFailure([{ step: '0', violation }], null);
    return { place, expected, failure, data: {}, tagged: false, parsed: null };
  }
  if (bytes.length > MAX_BYTES) {
    const message = `${place.token} has more than ${String(MAX_BYTES)} bytes, the most that is read`;
    throw new ToolError('document-too-large', message);
  }
  const { data, parsed, found } = read(bytes, place, expected, evaluationDate);
  const tagged = hasTag(data, expected);
  if (!tagged) {
    const message = `the "patstack" tag is missing, malformed or not that of a ${expected}`;
    found.push({ step: '3', violation: { message, line: null } });
  }
  return {
    place,
    expected,
    failure: firstFailure(found, parsed),
    data: isMapping(data) ? data : {},
    tagged,
    parsed,
  };
}
