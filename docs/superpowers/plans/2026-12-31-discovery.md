# Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `patstack discover`, a read-only command that finds and validates every document governing a run and says whether the run can go on.

**Architecture:** Small units in `tools/src/` that each return facts (`git.ts`, `context.ts`, `profiles.ts`, `loading.ts`, `differences.ts`), and `discover.ts`, which applies the order and the stops and builds one result. The validator's parsers and checks are reused, never copied.

**Tech Stack:** Node 26 running TypeScript directly, Ajv, `yaml`, Vitest, the installed `git`. No new dependency.

**Spec:** [design](../specs/2026-12-31-discovery-design.md). The authority behind it is [KNOWLEDGE-RESOLUTION](../../../core/KNOWLEDGE-RESOLUTION.md) sections 1 to 8; read both before Task 3.

## Global Constraints

- Two pull requests. **PR 1:** Tasks 1 and 2, text only. **PR 2:** Tasks 3 to 9, stacked on PR 1. Both build on PRs #17 and #18.
- Create pull requests only with `gh pr create --repo hopchouinard/Patstack --base <branch>`.
- In `tools/`, install with `pnpm install --ignore-workspace --frozen-lockfile`, never with `CI=true`. "Verify" below means that `node_modules/.bin/tsc --noEmit`, `eslint .`, `prettier --check .` and `vitest run` all pass; they can run in parallel.
- Relative imports end in `.ts`; only erasable TypeScript syntax.
- The tool never reads the clock or the network, and writes nothing. JSON on standard output; exit `0`, `1` or `2`.
- Git runs only `rev-parse`, `show <rev>:<path>` and `config user.name` (PS-EXE-012).
- Enumerations and patterns come from `schemas/`, never from a copy in code.
- Existing tests pass unchanged, except the count of ADRs. Do not change fixtures or `EXPECTATIONS.json`.
- Specs and core text: Canadian English, no em dashes, en dashes or emoji. Nothing under `reference/` changes.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. The command runs from a subdirectory or a linked worktree (`.git` is a file): it uses the top of that working tree. Task 3.
2. A working tree checked out with CRLF against a revision with LF: no difference and no question. Task 7.
3. A partial clone whose objects are missing: exit 2, never "there is no contract". Task 3.
4. A repository with no commit and no remote: a contract in it is provisional and `use-working-tree` is recommended. Task 9.
5. `PATSTACK_HOME` unset and `~/.config/patstack` absent, the state of every new machine: exit 0, no profiles, no finding. Task 8.

## Shared types

Added to `tools/src/types.ts` in Task 4.

```ts
export interface Finding {
  kind: 'invalid-source' | 'authority' | 'drift';
  code: string;
  severity: 'warning' | 'blocking';
  summary: string;
  evidence: string[];
}
export interface Source {
  path: string; // path token
  trust: 'trusted' | 'provisional';
  valid: boolean;
  loaded_in: 'discover';
  kind?: 'contract' | 'baseline' | 'skill-manifest';
  contract?: string;
  status?: string;
  version?: string;
}
```

---

## PR 1: the decisions

Branch `docs/approve-adr-0013-0015-0019-0026`, from `docs/discovery-design`.

### Task 1: Approve ADR-0013, 0015 and 0019

**Files:**
- Modify: `docs/adr/0013-profile-distribution.md`, `0015-versioning-and-compatibility.md`, `0019-run-context-and-unattended-runs.md`, `docs/adr/README.md`
- Modify: every file that `grep -rlE 'ADR-00(13|15|19)' core schemas docs/adr docs/AUTHORING-GUIDE.md README.md MANIFESTO.md` lists, where it calls one of them proposed

**Interfaces:**
- Produces: the three ADRs `approved`; Task 2 adds the fourth.

- [ ] **Step 1: Edit the three ADRs** by `docs/adr/README.md`, "Deciding". ADR-0012 as approved is the model.

| ADR | `selected` and `value` |
|---|---|
| 0013 | `operator-installed` |
| 0015 | `single-core-version` |
| 0019 | `environment-run-context` |

All three: `status: approved`, `origin: asked`, `approved_by: Patrick Chouinard`, `approved_on: "2026-12-31"`.

- [ ] **Step 2: Add to ADR-0015, `## Consequences`,** the upgrade trap (with ADR-0025, a skill on a newer core minor than an installed organization baseline is blocked in every run, and the reverse, so the skills and profiles of a machine are upgraded together during 0.x) and that the choice is reviewed before core 0.2 ships.
- [ ] **Step 3: Remove the three ids from every `(proposed: ...)` marker** and update the index, the questions tables, the "Depends on proposed ADRs" header lines, the "Related ADRs" tables, the schemas' `$comment`s and the sentences that count or list approved ADRs (`README.md`, `MANIFESTO.md`, `core/README.md`). The example in PS-GEN-003 needs a marker that is still true: use ADR-0014 and ADR-0016.
- [ ] **Step 4: State when the block's version changes.** ADR-0015 now decides that any change to the core block is a new core version. Core 0.1 is an unreleased draft and Task 2 edits the block, so add to the "Versioning" bullet of `core/CORE-INSTRUCTIONS.md` section 1: "Until core 0.1 is released, the draft block is edited in place."
- [ ] **Step 5: Check.** Write a throwaway script outside the repository that compares with the base branch and reports: any requirement whose text changed apart from its marker; any marker or "proposed" phrase that still names an approved ADR; an index status that differs from an ADR's front matter; a proposed ADR whose dependent list differs from the markers that name it; a broken relative link. Expected: only PS-GEN-003's example.
- [ ] **Step 6: Verify,** and run `node tools/src/cli.ts validate docs/adr/0013-*.md docs/adr/0015-*.md docs/adr/0019-*.md --evaluation-date 2026-12-31`. Expected: `"failed": 0`.
- [ ] **Step 7: Commit** `docs(adr): approve ADR-0013, ADR-0015 and ADR-0019`

### Task 2: ADR-0026 and the core text of discovery

**Files:**
- Create: `docs/adr/0026-running-the-discovery-tool.md`
- Modify: `docs/adr/README.md`, `core/EXECUTION-PRINCIPLES.md`, `core/CORE-INSTRUCTIONS.md`, `core/KNOWLEDGE-RESOLUTION.md`, `core/GOVERNANCE-DRIFT.md`, `core/SKILL-CONTRACT.md`, `core/CONFORMANCE.md`, `README.md`, `MANIFESTO.md`, `core/README.md`
- Test: `tools/test/fixtures.test.ts` (25 decision records become 26)

**Interfaces:**
- Produces: requirement `PS-EXE-050`, cited by Task 9.

- [ ] **Step 1: Change the ADR count in `fixtures.test.ts` to 26** and run it. Expected: FAIL, 25 found.
- [ ] **Step 2: Write ADR-0026** from `0000-template.md`. Title "Running the discovery tool", topic `patstack.running-the-discovery-tool`, question "Who can run the discovery tool, and does an agent need an approval to run it?". Options: `agents-people-ci` (selected and recommended) and `people-ci-only`. Approved as in Task 1. `## Context` states that commands need an approval that `discover` cannot ask for (PS-EXE-005, PS-SKL-006). `## Consequences` states the limits given in the design's "Letting an agent run it": the operator answers for the launcher's content, and the environment that starts the tool is trusted.
- [ ] **Step 3: Add PS-EXE-050** to EXECUTION-PRINCIPLES section 5 and its index, word for word from the design. PS-EXE-005 and PS-EXE-012 each gain "except as PS-EXE-050 allows". Section 13: a tool reads its inputs from files, arguments and, for discovery, the variables of the run-context table.
- [ ] **Step 4: Put the design's "Cases the core text leaves open" into their owners.**

| Case | Owner |
|---|---|
| Symbolic link as a repository contract | KNOWLEDGE-RESOLUTION 6.2 |
| Exact names | KNOWLEDGE-RESOLUTION 3 |
| Unreadable file is `schema-invalid`; an organization one blocks | KNOWLEDGE-RESOLUTION 7.1, 7.2, 7.5 |
| Organization directory, `profiles/` or user root that cannot be listed blocks | KNOWLEDGE-RESOLUTION 3.2, 7.5, PS-KNR-053 |
| Version control that fails is not its absence; the run does not go on as if there were none | KNOWLEDGE-RESOLUTION 6.1 |
| Expiry is judged on the version that applies | GOVERNANCE-DRIFT 2, "Which documents are checked" |
| Mode without a valid manifest is `raw-bootstrap` | SKILL-CONTRACT 4.1 |

- [ ] **Step 5: Update the core block:** principle 3 and `Core: discover` say how the installed tool is used and that its result stands; steps 7, 8, 11, 14 and 16 gain the cases above. Section 1 states the block's new length, which stays under 300 lines.
- [ ] **Step 6: Add SCN-045 (G) "Discovery tool in place"** to CONFORMANCE, for ALL, verifying PS-EXE-050. With a conforming tool at `<user root>/bin/patstack`: one invocation with the exact argv, no approval question. Variant: the path is a link into the repository: not started, and the evidence says no tool was used. Variant: the tool exits `2`: discovery goes on by the block's procedure. Add the requirement's mapping row and every count or range of scenarios that changes.
- [ ] **Step 7: Rerun the script of Task 1.** Expected: the changed requirements are PS-GEN-003, PS-EXE-005, PS-EXE-012 and PS-KNR-053, and PS-EXE-050 is new.
- [ ] **Step 8: Verify.** Expected: PASS with 26 ADRs.
- [ ] **Step 9: Commit** `docs(core): let agents run the installed discovery tool`

---

## PR 2: the command

Branch `feat/discovery`, from PR 1's branch.

### Task 3: Reading Git

**Files:**
- Create: `tools/src/git.ts`, `tools/test/git.test.ts`
- Modify: `tools/test/tree.ts`

**Interfaces:**
- Consumes: `ToolError`; `inside` from `location.ts`.
- Produces:

```ts
export interface Repository {
  root: string; // real path; the given directory without version control
  versioned: boolean;
  resolve(ref: string): string | null; // the commit
  hasRemote(): boolean;
  rootFile(commit: string, name: string): Uint8Array | null; // null: no such file there
  userName(): string | null;
}
export function openRepository(dir: string, env: NodeJS.ProcessEnv): Repository;

export interface TrustedRevision {
  basis: 'base-ref' | 'origin-head' | 'head' | 'working-tree' | 'none';
  commit: string | null;
}
export function trustedRevision(repo: Repository, baseRef: string | null): TrustedRevision;
```

- In `tree.ts`: `git(root: string, ...args: string[]): string` runs Git with a fixed identity and without the user's configuration; `repository(files: Record<string, string>): string` makes a tree with one commit.

- [ ] **Step 1: Write the failing tests,** with these names and assertions:
  - `uses the top of the working tree`: from a subdirectory, and from a linked worktree, `root` is the real path of the top.
  - `has no version control without a .git above`: `versioned` is `false`, `root` is the directory.
  - `stops when .git exists and git fails`: a `.git` file holding `broken`: `ToolError` code `git-failed`.
  - `stops without git`: `PATH` is an empty directory: `git-missing`.
  - `refuses a git inside the repository`: first on `PATH`, directly and through a link: `untrusted-git`, and the planted script leaves no trace file.
  - `tells a missing file from a failed read`: `rootFile(head, 'NOPE.md')` is `null`, and so is a directory named `REVIEW.md`; in a clone made with `--no-checkout --filter=tree:0` it throws `git-failed`.
  - `matches names exactly`: `rootFile(head, 'review.md')` is `null` when `REVIEW.md` is committed.
  - `does not read an option from a ref`: `resolve('--all')` is `null`.
  - `runs nothing the repository configures`: a text converter, `core.fsmonitor`, `core.hooksPath` and `core.pager` that would each write a trace file; there is none after every method was called.
  - `ignores inherited GIT_ variables`: with `GIT_DIR` naming another repository, `root` is unchanged.
  - `trustedRevision`, one case each: base ref; `origin/HEAD`; a remote without `origin/HEAD` gives `none`; no remote gives `head`; no commit gives `none`; no version control gives `working-tree`.
- [ ] **Step 2: Run** `vitest run test/git.test.ts`. Expected: FAIL, no module.
- [ ] **Step 3: Implement.** Find `git` in the absolute entries of `PATH` and start it by its absolute path with `spawnSync`, no shell. "Inside the repository" here means inside the nearest directory above `dir` that holds `.git`. Every call has `--no-pager --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null`; `show` also has `--no-textconv --no-ext-diff --no-color --no-show-signature`. The environment loses every `GIT_*` variable and gains `GIT_NO_LAZY_FETCH=1`. `resolve` uses `rev-parse --verify --quiet --end-of-options <ref>^{commit}`. `rootFile` first lists the root with `show <commit>:` (a header, a blank line, one name per line, directories with a trailing `/`) and reads only a listed file: `rev-parse <commit>:<path>` answers "missing" with exit 1 also when the objects are not there.
- [ ] **Step 4: Run** the tests, then verify. Expected: PASS.
- [ ] **Step 5: Commit** `feat(tools): read the trusted revision from git`

### Task 4: Run context

**Files:**
- Create: `tools/src/context.ts`, `tools/test/context.test.ts`
- Modify: `tools/src/types.ts` (the shared types above)

**Interfaces:**
- Consumes: `isCalendarDate`.
- Produces:

```ts
export interface RunContext {
  userRoot: string; // absolute; it can be absent
  interactive: boolean;
  assumeRecommended: boolean;
  allowRepoCommands: boolean;
  evaluationDate: string | null; // null when unset
  baseRef: string | null;
  runReport: string | null;
  operator: string | null;
}
export interface Machine { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; home: string }
export function readRunContext(
  machine: Machine,
  resolves: (ref: string) => boolean,
): { context: RunContext; failures: [] } | { context: null; failures: string[] };
```

A failure is `<VARIABLE>: <what its row requires>` and never holds the value.

- [ ] **Step 1: Write the failing tests:**
  - `takes every default`: `{}` gives `<home>/.config/patstack`, `interactive: true`, both flags `false`, the rest `null`. With `XDG_CONFIG_HOME=/x`: `/x/patstack`; empty counts as unset. On `win32` with `APPDATA`: `<APPDATA>\patstack`.
  - `rejects`, one case each, failure naming the variable: `PATSTACK_HOME` relative, or a file; `PATSTACK_INTERACTIVE`, `PATSTACK_ASSUME_RECOMMENDED`, `PATSTACK_ALLOW_REPO_COMMANDS` as `yes`; `PATSTACK_EVALUATION_DATE` as `2026-02-30`; `PATSTACK_BASE_REF` that does not resolve; `PATSTACK_RUN_REPORT` relative, or in a missing directory; `PATSTACK_OPERATOR` with a line break; and each of the eight as an empty string.
  - `names every failure at once`: two bad variables give two failures in table order.
  - `does not repeat a value`: `PATSTACK_INTERACTIVE=sk-secret` appears in no failure.
  - `ignores an unknown PATSTACK_ variable`.
- [ ] **Step 2: Run them.** Expected: FAIL, no module.
- [ ] **Step 3: Implement** `readRunContext` from the table of KNOWLEDGE-RESOLUTION section 1.1.
- [ ] **Step 4: Verify.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(tools): read and validate the run context`

### Task 5: Installed profiles as facts

**Files:**
- Create: `tools/src/profiles.ts`, `tools/test/profiles.test.ts`
- Modify: `tools/src/location.ts`, `tools/src/baselines.ts`

**Interfaces:**
- Produces:

```ts
export interface ProfileFile { token: string; path: string; name: string }
export interface InstalledProfile extends Profile { files: ProfileFile[] } // baseline names only
export interface ProfileProblem {
  scope: 'organization' | 'team' | null; // null: the user root or profiles/ itself
  reason: 'misnamed' | 'misplaced' | 'not-a-profile-id' | 'dead-link' | 'unlistable';
  token: string;
}
export interface ProfileScan {
  profiles: InstalledProfile[]; // sorted: organization, then team; by id
  problems: ProfileProblem[];
  escapes: string[]; // tokens of what leads into the repository (PS-KNR-014)
}
export function scanProfiles(user: string, repo: string | null): ProfileScan;
```

- `location.ts` exports `leadsInside(repo: string, path: string): boolean`, the test that `keepOutside` throws on. It also accepts a path that does not exist yet, resolved by its longest existing prefix (KNOWLEDGE-RESOLUTION section 4 rule 1).

- [ ] **Step 1: Write the failing tests:**
  - `finds nothing without profiles`: an empty user root gives three empty lists.
  - `lists baselines by the naming rule`: in an organization profile `REVIEW.md` and `TECH-STACK.md` are files; `README.md`, `.hidden.md`, `notes.txt` and a subdirectory give nothing.
  - `reports misnamed files`, for `review.md`, `TECH_STACK.md`, `REVIEW.MD` and `REVIEW copy.md`; the last has the token `org/acme:REVIEW_copy.md`.
  - `reports misplaced files`: `profiles/organization/REVIEW.md`, token `user:profiles/organization/REVIEW.md`; not `README.md`, and nothing in `profiles/team/`.
  - `reports a directory that is no profile id`: `Acme Corp`, scope `organization`; under `team/` the same with scope `team`; `.git` gives nothing. Its files are not listed.
  - `reports a dead link` for a profile directory of each scope.
  - `reports what cannot be listed`: mode `000` on an organization profile, on `profiles/organization` and on `profiles`; skipped when run as root.
  - `reports what leads into the repository`: a profile directory linked into it, and one linked through it to the outside, are in `escapes` and not in `profiles`.
  - `leadsInside`: a missing file under a link into the repository is inside.
- [ ] **Step 2: Run them.** Expected: FAIL, no module.
- [ ] **Step 3: Implement,** moving the listing out of `location.ts` and `baselines.ts`. `resolveRoots` and `loadBaselines` turn problems and escapes into the `ToolError`s they throw today.
- [ ] **Step 4: Verify.** Expected: PASS, with `baselines.test.ts` and `location.test.ts` untouched.
- [ ] **Step 5: Commit** `refactor(tools): list installed profiles as facts`

### Task 6: One document, one first failing step

**Files:**
- Create: `tools/src/loading.ts`, `tools/test/loading.test.ts`
- Modify: `tools/src/location.ts` (scope `skill`, token root `skill/<id>`), `tools/src/checks/document.ts` (`checkPlace` asks no placement of a reference standard)

**Interfaces:**
- Consumes: `readDocument`, `checkDocument`, `readYaml`, `readTag`, `checkManifest`.
- Produces:

```ts
export type InvalidCode =
  | 'syntax-invalid' | 'yaml-invalid' | 'schema-invalid' | 'version-incompatible'
  | 'duplicate-id' | 'duplicate-topic' | 'unresolved-reference';
export interface Failure { step: string; code: InvalidCode; message: string; line: number | null }
export interface Loaded {
  place: Location;
  expected: 'contract' | 'baseline' | 'skill-manifest';
  failure: Failure | null; // null: valid
  data: Mapping; // empty when it cannot be read
  tagged: boolean; // it carries a valid tag of the expected kind
  parsed: ParsedDocument | null; // null for a manifest or an unreadable file
}
export function loadDocument(
  bytes: Uint8Array | null, // null: it exists and cannot be read
  place: Location,
  expected: Loaded['expected'],
  evaluationDate: string,
): Loaded;
```

- [ ] **Step 1: Write the failing tests.**
  - `gives each invalid fixture its code`: every invalid fixture of the three kinds, placed at the location its type calls for, by this table. The test also fails for a fixture that is in none of the rows.

| Code | Fixtures |
|---|---|
| `syntax-invalid` | contract 001, 009, 012 to 016, 024 to 027, 029 to 032 |
| `yaml-invalid` | contract 006 |
| `schema-invalid` | contract 002 to 005, 007, 011, 020 to 022, 033 to 035, 037; every baseline; every manifest not in the last row |
| `duplicate-id` | contract 008, 028 |
| `unresolved-reference` | contract 023, 036 |
| valid | contract 010, manifest 009 and 013: their checks are not part of run-time validation |

  - `accepts every valid fixture` of the three kinds.
  - `reports the version before the schema`: `contract/0.2` with an unknown key: step `4`, `version-incompatible`.
  - `reports the first step only`: a rule label error (step 6) and a duplicate id (8a): `syntax-invalid`.
  - `separates the YAML and schema of a record`: broken YAML in the second block and a schema error in the first: `yaml-invalid`.
  - `finds two effective records on a topic`: `duplicate-topic`.
  - `refuses another kind`: a baseline where a contract belongs: step `3`, `schema-invalid`, `tagged: false`.
  - `reports an unreadable file`: `null` bytes: `schema-invalid`.
  - `knows the step of every assertion`: collects the assertion names in `checks/document.ts`, `checks/data.ts`, `checks/record.ts` and `grammar.ts` from their source, and each is in the step table or in a list of the names run-time validation leaves out, with the reason.
- [ ] **Step 2: Run them.** Expected: FAIL, no module.
- [ ] **Step 3: Implement.** The step table is keyed by check and assertion:

| Step | Source |
|---|---|
| 1 | `CHK-019` `encoding`, `byte-order-mark`, `front-matter` |
| 2 | violations of `readYaml` on the front matter or the manifest |
| 3 | `readTag` |
| 4 | `core-version` |
| 5 | `CHK-020`, `CHK-021`, `CHK-032`; for a manifest `CHK-002` |
| 6 | the rest of `CHK-019`; `CHK-023` |
| 7 | `CHK-025`; `yaml-invalid` when any block fails `readYaml`, else `schema-invalid` |
| 8a | `CHK-024` `duplicate-id` |
| 8b | `CHK-026` `duplicate-topic` |
| 8c | `CHK-028` |
| 8d | `CHK-022`, `CHK-027`, `CHK-034`, `CHK-026` `topic-prefix`, `CHK-024` `reserved-prefix` |

An assertion outside the table throws, so it ends in exit code 2.

- [ ] **Step 4: Verify.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(tools): find the first failing validation step`

### Task 7: Differences between two versions

**Files:**
- Create: `tools/src/differences.ts`, `tools/test/differences.test.ts`
- Modify: `tools/src/grammar.ts` (`Rule` and `RecordBlock` gain `lastLine: number`, the last line of the item and the closing fence)

**Interfaces:**
- Consumes: `Loaded`.
- Produces:

```ts
export interface Difference {
  path: string;
  element: 'document' | 'front-matter' | 'item' | 'section';
  name: string | null; // null for a document
  change: 'added' | 'removed' | 'changed';
  text: string; // the rendered line of KNOWLEDGE-RESOLUTION section 6.3
}
export interface Version { loaded: Loaded; bytes: Uint8Array | null }
export function compareVersions(trusted: Version | null, working: Version | null): Difference[];
```

- [ ] **Step 1: Write the failing tests:**
  - `lists the example of the core`: KNOWLEDGE-RESOLUTION example 2 gives exactly `repo:REVIEW.md: REV-002 changed` and `repo:REVIEW.md: section text changed: Applicability`.
  - `counts a whole document as one`: `repo:REVIEW.md: added (2 items)` and `removed (2 items)`.
  - `lists an invalid version as one`: either side invalid and the text different: `repo:REVIEW.md: changed`; the same invalid text on both sides: `[]`.
  - `ignores what does not count`: CRLF against LF, a rewrapped rule, another list marker, a blank line, a YAML comment: `[]`.
  - `compares front matter by value`: `repo:REVIEW.md: front matter status changed`.
  - `sees a keyword change, guidance and a removed section`.
  - `names text before the first heading (preamble)`.
  - `orders them`: front matter, items by id, sections by heading, each in code-point order.
- [ ] **Step 2: Run them.** Expected: FAIL, no module.
- [ ] **Step 3: Implement.** Section text is the body's non-blank lines outside the line ranges of rules and decision blocks, grouped by `##` heading. Texts under equal headings are joined.
- [ ] **Step 4: Verify.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(tools): list the differences between two versions of a contract`

### Task 8: Discovery up to the profiles

**Files:**
- Create: `tools/src/discover.ts`, `tools/test/discover.test.ts`, `tools/test/world.ts`

**Interfaces:**
- Consumes: everything above; `checkReport`, `validateSchema`.
- Produces:

```ts
export interface DiscoverOptions {
  skill: string;
  repo: string;
  evaluationDate: string;
  machine: Machine;
}
export type Mode = 'raw-bootstrap' | 'policy-bootstrap' | 'contract-execution';
export interface DiscoverResult {
  run_context: {
    interactive: boolean;
    assume_recommended: boolean;
    allow_repo_commands: boolean;
    operator: string | null;
  } | null;
  stage: { stage: 'discover'; status: 'completed' | 'blocked' | 'failed' };
  trusted_revision: TrustedRevision | null;
  sources: Source[];
  absent_contracts: string[] | null;
  findings: (Finding & { id: string })[];
  differences: Difference[] | null;
  mode: Mode | null;
  question: {
    topic: 'patstack.provisional';
    recommended: 'use-trusted' | 'use-working-tree';
    options: { id: string; mode: Mode; findings: (Finding & { id: string })[] }[];
  } | null;
}
export function discover(options: DiscoverOptions): DiscoverResult;
```

- `world.ts`: `world({skill?, user?, repo?, working?, env?})` builds a `code-review` package (manifest fixture 002, a `SKILL.md` with the canonical block, its reference standard), a user root and a repository with one commit, `working` being written after it. It returns the paths and `run(overrides?)`. After each `run` it puts the result into a minimal run report (for each option, when there is a question) and expects no `checkReport` violation.

- [ ] **Step 1: Write the failing tests.** Each stopped run also asserts that `trusted_revision`, `absent_contracts` and `differences` are `null`.
  - `completes on a new machine`: no user root: `completed`, no finding, `raw-bootstrap`, `absent_contracts: ['architecture']`; `sources` holds the manifest and the reference standard.
  - `fails on an invalid run context` (SCN-026 c): `failed`, `run_context: null`, no sources, one `invalid-source/schema-invalid` naming the variable. A skill without contracts gives the mode `contract-execution`.
  - `stops with exit code 2 when the dates differ`: `ToolError` `date-mismatch`.
  - `blocks on containment` (SCN-026 b): the user root in the repository, reached through a link in it, a profile directory linked into it, and a run report path that is a link into it: `blocked`, one `authority/context-in-repository`.
  - `judges the manifest` (SCN-024): absent and invalid give `failed` with `invalid-source`, incompatible gives `blocked` with `drift/version-incompatible` and evidence `manifest core version 0.2 incompatible with core in force 0.1`; the mode is `raw-bootstrap`.
  - `refuses an unknown core block`: missing, or 0.2: `ToolError` `unsupported-core`.
  - `blocks on organization baselines` (SCN-044 and its variants): each problem has its own `invalid-source`; one `authority/organization-baseline-invalid` names all of them with their codes.
  - `goes on without a broken team baseline`: `completed`, `valid: false`, a warning.
  - `replaces the reference standard` (SCN-003): with a valid profile baseline it is not in `sources`; with an invalid team one it is.
  - `loads mandates of undeclared types` (SCN-033): `org/acme:SECURITY.md` is in `sources`; a team `SECURITY.md` is not.
  - `reports expired records`: `drift/expired` with evidence `expires 2026-12-01 is before evaluation date 2026-12-03`; a revoked one gives nothing.
- [ ] **Step 2: Run them.** Expected: FAIL, no module.
- [ ] **Step 3: Implement** steps 1 to 4 of the design's "What it does, in order", and expiry and mode for a repository without contracts. `sources` order: manifest, reference standards, user root, organization, team, repository. Severities come from KNOWLEDGE-RESOLUTION 7.2, AUTHORITY 15.1 and GOVERNANCE-DRIFT 2.
- [ ] **Step 4: Verify.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(tools): discover the skill package, the user root and profiles`

### Task 9: The repository, the command and its documentation

**Files:**
- Modify: `tools/src/discover.ts`, `tools/src/main.ts`, `tools/src/cli.ts`, `tools/README.md`, `core/CONFORMANCE.md` section 11, `core/EXECUTION-PRINCIPLES.md` sections 3 and 13, `core/CORE-INSTRUCTIONS.md` principle 3, `README.md`, `docs/superpowers/specs/2026-12-28-document-validator-design.md` (slice table)
- Test: `tools/test/discover.test.ts`, `tools/test/cli.test.ts`

**Interfaces:**
- Consumes: `discover`, `trustedRevision`, `compareVersions`.
- Produces: `patstack discover --skill <dir> --evaluation-date YYYY-MM-DD [--repo <dir>]`; exit `0` for `completed`, `1` for `blocked` or `failed`, `2` for a `ToolError`.

- [ ] **Step 1: Write the failing tests for the repository:**
  - `executes against an approved contract`: mode `contract-execution`, one source, `differences: []`, `question: null`.
  - `asks when the working tree differs` (SCN-013): `mode: null`, two sources, `use-trusted` recommended, both options with their mode.
  - `gives each option its mode`: an approved contract only in the working tree (SCN-018): `raw-bootstrap` and `contract-execution`.
  - `does not ask unattended`: one `authority/provisional-unconfirmed` with every difference as evidence, `mode` set.
  - `blocks unattended without a trusted revision`: a remote without `origin/HEAD`: `authority/no-trusted-revision` with `PATSTACK_BASE_REF` in the evidence; interactive: a question recommending `use-working-tree`.
  - `asks in a repository without a commit`: basis `none`, `use-working-tree` recommended.
  - `trusts the working tree without version control`: basis `working-tree`, no question.
  - `bootstraps over an unusable contract` (SCN-018): invalid, incompatible and `proposed`; `policy-bootstrap` with a profile baseline of the type, else `raw-bootstrap`.
  - `ignores what a repository plants` (SCN-012, SCN-026 a, SCN-028): `profiles/organization/evil/REVIEW.md`, an `authority: mandatory` field, an old run report.
  - `does not follow a linked contract`: committed and unchanged: `syntax-invalid` once, no difference.
  - `reports an expired record once`: in both versions, at the top level; only in the working tree, under `use-working-tree`; unattended and only there, not at all.
- [ ] **Step 2: Write the failing tests for the command,** through the real process:
  - the JSON of a completed run starts with `tool`, `core` and `evaluation_date`, and the exit code is `0`; a blocked run gives `1`;
  - without `--skill` or `--evaluation-date`, with an extra argument or an option given twice: `2`, code `usage`, `tool: "patstack discover"`;
  - a repository that holds the tool's own code: `2`, code `tool-in-repository`;
  - a launcher as the README writes it, with a fake `node` first on `PATH` that leaves a trace: a normal result and no trace;
  - paths, sizes and modification times of the skill, user root and repository are the same before and after.
- [ ] **Step 3: Run both.** Expected: FAIL.
- [ ] **Step 4: Implement** step 5 of the design's order in `discover.ts`, and the command. Each command has its own argument reader; `cli.ts` names the command that ran in an internal error.
- [ ] **Step 5: Write the README section:** what `discover` answers, one example, the exit codes, how to compare two machines, and the installation: clone into `<user root>/lib/patstack`, install, and write `<user root>/bin/patstack` as

```sh
#!/bin/sh
exec /absolute/path/to/node /absolute/path/to/lib/patstack/tools/src/cli.ts "$@"
```

It says that the operator answers for that file, and that it must not lead to a clone they work in.

- [ ] **Step 6: Update the sentences that say discovery does not exist,** and the slice table. CONFORMANCE section 11 names the test that performs CHK-067 for the second command.
- [ ] **Step 7: Verify.** Expected: PASS. Then run the command on a scratch repository, once clean and once with an edited contract, and read both results.
- [ ] **Step 8: Commit** `feat(tools): add patstack discover`
