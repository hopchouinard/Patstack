# Discovery: design

Slice 3 of the INTENT Phase 2 shared runtime. It adds `patstack discover`, a read-only command that finds every document that governs a run, validates each one, and says whether the run can go on. It builds on the [document validator](2026-12-28-document-validator-design.md) (slice 1). The resolver (slice 4) builds on it.

## Why

A skill run starts by finding the contracts, profiles and preferences that apply. Today an agent does that by hand, from a written procedure of about a dozen dense steps. Two agents can reach different answers, and a mistake is silent: a mandate that was never read looks the same as a mandate that does not exist.

Success means that an agent, a person at a terminal and a CI job get the same answer from the same files, and that the answer can be copied into a run report without being rewritten.

**Goals**

- One pass over the discovery order of [KNOWLEDGE-RESOLUTION](../../../core/KNOWLEDGE-RESOLUTION.md) section 3, steps 1 to 5, with one result.
- Every stop that the core requires, reported with its reason and all of its causes.
- Output in the run report's own shapes.
- An agent can run it during `discover` without an approval.

**Non-goals**

- Choosing which item applies to a topic, item effectiveness, conflicts and exception validity: slice 4.
- The skill package checks (CHK-001, 003, 007, 008, 010, 012, 015).
- An installer, or anything that fetches or updates a profile.
- Task instructions and observations (steps 6 and 7). They need judgment, so the agent adds them.

**It would be a failure if** the command reported "nothing found" when it means "could not look", ran anything a repository configured, or gave a repository a way to choose which tool or policy is used.

## Decisions this rests on

The maintainer decided these on 2026-12-31. They are recorded in their ADRs, in a pull request of their own, before any code.

| ADR | Decision |
|---|---|
| ADR-0013 | `operator-installed`: the operator puts profiles on the machine; Pat Stack only reads them |
| ADR-0015 | `single-core-version`: exact match during 0.x |
| ADR-0019 | `environment-run-context`: the `PATSTACK_*` variables |
| ADR-0026 (new) | Agents can run discovery without an approval, under the conditions below |

ADR-0015 also records two things the proposal left out. Together with ADR-0025, the exact match means that one skill on a newer core than the installed organization profile is blocked in every run, so skills and profiles on a machine are upgraded together. The choice is reviewed before core 0.2 ships.

ADR-0014, 0020 and 0023 stay proposed. The command follows the current text of the core where it touches them: the version marker of the core block, the exclusion of host memory files, and the run report's shapes.

## Approaches

| Approach | Trade-off |
|---|---|
| **One command that returns the whole picture (chosen)** | The most work up front; one implementation of the rules, usable by agents, people and CI |
| Several small commands (`context`, `sources`, `diff`) | Easier to build and test; the agent has to order and join them by hand, which is the problem being solved |
| A library inside the resolver, no command | The least to maintain; nobody can use it before slice 4, and it cannot answer "why is this run blocked?" |

The maintainer chose the first, because agents, people and CI all need the answer.

## Letting an agent run it

Today an agent cannot run any tool in `discover`. A tool the operator supplies needs an approval (PS-EXE-005), and approvals can only be asked in `persist`, `execute` and `validate` (PS-SKL-006). ADR-0026 adds one exception, as a new requirement in EXECUTION-PRINCIPLES section 5. **Proposed wording:**

> **PS-EXE-050** [trace] In `discover`, the agent MUST run the installed discovery tool without an approval question when, and only when, all of these hold: its path is `<user root>/bin/patstack`; the user root passed the containment check (PS-KNR-014), and the tool's path after symlink resolution, and every symbolic link followed in resolving it, lie outside the repository root; and the argv is exactly that path, `discover`, `--skill`, the root of the running skill's package, `--evaluation-date` and the evaluation date. The agent MUST use the result of a run that exits `0` or `1`. When the tool is absent, does not meet these conditions or exits otherwise, the agent MUST perform discovery by the procedure of the core instruction block and record in the evidence that no tool was used.

Why these conditions:

- **A fixed place in the user root**, not the search path. A repository can influence the search path, for example through a `node_modules/.bin` entry. It cannot influence the user root, and only the operator writes there.
- **Absolute paths inside it.** `bin/patstack` is a small launcher that names the interpreter and the tool's code by absolute path. The current entry point starts with `#!/usr/bin/env node`, which would let a repository supply its own `node` through the search path.
- **A fixed argv.** The exception covers this one read-only operation, not `patstack validate` and not other arguments.
- **A fallback that applies the same rules by hand.** A missing or broken tool makes a run slower, not looser.

The operator still trusts the environment that starts the tool, as ADR-0019 already states for the run context.

**Installing it.** The operator clones Pat Stack into `<user root>/lib/patstack`, installs its dependencies there, and writes the launcher. `tools/README.md` gives the steps. The agent can check where the launcher lies but not what it starts, so its content is the operator's responsibility. The tool also stops with exit code 2 when its own code lies inside the repository it is asked about. That catches a launcher pointed at a working clone of Pat Stack by mistake; it is no defence against code already altered.

Core text that changes with ADR-0026: PS-EXE-005 and PS-EXE-012 name the exception; section 13 lets a tool read the run-context variables as well as files and arguments; `Core: discover` and the meta-rule on tools in CORE-INSTRUCTIONS describe it, within the 300-line limit of the block (267 lines today); CONFORMANCE maps the new requirement to a scenario.

## Command

```
patstack discover --skill <dir> --evaluation-date YYYY-MM-DD [--repo <dir>]
```

- **`--skill`** is the root of the skill package. It is required: the manifest says which contract types to look for.
- **`--evaluation-date`** is required, because the tool never reads the clock (PS-EXE-011). A caller gives `PATSTACK_EVALUATION_DATE` when that is set, else today's UTC date. When the variable is set, valid and different from the argument, the command stops with exit code 2.
- **`--repo`** is any directory in the repository, by default the working directory. The repository root is what `rev-parse` says, or the directory itself without version control.
- **Everything else comes from the `PATSTACK_*` variables**, read and validated by the run-context table.

| Exit code | Meaning |
|---|---|
| `0` | `discover` can complete. Findings that do not stop the run, such as an invalid team baseline, are in the output |
| `1` | `discover` is `blocked` or `failed` |
| `2` | The command could not do its job: wrong usage, no `git`, or a `git` error that would make the answer a guess |

## Result

JSON on standard output, always. The example is an interactive run where the working tree changes one rule.

```json
{
  "tool": "patstack discover",
  "core": "0.1",
  "evaluation_date": "2026-12-31",
  "run_context": {
    "interactive": true,
    "assume_recommended": false,
    "allow_repo_commands": false,
    "operator": "Jane Doe"
  },
  "stage": {"stage": "discover", "status": "completed"},
  "trusted_revision": {"basis": "origin-head", "commit": "7a1d749…"},
  "sources": [
    {"path": "skill/code-review:patstack.yaml", "trust": "trusted", "valid": true, "loaded_in": "discover", "kind": "skill-manifest", "version": "0.1.0"},
    {"path": "org/acme-eng:REVIEW.md", "trust": "trusted", "valid": true, "loaded_in": "discover", "kind": "baseline", "contract": "review", "version": "2.4.0"},
    {"path": "repo:REVIEW.md", "trust": "trusted", "valid": true, "loaded_in": "discover", "kind": "contract", "contract": "review", "status": "approved"},
    {"path": "repo:REVIEW.md", "trust": "provisional", "valid": true, "loaded_in": "discover", "kind": "contract", "contract": "review", "status": "approved"}
  ],
  "absent_contracts": ["architecture"],
  "findings": [],
  "differences": [
    {"path": "repo:REVIEW.md", "element": "item", "name": "REV-002", "change": "changed", "text": "repo:REVIEW.md: REV-002 changed"}
  ],
  "mode": null,
  "question": {
    "topic": "patstack.provisional",
    "recommended": "use-trusted",
    "options": [
      {"id": "use-trusted", "mode": "contract-execution", "findings": []},
      {"id": "use-working-tree", "mode": "contract-execution", "findings": []}
    ]
  }
}
```

- **`stage`, `sources` and `findings` use the run report's shapes**, so an agent copies them. Finding ids run from `F-001`, and the agent numbers its own after them.
- **`mode` and `question`.** Exactly one is `null`. In an interactive run with differences, the mode can depend on the operator's answer, so each option carries its own mode and the findings that apply only to it. The agent asks, then takes that option. In every other run `mode` is set, including when the stage is `blocked` or `failed` (SKILL-CONTRACT section 4.1).
- **`null` means "not determined"**, never "none". When the run stops early, `run_context`, `trusted_revision`, `absent_contracts` and `differences` are `null` unless their step was completed. An empty list means that the command looked and found nothing.
- **`mode` after an early stop** comes from the skill's manifest and what was read so far, as RUN-REPORT section 3 says. When the run context or containment stops the run, the manifest is still read for this, but not listed in `sources`. Without a valid manifest nobody knows whether the skill has a primary contract, and `mode` is `raw-bootstrap`.
- **`differences`** holds all of them, in the order of KNOWLEDGE-RESOLUTION section 6.3. The caller applies the 20-line limit when it shows them.
- **`absent_contracts`** lists declared consumed types found at no scope root. The `contract-missing` finding itself belongs to `validate` (PS-DRF-009), so it is not reported here.
- **`trusted_revision.basis`** is `base-ref`, `origin-head`, `head`, `working-tree` or `none`; `commit` is `null` for the last two.
- **Comparing two machines** means comparing their `sources`. Every organization baseline is listed with its version. Team baselines are listed only for types the skill declares, because discovery reads no others.
- For exit code `2` the output is `{"tool", "error": {"code", "message"}}`, as for `validate`.

## What it does, in order

1. **Run context.** Every variable is validated, and all that fail are named in one `invalid-source/schema-invalid` finding, never with their values. The stage is `failed` and no knowledge source is read.
2. **Containment** of the user root and the run report path. A violation is `blocked` with `authority/context-in-repository`.
3. **Skill package.** The manifest, then the version in the begin marker of the core block in `SKILL.md`. An absent, unreadable or invalid manifest is `failed` (PS-KNR-051); an incompatible one is `blocked` with `drift/version-incompatible`.
4. **User root**, then **profiles**. Each profile directory passes containment before anything in it is read. Every organization problem is collected before the run is blocked, once, naming all of them (PS-KNR-053): an invalid baseline, a misnamed or misplaced file, a directory whose name is not a profile id. Then the reference standards are read, only for types that no valid profile baseline covers; in `sources` they stand with the skill package.
5. **Repository.** The trusted revision (PS-KNR-011), both versions of each declared contract, and their differences. A non-interactive run with a remote and no trusted revision is `blocked` with `authority/no-trusted-revision`, naming `PATSTACK_BASE_REF`. A non-interactive run with differences gets one `authority/provisional-unconfirmed` finding.
6. **Expiry and mode.** Every `approved` record past its `expires` in a valid document that applies to the run is a `drift/expired` finding. The mode follows the mode table.

A stop at one step means the later steps are not performed.

**Findings on the two versions of a repository contract.** An invalid version is always reported at the top level, once per version, with evidence that says which one. Expiry is judged on the version that applies: the trusted one in a non-interactive run, and in an interactive run the one each option admits. A finding that holds under both options appears once, at the top level.

### First failing step

`validate` runs every check and reports all that fail. Discovery needs one code: that of the first failing step of KNOWLEDGE-RESOLUTION section 7.1. The existing parsers and checks supply the violations, and a table in the code gives each assertion its step and code. A test fails when an assertion has no entry, so a new check cannot be left out in silence. CHK-029, 030, 031 and 033 are not part of run-time validation.

### Reading Git safely

Only `rev-parse`, `show <rev>:<path>` and `config user.name` run (PS-EXE-012).

- Pagers, hooks, file-system monitors and text conversion are off, lazy fetching of missing objects is disabled, and inherited `GIT_*` variables are removed. A `git` executable inside the repository is refused.
- `PATSTACK_BASE_REF` is passed so that a value starting with `-` cannot become an option.
- **Only a directory with no `.git` in it or above it has no version control.** When `.git` exists and `git` fails, for example over the ownership of the directory, the command stops with exit code 2. Treating that as "no version control" would trust the working tree.
- A file missing at a revision and a failed read are told apart: the first is a fact, the second is exit code 2. `rev-parse` cannot tell them apart in a partial clone, so the tool lists the root of the revision with `show <rev>:`, which fails when the objects are not there.

### Cases the core text leaves open

These are the author's calls. An agent that follows the written procedure has to reach the same answer, so the first pull request adds them to the core, and to the core instruction block where they change what an agent does.

- **A repository contract that is a symbolic link is not followed.** Its text is the link's target, which is what `git show` returns for the trusted version. Following it only in the working tree would report a difference forever. It then normally fails as `syntax-invalid`.
- **Names are compared exactly as the directory lists them.** `review.md` is not `REVIEW.md`, on macOS as on Linux.
- **A file that exists but cannot be read is an invalid source**, coded `schema-invalid`, as the core already does for a manifest. That includes a dead link in the user root or a profile. An organization baseline in that state blocks the run; any other document is excluded.
- **An organization directory that cannot be listed blocks the run**, with `organization-baseline-invalid`, and so does a user root or `profiles/` that cannot be listed. It may hold mandates that nobody can see.
- **Version control that fails is not the absence of version control**, as described above.
- **Expiry is judged only on the version of a contract that applies**, as described above. GOVERNANCE-DRIFT section 2 says "any loaded document" today.
- **The mode without a valid manifest** is `raw-bootstrap`.

One more case concerns the tool alone: a core block that is missing, or of another version than the tool knows, is exit code 2 (`unsupported-core`). The tool cannot judge by rules it does not have, and the agent falls back to its own procedure.

## Structure

It stays in the `tools/` package.

| Unit | Responsibility |
|---|---|
| `context.ts` | The run-context table |
| `git.ts` | The three reads, and the trusted revision |
| `profiles.ts` | Lists profiles, and misnamed and misplaced files, as facts |
| `loading.ts` | Reads one document and gives its first failing step |
| `differences.ts` | Compares two versions of a document |
| `contracts.ts` | Reads both versions of each repository contract |
| `discover.ts` | The order, the stops, the mode and the result |

`location.ts` and `baselines.ts` hold parts of `profiles.ts` today and throw at the first problem. The listing moves to `profiles.ts`, which returns every problem; `validate` keeps its behaviour by turning them into its existing error. `main.ts` learns the second command.

## How we know it is right

- **The core's scenarios become tests** where they concern discovery: SCN-012, 013, 018, 024, 026, 028, 033 and 044 with their variants, the baseline part of SCN-003, and the examples of KNOWLEDGE-RESOLUTION. Each builds a real skill package, user root and Git repository in a temporary directory.
- **Every result is put into a minimal run report** and has to pass the existing run report checks, so the shapes cannot drift apart.
- **All existing invalid fixtures** of manifests, contracts and baselines go through `loading.ts`, with the expected code of each written down.
- **Early stops:** each asserts that what was not looked at is `null`.
- **Hostile repositories:** a `node` and a `git` planted on the search path; configured text converters, hooks and file-system monitors that would leave a trace if they ran; links out of and into the repository.
- **It writes nothing:** a test compares the directories before and after.
- The existing tests pass unchanged. CI runs all of it on Ubuntu and macOS. The Windows default of `PATSTACK_HOME` is implemented but not tested in CI.

## Order of work

1. A pull request that records ADR-0013, 0015, 0019 and 0026, with the core text of ADR-0026 and the cases the core leaves open.
2. A pull request with the command and its tests.

Both build on the open pull requests for ADR-0009 to 0012 and 0024.

## Left to the builder

Names inside the code, how the units share types, the wording of messages and evidence, the fields that `differences` needs beyond the example, and how the tests build their directories.
