# Quadratic whitespace patterns in recap and masking text paths (#4993)

Status: approved by the leader, 2026-12-09 09:27Z. Builder03.

This is a **security fix**: it changes the masking module (`cli/src/lib/secretMaskCut.ts`). It changes no masking
result; it makes masking and recap derivation run in linear time on long runs of whitespace, which they do on the
devices process's event loop.

## 1. Cause and evidence

`cli/src/cable/cableSession.spec.ts > hello capabilities > a key in the long text > a restored long text is masked
once` fails in its file's run on a loaded machine and passes alone (Builder01, #4899). It is **load acting on quadratic
product code**, not the order of cases, and no key leaks.

- On a quiet MacBook (arm64 Node 22.23.5, `main` 6bd578ced4), the whole file passed 3 times out of 3 (948 tests, about
  100 s each), and the describe block alone passed 15 times out of 15 under 10 busy loops.
- The test's stored answer is 8,192 B: "The answer.", about 8,150 newlines, then "Its last line a…". On it,
  `deriveLongRecap` takes about 438 ms and `maskFullText` about 110 ms. The hello restores it for each of the ring's
  3 agents (`pushRestores` → `fullField` → `deriveLongRecap`), so the first restore arrives after more than 1 s, the
  test's default `vi.waitFor` timeout, whenever the machine is busy.
- Before, in ms, for "The answer." + n newlines + "Its last line a…":

  | n | `deriveLongRecap` | `maskCut(…, { tail: true })` |
  |---|---|---|
  | 1,000 | 7.7 | 2.1 |
  | 2,000 | 25.8 | 6.7 |
  | 4,000 | 103 | 25.9 |
  | 8,000 | 418 | 103 |

  Each doubling quadruples the time. The same lengths of spaces or plain words take 0.0 to 0.3 ms.
- **Where:**
  - `cli/src/lib/deviceRecap.ts` `stripMarkdown` (lines 101, 103, 104 and 105): `^\s*\|.*\|\s*$`, `^\s*[-*+]\s+`,
    `^\s*\d+\.\s+` and `^\s*>\s?`, all with `gm`. `\s*` crosses newlines, so every line start of a blank run rescans
    the rest of the run.
  - `cli/src/lib/secretMaskCut.ts:37`: the tail cut `/\s*\S+$/` is unanchored at its start, so it retries from every
    position of a whitespace run before the last word.
- Neither changes what is masked or shown: the outputs are correct, only slow.

## 2. The fix

1. `stripMarkdown`: at each line start, `\s*` becomes "whitespace except line breaks", `[^\S\r\n\u2028\u2029]*`, and
   the table-row pattern's trailing `\s*$` becomes the same class followed by `$`. A blank line between markers is
   then left in place rather than eaten by the pattern. Every caller folds whitespace runs afterwards
   (`deriveLongRecap`, `deriveTurnBody` and `deriveTurnSummary` flatten `\s+` to one space, and `firstProseOpening`
   splits on `\n+`). The heading pattern `^\s{0,3}` is already bounded; it gets the same class, for consistency.
   (Leader, 09:51Z: plain `[ \t]*`, as first drafted, changed 2,984 of 20,000 generated texts, because indentation
   with a no-break space, U+3000, `\v`, `\f` or a BOM was no longer stripped.)
   - **On `\n` texts:** outputs are equal, with 0 differences on 20,000 generated texts.
   - **Accepted change (leader, 09:51Z), on other line breaks:** CR, U+2028 and U+2029 change with any linear fix of
     this kind.
     - **CRLF:** today the pattern eats the `\n`, so a headline keeps a raw `\r` and merges a label line into the next
       one (`'Results:\rThe price rose.'` derives `'The price rose.'`). After the fix, a CRLF answer derives exactly
       what its LF form derives (0 of 40,000 differ). A test that fails today pins it.
     - **Lone CR, U+2028 and U+2029:** the headline keeps the breaks of the white-space-only lines before a marker,
       where today one is left (`'Results:\r\r- The price rose.'` keeps both). The body or long text changes in 9 of
       40,000 generated texts, all where a fence meets a lone break: the fence leaves a `\n`, which today's pattern
       eats, so an inline code span runs across the lone break and keeps its `_` or `*`. After the fix the span ends at
       that `\n` and the body is the LF form's (`'Note x y done.'`, today `'Note x _y_ done.'`). Tests pin both.
     - No masking result changes. The PR body states both, with these counts.
2. `maskCut`'s tail cut: the last run is found by a linear scan from the end, with exactly the regex's semantics:
   - The cut takes the last run of non-space characters and the whitespace before it, but only when the text ends in
     a non-space character.
   - A text that ends in whitespace has no tail run, as today.
   - The head cut (`/^\S+\s*/`) is anchored, so it is linear already and stays as it is.
3. Outputs equal today's for every caller (for `stripMarkdown`, on `\n` texts; other line breaks as accepted in 2.1):
   - **`maskCut`:** `recapMask` (`maskFullText`, `maskRecapText`, `maskRecapLine`), `paneQuestionMask`, `commander`
     (lines 195, 1060), `cable/windowSelection.ts`, `cable/hosts/observed.ts` (139, 1894), `cloud/service.ts`, and
     `autonomous-device/stream.ts`.
   - **`stripMarkdown`'s derivations:** `cable/cableSession.ts`, `services/recaps.ts`, `lib/commander.ts`,
     `cloud/service.ts`, `cable/cableHost.ts` and `services/devices.ts` (`deriveAnswerCard`), and
     `services/fleetRouter.ts` (`extendShortRecap`). `lib/recapMask.ts` reads only their caps. Every one derives from
     masked text.

   Each keeps its spec green unchanged. A property test compares the old and new functions on generated texts: runs of
   spaces, tabs and newlines, markdown markers, keys cut at either end, and the ellipsis marker.

## 3. The same cause elsewhere (sweep)

Every regex literal containing `\s` was timed against 32 KB adversarial inputs: runs of newlines, spaces and mixed
whitespace, at the end of the text and before a word, and after `|` or `-`. The files swept are:
- the masking modules: `lib/secretMask.ts`, `secretMaskCut.ts`, `recapMask.ts`, `redactSecrets.ts`,
  `paneQuestionMask.ts`, `commander.ts`, `deviceRecap.ts` and the recap readers;
- every file under `cli/src/cable` and `cli/src/devices`;
- `cli/src/services/devices.ts`.

The script is not added to the repository; the PR body carries its output. Every literal over 20 ms:

| Pattern | Time at 32 KB | Decision |
|---|---|---|
| `deviceRecap.ts:101, 103, 104, 105` | about 1.8 s each | **Fixed** (2.1). |
| `secretMaskCut.ts:37` | about 1.8 s | **Fixed** (2.2). |
| `deviceRecap.ts` link pattern `!?\[([^\]]*)\]\([^)]*\)`, no `\s` (found by the final review, timing every `stripMarkdown` pattern on runs of its own markers) | 6.4 s at 64 KB of `[`, 1.6 s of `[a](`; 101 ms at 8 KB | **Fixed** (final review): a run that is no link is matched whole from its first `[` and kept, with the same outputs. |
| `cable/voiceDraft.ts:65`, `/\s*$/` on one part of a voice draft | about 1.8 s at 32 KB, which this path never sees | **Safe** (leader, 09:51Z): the regex only ever sees one part, at most 480 B (0.4 ms at most). A whole edit at the 20,000-character draft cap takes at most 2.6 ms today. |
| `deviceRecap.ts:89` (`clip`'s `[\s,;:–—-]+$`) | about 1.8 s at 32 KB | **Safe**: `clip` applies it to `head`, at most `max - 1` characters, and `max` is at most `LONG_RECAP_MAX_CHARS` 1,200, so at most about 3 ms. |
| `cable/hosts/linuxRaiseKwin.ts:25`, `linuxDesktop.ts:132` (`^\s*…$`, `m`) | about 1.8 s at 32 KB | **Safe**: each runs once per raise on the output of a local `dbus-send`/`gdbus` call, a few lines from the system. It is not text an agent or a person writes. Linux only. |

`secretMask.ts`, `redactSecrets.ts`, `paneQuestionMask.ts`, `recapMask.ts` and `commander.ts` have no pattern over
20 ms.

## 4. Numbers before and after

This runs on the devices process's event loop (AGENTS.md, code standard 4). The table above gives the before times.
The after times come from a prototype of 2.1 and 2.2, measured in a scratch script on the same machine:

| Input | `stripMarkdown`'s patterns, before → after | tail cut, before → after |
|---|---|---|
| 8 KB newline run | 443 ms → 0.2 ms | 111 ms → 0.2 ms |
| 64 KB newline run | (about 28 s, extrapolated) → 0.2 ms | (about 7 s, extrapolated) → 0.0 ms |

The PR measures the shipped code again at 8 KB and 64 KB, for `deriveLongRecap`, `maskFullText` and `maskCut`, and
records the numbers in its body.

## 5. Tests

1. **Red first**, one commit before the fix.
   - On a 64 KB run of newlines before the last word, `deriveLongRecap`, `maskFullText` and `maskCut(…, { tail: true })`
     each finish in under 200 ms. Today these take seconds, a gap of about 1000×, so the bound cannot flake under
     load.
   - The same on a run of spaces, kept as a guard (it is already fast for `deriveLongRecap`).
   - A CRLF answer derives what its LF form derives (2.1).
2. **Equality:** the property test of 2.3, plus every existing spec of the callers, unchanged. The property test is deterministic (leader's condition): a fixed seed and a bounded number of cases. A failure prints the input that broke it.
3. **The flaky case:** no change to its timeout. It passes because the restore becomes fast. Done when the whole
   `cableSession.spec.ts` passes 10 times in a row on macOS, and on CI's Linux.

## 6. Security

The PR title and body say it is a security fix in the masking module, with no change to any masking result. The final
review covers:
- every path that restores a long text: `pushRestores`, `summary` with and without the card's text, and
  `storedFullText`;
- every caller of `maskCut` and of `deriveLongRecap` and `stripMarkdown` listed in 2.3;
- the property test's coverage of keys cut at either end.

## Design (docs/feature-design-rules.md)

N/A: the change stores, syncs and exposes no data, and adds no field, record or reader. It makes existing functions
linear with the same outputs.

## Scope

The files are:
- `cli/src/lib/deviceRecap.ts` and `cli/src/lib/secretMaskCut.ts`;
- their specs, `cli/src/lib/recapMask.spec.ts`, and the property tests.

None is a core file or core spec (`cli/src/architecture.coreFiles.txt`, `architecture.coreSpecs.txt`), so no
`cli-core` receipt is needed.
