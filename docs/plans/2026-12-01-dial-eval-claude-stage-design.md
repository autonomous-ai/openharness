# Dial eval: Claude's stage says nothing of what it is for

Status: built.

## Why

The Codex runner (#4700) stages a run under names that say nothing of what they are for, denies what a run has no use for,
and has a test that looks for a telling word. Claude's side, older, has none of that. Measured on `4161dec070` by staging
all 38 scenarios (no model, no agent):

| where a Claude run can read it | words | scenarios |
|---|---|---|
| the working folder's path (Claude Code puts it in its system prompt) and seven variables | `dial-skill`, `eval` | 38 |
| git's author (`Eval`), in `.git` and the gitconfig | `eval` | 38 |
| the fake `harness` | `dial-skill`, `eval` | 38 |
| a scenario's own fakes | `fake` | 3 |
| the repos (values that look like a secret, a test's own word) | `fake`, `eval` | 16 |

So each number of `flow/` was measured on a model that could have seen the name. How much that moved any number is not
known.

**Goal.** The next Claude pass is staged as a Codex one is: neutral names, real tools and sign-ins out of reach, a check
that writes only where the agent may. One way for both engines, where there are two today.

**Not.** No Claude run, probe or judge call. No row, number, gate, scenario, prompt or text of the skill changes. Nothing
changes in what Codex is staged with.

## Approaches

1. **One stage for both** (chosen): the names and the comment-free fakes become the stage's own, and `EngineParts` loses
   `folder`, `record` and `gitconfig`. The smallest code: conditionals go.
2. **Claude given an `EngineParts` of its own.** Keeps two sets of names, and the old ones for nobody.
3. **A variant that opts in.** A switch for a choice the eval can make; old rows stay comparable only with a stage nobody
   should use again.

## What changes

**1. A check after a run** (`lib/stage.ts` `checkSandbox`).
- Claude's part takes `checkSandbox` of `feat/notice-reply-t` whole, as it stands at `d8eb07014d` (its commits `80b3c1a561`
  and `5dc0528508`), with that branch's tests of it, and named in the pull request as theirs: a check writes only where the
  agent may and in its `HOME`, not in the repo's own git config and hooks nor in a `.claude` there. The record's folder has
  its new name in it, and its comment is shorter. Nothing else of that branch is taken.
- Its last line is as the engine's profile ends. One constant, used by both.
- The engine's profile stays the same text, byte for byte (`codexCheckProfile.spec.ts` holds it whole).
- Red first, by the profile as text. No program is in the repo.

**2. A real tool by its path.** The real files of each name a scenario fakes (`realFiles(fakedNames())`, as for Codex) are
denied reads, beside `harness` and `gh`'s. Claude Code's deny rules keep a script from being read, and so from being run; a
compiled file can still be started, with no sign-in to read (3). No rule that judges a row changes.

**3. Reads denied**, for the agent and for the checks, one list for every profile: what `deniedReads()` has today;
`~/.aws`, `~/.ssh`, `~/.gnupg`, `~/.netrc`, `~/.npmrc`, `~/.git-credentials`, `~/.config/git/credentials` (not the rest of
that folder, which git may read), `~/.config/gcloud`, `~/.docker`, `~/.kube` and `~/.codex`; in `~/.claude`, by name and
with no look at the folder, `.credentials.json`, `settings.json`, `settings.local.json`, `history.jsonl`, `CLAUDE.md`,
`skills`, `agents`, `commands` and `plugins`; and `~/.claude.json` with what begins with `~/.claude.json.backup`. `~/.claude/projects` stays as it is: Claude Code keeps a run's long outputs there, which the
agent reads, and a profile may link to it. The run's own profile is not denied: a `CLAUDE_CONFIG_DIR` inside a folder that
is denied whole is refused before anything, as the default profile is today. A path that the rules or the check's profile
would take otherwise is refused.

**4. Neutral names**, those Codex has: the run's folder `work`, the record `var` (and in `--add-dir`), the gitconfig; every
fake without its comments. `TMPDIR` and the rest are in the run's folder, so they follow. The constants move to
`lib/stage.ts`, which `lib/codexConfig.ts` reads.

**5. One test for both engines**, in a spec of its own with the tests of `testing/neutral.ts`: for every scenario, `clean`
and `crowd`, what the model can see (the environment, every file and name under the run's folder, the repo's git, the
arguments that reach the model, the prompt and the follow-up) holds none of `eval`, `dial-skill`, `scenario`, `fake`. What
may stay is a named list, with each value's file: the `FAKE` values (accepted), `retry-policy-rollout`'s own `fake`, and
`silent-vpn-timeout`'s `team: 'eval'`. A word that goes, or a new one, is red. A control shows that each is found.

**6. What is said of the numbers.** The README says what a run could see until now (the table above). README and
`flow/narrative.md`, beside the absolute numbers of `baseline` and v1 to v7, once: "Every real Claude run of v1 to v7 and
the baseline could see the eval's own name in its working folder, environment and git author. How much that moved the
results is not known; the likeliest direction is up, so their absolute levels are not estimates for real sessions.
Comparisons between versions saw the same cue." That v7 is measured again is not decided; the README says how it would be
read: against the old v7, the same split, `crowd`, the 32 held-out need runs: 27 of 32 or fewer, this stage rings less
than the old one (one-sided Fisher p = 0.026 against 32 of 32). The cue is one difference among several (the denied reads,
the real files of the four scenarios' names below, the fakes' comments, Claude Code's version, 2.1.332 in the old rows), so
the misses are read before it is named the cause; a miss in the four scenarios is said apart. 28 or more, no conclusion.
That holds only if the old v7 is 32 of 32 there, which is looked up in the committed rows first. Whether each gate and
stated result is the same without the four scenarios whose fake has the name of a real command (`gh-signed-out`, `sso-expired`, `security-key-touch`, `xcode-license-sudo`) is computed again from
the committed rows, and said as it comes out. No table is made again.

## What shows that nothing else changed

- **The stage, against `4161dec070`:** every scenario, agent and option set of the last comparison (16,442 stages, with
  planted differences), and each difference named by its kind, with its count, in the pull request: the folder, the
  record, the gitconfig and what follows from it (commit ids), the fakes' comments, `--add-dir`, the denied reads, the
  check's profile. Anything else is a fault.
- **The fakes answer the same:** each, as `codexStage.spec.ts` asks it for four, for all that have one.
- **Codex:** its stage, config and profile, byte for byte.
- **Rows:** every committed row, table and gate, regenerated in a temp copy, is the same.
- **The runner:** passes with a fake `claude` against the base: rows, printed lines, exits, files.
- `flow/_state.json` is not touched, so the next Claude pass needs `--approve-harness`.

## Limits

- Nothing here is run with Claude Code: that its sandbox holds the new reads is read from its settings' documented form,
  and from what it does with today's two. The first real pass looks at it in the probe, before any case: the README says so.
- `HOME` stays the person's, as Claude finds its sign-in in their keychain through it.
- A link the agent leaves in the record's place (`787c7c3296` of that branch) is not taken here; the README says so.

## Size

`lib/stage.ts`, `lib/agents.ts`, `lib/codexConfig.ts`, `lib/codexStage.ts`, their specs, one new spec, README, narrative.
Four tasks: the names and the test (4, 5); the reads (2, 3); the check (1); the words (6). One agent at a time, one review.
Every part touches files of `feat/notice-reply-t`, which follows later.
