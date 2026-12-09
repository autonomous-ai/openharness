# Linear whitespace runs in recap and masking text (#4993) Implementation Plan

> **For agentic workers:** execute with [docs/joining.md](../joining.md) phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** `stripMarkdown` (`cli/src/lib/deviceRecap.ts`) and `maskCut`'s tail cut (`cli/src/lib/secretMaskCut.ts`) run
in linear time on long runs of white space, so `cableSession.spec.ts > … > a restored long text is masked once` no
longer times out on a busy machine. Every masking result stays the same, and so does every recap output for text with
`\n` line breaks. A CRLF answer derives what its LF form derives. A lone CR, U+2028 or U+2029 keeps the breaks of the
blank lines before a marker in the headline (the leader accepted this at 09:51Z).

**Architecture:** `stripMarkdown`'s five line-start patterns match only the line's own indent,
`[^\S\r\n\u2028\u2029]` (white space except line breaks), instead of `\s*`. `\s*` crossed line breaks and rescanned
a blank run from each of its line starts.
`maskCut` finds its tail run with one backward scan instead of `/\s*\S+$/`, which retried from every position of the
run before the last word. Each spec keeps a frozen copy of today's functions and compares them with the new ones on a
seeded, bounded corpus.

**Tech Stack:** TypeScript, vitest 4.1.10, arm64 Node 22.23.5 on the Mac. No new dependency.

**Spec:** [docs/plans/2026-12-09-cablesession-masked-flake-design.md](2026-12-09-cablesession-masked-flake-design.md)
(approved 09:27Z; the leader's answers of 09:51Z are in its 2.1, 3, 4, 5 and Scope).
**Base:** `main` 6bd578ced4, branch `fix/4993-cablesession-masked-flake`.

## What the planner checked

Measured on this Mac with throwaway scripts against 6bd578ced4 (not committed).

**`maskCut`'s tail, `/\s*\S+$/`.** It has no flags, so `$` matches only at the end of the text (not before a final
`\n`), and it works on UTF-16 code units. Once the cutter's `…` is put aside and the text masked:
- If the text (`rest`) is empty or its last code unit is white space, nothing matches and nothing is cut. Examples:
  `'done. '`, `'a\u3000'`, `'a\u2028'`, `'a\ufeff'` and `' '` stay as they are.
- Otherwise, let `k` be where the last run of non-white-space code units starts. The match starts at `j`, the start of
  the white-space run that ends at `k` (`j = k` when `k = 0`). It is the leftmost match: a start in an earlier run
  fails at `$`. The callback gets `rest.slice(j)`, the last word with all the white space before it. When the text has
  no white space except at its start, that is the whole text: `'  abc'` and `'abc'` become `''`.
- `TAIL_MASKED` then keeps or drops that run, as today.
- JS `\s` is 25 code units: U+0009–U+000D, U+0020, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F,
  U+3000 and U+FEFF. That is exactly the set `String.prototype.trim` removes (0 disagreements over all 65,536 code
  units). U+0085, U+180E and U+200B are not white space: `'a\u200bb'` is one run and becomes `''`, and `'a \u0085b'`
  becomes `'a'`.
- No white space is outside the BMP, so every surrogate (paired or lone) is `\S`. A scan by code unit therefore matches
  the regex exactly and never splits a pair: `'use 😀'` and `'use \ud83d'` both become `'use'`.
- A backward scan implementing this matched the regex on 50,000 generated texts (every white-space code unit, keys,
  masks, surrogates), raw and masked: 0 differences.

**`stripMarkdown`: who sees a different intermediate.** `stripMarkdown` is private to the module. All four derivations
read its new output: `deriveTurnSummary` (its `stripped`, its `body`, and `deriveTurnBody`), `deriveTurnBody`,
`deriveAnswerCard` (`stripped`, `flat` and `deriveTurnBody`) and `deriveLongRecap`. `extendShortRecap` reads it only
through `deriveTurnSummary`.

What differs:
- Before a marker line, `^\s*` started at the first line start of the blank run and removed the whole-white-space lines
  with the marker. The new pattern starts on the marker's own line and leaves those lines in place.
- After a table row, `\s*$` removed the blank lines up to the last line break; `…$` with the indent class leaves them.
- Every line with content, and every non-white-space character, stays identical (for `\n` line breaks). The line break
  that ends the line before is never touched: a match starts at a line start, and the fixed trailing parts (`\s+`,
  `\s*` and `\s?` after each marker) are unchanged.

Why the final outputs are equal:
- The flat outputs (`deriveTurnBody`, `deriveLongRecap`, `deriveTurnSummary`'s body and `deriveAnswerCard`'s `flat`)
  fold `\s+` to one space after `stripMarkdown`, so an extra white-space-only line disappears into the break beside it.
  `deriveLongRecap` first removes controls, `\v` among them; whatever is left is still white space.
- The headlines (`firstProseOpening`) split on `\n+` and trim each piece. A white-space-only line gives an empty piece,
  which is skipped (shorter than 3 and not a bare acknowledgment).
- So the same markers are matched. Old `^\s*M` at a line start matches iff the first non-white-space code unit after it
  starts `M`, which is the marker on its own line, and the new pattern matches that marker from its line start. The
  heading's `{0,3}` counts at most the same indent, so the bound holds too.

Measured on 40,000 generated texts:
- With the class `[^\S\r\n\u2028\u2029]` (white space other than a line break): 0 differences for every text whose
  line breaks are `\n`, with every other white-space character in the alphabet. And 0 differences between the CRLF
  form of such a text and today's output for its LF form.
- With `[ \t]`, the spec's first draft (dropped by the leader at 09:51Z): 2,984 of 20,000 differ. The cause is a marker
  indented with any other white space: no-break space, U+3000 (CJK answers), `\v`, `\f`, a BOM at the start, or a
  table row ending in one of them. Today the marker is stripped; with `[ \t]` the dial shows `- item one`.
- With CR, U+2028 or U+2029 line breaks, any fix that stops crossing line breaks differs from today (accepted, spec
  2.1). Today `^\s*` starts between the `\r` and `\n` of a CRLF and eats the `\n`, so `firstProseOpening` sees the label
  line and the next line as one line. `deriveTurnSummary('Results:\r\n- The price rose.')` gives the headline
  `'Results:\rThe price rose.'` today and `'The price rose.'` after, which is today's headline for the LF form. Of a
  generated corpus, 302 of 2,000 CRLF texts differ from their LF form today and 0 after.
- A lone `\r`, U+2028 or U+2029 keeps the extra break in the headline (1,404 of 40,000), and in 9 of 40,000 the body
  or long text differs as well. `'Results:' + sep + sep + '- The price rose.'` gives the headline
  `'Results:' + sep + sep + 'The price rose.'` after the fix, where today it has one `sep`; its body and long text stay
  `'Results: The price rose.'`. The 9 flat cases do have a small form (found by the final review): a fence leaves a
  `\n` beside the lone break, today's pattern eats it, and an inline code span runs across the lone break and keeps
  its `_`. After the fix the span ends at that `\n`, as in the LF form; a test pins it with a fence of five lines.

**Before, in ms** (quiet Mac). The input is `'The answer.' + run + 'Its last line a…'`.

| Run | `deriveLongRecap` | `deriveTurnSummary` | `maskCut(…, { tail: true })` |
|---|---|---|---|
| 8 KB newlines | 437 | 878 | 110 |
| 8 KB spaces | 0.1 | 0.1 | 109 |
| 16 KB newlines (CRLF the same) | 1,756 | 3,558 | 471 |
| 16 KB spaces | 0.2 | 0.2 | 444 |

At 64 KB that is about 28 s, 57 s and 7 s. Spaces on one line are fast in `stripMarkdown` today, because its patterns
rescan only across line breaks. The spec's 64 KB spaces case for `deriveLongRecap` is therefore a guard that passes
before the fix, not a red test. A prototype of this plan's fix at 64 KB took 2.2 ms (`deriveLongRecap`, newlines),
3.9 ms (`deriveTurnSummary`) and 0.6 ms (`maskCut`).

**`voiceDraft.ts:65` is Safe and does not change** (spec 3, leader 09:51Z). `/\s*$/` runs on `old`, one part of the
draft, which `spans` caps at `PART_BYTES` 480 bytes, and `valid` caps the whole draft at `MAX_TEXT` 20,000 characters.
The regex costs at most 0.4 ms (480 characters). A whole `edit` at the 20,000-character cap takes at most 2.6 ms today,
on every shape tried. The PR body's sweep table lists it as **Safe** with that reason.

**No equality task of its own.** Each property test lives in the spec of the module it guards, so the two
implementers prove equality before their green commit, and Task 1 and Task 2 share no file.

## Global Constraints

- No new dependency. The property tests use a seeded PRNG (mulberry32, about 6 lines) written in the spec. Each of the
  two specs keeps its own copy, as these specs already repeat `fake` and `KEY`, so Task 1 and Task 2 share no file.
- The property tests are deterministic:
  - seed `4993`, 2,000 texts per corpus;
  - no `Math.random`, no clock and no environment in the generator;
  - a failure's message names the input, with every code unit outside printable ASCII written `\uXXXX`. The failing
    case is then readable even when it is invisible white space.
- The frozen copies:
  - are today's code from 6bd578ced4, inside the spec, in an IIFE so the code lines stay verbatim (`export` dropped;
    comments may go);
  - are never exported;
  - carry a comment saying they are #4993's oracle, to be removed only with the property test.
- No masking result changes for any input (`maskCut`). Recap outputs stay the same for every text with `\n` line
  breaks. A CRLF text derives as its LF form. A lone CR, U+2028 or U+2029 keeps the breaks of the blank lines before a
  marker in the headline (spec 2.1; 9 of 40,000 generated texts change their body or long text, where a fence meets the
  lone break). The PR body states both, with these counts.
- `stripMarkdown`'s line-start class is `[^\S\r\n\u2028\u2029]`, white space except line breaks (spec 2.1), never
  `[ \t]`.
- The timing bound is 200 ms on runs of 64 KB (`64 * 1024` characters), and each timing test asserts the output too.
- White-space characters are written as escapes (`'\u00a0'`, `'\u2028'`), never pasted. A literal U+2028 or U+2029 in
  a regex literal is a syntax error, and the others are invisible in review.
- The scan's white-space test is `/\s/.test(c)` on one code unit, the regex's own set, with no `g` or `y` flag: a
  stateful `lastIndex` would skip characters.
- Only the files a task names change. `cableSession.spec.ts` does not change. No core file is touched
  (`cli/src/architecture.coreFiles.txt` and `architecture.coreSpecs.txt` list none of these), and no spec is added or
  moved, so `architecture.coreSpecs.txt` is not regenerated.
- Comments say why, naming #4993 and the measurement.
- Commands run from `cli/` with `PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH` (the Mac's `/usr/local` node is
  v20).
- Every commit carries the `Harness-Agent` trailer from the implementer's brief. The red test commit goes first, alone.
- Pure TypeScript, every platform: macOS locally, and Linux through PR CI.

## Review Focus

1. A marker indented with white space other than a space or tab (no-break space, U+3000 in CJK answers, `\v`, `\f`,
   a BOM at the start), or a table row ending in one: stripped, as today. Test: Task 1 (b), pinned cases and the LF
   corpus.
2. An answer with CRLF line breaks (an engine on Windows, pasted tool output): today the headline keeps a raw `\r` and
   merges a label into the next line; after the fix, it is the LF form's output. With a lone CR, U+2028 or U+2029, the
   headline keeps the breaks of the blank lines before a marker, and the body stays unless a fence meets the lone
   break (then it is the LF form's). Test: Task 1 (b), the CRLF and lone-break cases.
3. A text cut at its tail that ends in any white space (no-break space, U+3000, U+2028, BOM), or is empty: nothing is
   dropped. Test: Task 2 (c).
4. A last run that is an emoji, half a surrogate pair, or holds U+0085, U+180E or U+200B (not white space in JS):
   dropped whole, as today. Test: Task 2 (c), pinned cases and the corpus.
5. A whole masked key with punctuation after a 64 KB run (`[secret].`): kept, and fast. Test: Task 2 (a).

---

### Task 1: `stripMarkdown`'s line starts stay on their line

**Files:**
- Modify: `cli/src/lib/deviceRecap.ts:98-105` (`stripMarkdown`'s five line-start patterns, and a comment above them)
- Test: `cli/src/lib/deviceRecap.spec.ts`

**Interfaces:** none new. `stripMarkdown` stays private, and no exported signature changes.

**Depends on:** none. **Effort:** xhigh.

- [ ] **Step 1: Write the failing tests** in `deviceRecap.spec.ts`.
  - **(a)** `describe('whitespace runs (#4993)')`,
    `it.each([['newlines', '\n'], ['spaces', ' ']])('derives the long text of a 64 KB run of %s before the last word in under 200 ms')`.
    The text is `'The answer.' + ws.repeat(64 * 1024) + 'Its last line a…'`. Time `deriveLongRecap(text)` with
    `performance.now()`, and expect less than 200 ms and the result `'The answer. Its last line a…'`.
  - **(b)** `describe('derivations against their code at 6bd578ced4 (#4993)')`, with these helpers:
    - `base`: an IIFE holding lines 3–160 of `git show 6bd578ced4:cli/src/lib/deviceRecap.ts`, from `RECAP_MAX_CHARS`
      through `BARE_ACKNOWLEDGMENT`. It returns `{ deriveTurnSummary, deriveTurnBody, deriveAnswerCard,
      deriveLongRecap }`. `extendShortRecap` is left out: it is `deriveTurnSummary` plus a prefix check.
    - `seededRandom(seed: number): () => number` (mulberry32) and `show(text: string): string` (the escapes above).
    - `recapTexts(rand, count)`. Each text is long (200–499 pieces) one time in ten, and otherwise 1–40 pieces. Each
      piece is:
      - 45%: a white-space run, 20–59 characters for 5% of runs and 1–4 otherwise. Its characters come from `'\n'`
        (listed three times, so blank lines are common), `' '`, `'\t'`, `'\v'`, `'\f'`, `'\u00a0'`, `'\u1680'`,
        `'\u2000'`, `'\u200a'`, `'\u202f'`, `'\u205f'`, `'\u3000'` and `'\ufeff'`: every JS white space but the line
        breaks `\r`, U+2028 and U+2029.
      - 25%: a marker: `#`, `##`, `######`, `#######`, `-`, `*`, `+`, `>`, `1.`, `12.`, `|`, `| a | b |`, a fence of
        three backticks, one backtick, `**`, `__`, `_` or `~~`.
      - 30%: a word: `word`, `x`, `Done.`, `Yes.`, `Kết quả:`, `Here is what I found:`, `a_b`, `MAX_SIZE`, `😀`,
        `'\ud800'`, `'\x01'`, `…`, `[label](https://example.com)`, `![img](u)`,
        `ThisIsAVeryLongUnbrokenToken/path/to/file.ts`, or
        `The update is installed and every check passes on all three platforms today.`.
    - `derived(m, t)` returns `[m.deriveTurnSummary(t), m.deriveTurnBody(t), card && [card.recap, card.text],
      m.deriveLongRecap(t)]`, with `card = m.deriveAnswerCard(t)`. The card's `fullText` is the raw answer by design.

    And these cases:
    - `it('keeps the outputs of a marker indented by white space other than a line break')`. For
      `'Intro line here.\n\u00a0- item one'`, `'Intro line here.\n\u3000- item one'`,
      `'Intro line here.\n\v- item one'`, `'\ufeff# Heading\nBody text is here.'` and
      `'Before.\n| a | b |\u00a0\nAfter.'`: all four derivations equal `base`'s, and `deriveTurnBody` gives
      `'Intro line here. item one'` (the first three), `'Heading Body text is here.'` and `'Before. After.'`.
    - `it('derives an answer with CRLF line breaks as its LF form')`:
      `deriveTurnSummary('Results:\r\n- The price rose.')` is `'The price rose.\n\nResults: The price rose.'`.
    - `it.each([['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']])('keeps one extra %s break before a marker in the headline, and the body as today')`.
      For `t = 'Results:' + sep + sep + '- The price rose.'`, with `show(t)` as each assertion's message:
      `deriveTurnSummary(t)` is `'Results:' + sep + sep + 'The price rose.\n\nResults: The price rose.'` (`base`
      gives one `sep`); `deriveTurnBody(t)` and `deriveLongRecap(t)` are `'Results: The price rose.'` and equal
      `base`'s.
    - `it('matches its code at 6bd578ced4 on 2,000 generated texts with LF line breaks')`. For each text,
      ``expect([deriveTurnSummary(t), deriveTurnBody(t), deriveAnswerCard(t), deriveLongRecap(t)], `input ${show(t)}`)``
      `.toEqual` the same four from `base`, the whole card included. Then the corpus's floors: at least 20 texts whose
      `base.deriveLongRecap` is longer than 1,000 characters, and at least 20 whose `base.deriveTurnSummary` is
      `null`. When a floor fails, change the share of long texts, never the floor. The planner's prototype gave 63 and
      70.
    - `it('derives the CRLF form of 2,000 generated texts as their LF form')`. Take the same corpus, from a fresh
      `seededRandom(4993)`, and for `crlf = t.replaceAll('\n', '\r\n')` expect `derived(current, crlf)` to equal
      `derived(base, t)`.
- [ ] **Step 2: Run them and watch them fail.**
  `PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH npx vitest run src/lib/deviceRecap.spec.ts`.
  - Expected to fail: (a) newlines, taking about 28 s; vitest may report its 30 s timeout instead of the bound, and
    either is the slowness. Also both CRLF cases: the pinned one shows today's `'Results:\rThe price rose.…'`, and the
    corpus prints its first input. Also the three lone-break cases: today's headline has one `sep`.
  - Expected to pass: (a) spaces (a guard), the indented-marker case and the LF corpus (`base` against itself today).
  - Commit the tests alone.
- [ ] **Step 3: Implement** in `stripMarkdown`.
  - Each line-start `\s*` (table row, bullet, ordered list, block quote) becomes `[^\S\r\n\u2028\u2029]*`, and the
    heading's `\s{0,3}` becomes `[^\S\r\n\u2028\u2029]{0,3}`.
  - The table row's trailing `\s*$` becomes `[^\S\r\n\u2028\u2029]*$`.
  - The fence, the `\s+`, `\s*` and `\s?` after each marker, and everything below stay as they are.
  - The comment above says why: `\s` crossed line breaks, so each line start of a blank run rescanned the rest of it.
    That took 437 ms on the 8 KB answer of #4993 and was quadratic. The class is white space other than a line break,
    the line's own indent. A blank line left beside a marker is folded by every derivation: `\s+` in the flat outputs,
    and the `\n+` split in `firstProseOpening`.
- [ ] **Step 4: Run them and watch them pass.** The same command: all pass, (a) newlines in a few ms.
- [ ] **Step 5: Check that the test has teeth** (nothing committed). Swap the class for `[ \t]` (the spec's first
  draft): the
  indented-marker case and the LF corpus must fail, each naming an input. The planner's prototype had 637 of 2,000 texts
  differ. Restore the class and say in the report what failed.
- [ ] **Step 6: Commit** the code.

### Task 2: `maskCut`'s tail run found by one backward scan

**Files:**
- Modify: `cli/src/lib/secretMaskCut.ts:37`, and a private `tailRunStart` above `maskCut`
- Test: `cli/src/lib/secretMaskCut.spec.ts`, `cli/src/lib/recapMask.spec.ts`

**Interfaces:** nothing exported. Private in `secretMaskCut.ts`: `function tailRunStart(text: string): number`, the
index where the last run of non-white-space code units starts, with the white space before it. It returns `-1` when
`text` is empty or ends in white space.

**Depends on:** none. **Effort:** xhigh. This is the masking module, and the PR says it is a security fix.

- [ ] **Step 1: Write the failing tests.**
  - **(a)** In `secretMaskCut.spec.ts`, `describe('maskCut on whitespace runs (#4993)')`. Here `run` is the case's
    character repeated `64 * 1024` times:
    - `it.each([['newlines', '\n'], ['spaces', ' ']])('cuts the tail after a 64 KB run of %s before the last word in under 200 ms')`.
      `maskCut('The answer.' + run + 'Its last line a…', { tail: true })` equals
      `{ text: 'The answer.' + run + 'Its last line…', count: 0 }`, in under 200 ms.
    - `it('keeps a whole masked key after a 64 KB run, in under 200 ms')`.
      `maskCut('use' + ' '.repeat(64 * 1024) + KEY + '.', { tail: true })` equals
      `{ text: 'use' + run + '[secret].', count: 1 }`, in under 200 ms.
  - **(b)** In `recapMask.spec.ts`,
    `it.each([['newlines', '\n'], ['spaces', ' ']])('a full text after a 64 KB run of %s is masked in under 200 ms')`.
    `maskFullText('The answer.' + run + 'Its last line a…')` is `'The answer.' + run + 'Its last line…'`.
  - **(c)** In `secretMaskCut.spec.ts`, `describe('maskCut against its code at 6bd578ced4 (#4993)')`, with these
    helpers:
    - `base`: an IIFE holding lines 11–39 of `git show 6bd578ced4:cli/src/lib/secretMaskCut.ts`, from `ELLIPSIS`
      through `maskCut`, returning `{ maskCut }`. It uses the spec's existing `maskSecrets` import.
    - `seededRandom` and `show`, as in Task 1, in this spec's own copy.
    - `maskTexts(rand, count)`. Each text starts with `…` one time in five and ends with `…` 30% of the time. In
      between are 0–13 pieces:
      - 45%: a white-space run, 20–59 characters for 5% of runs and 1–3 otherwise. Its characters are all 25 JS
        white-space code units, `\r`, U+2028, U+2029 and U+FEFF included.
      - Otherwise one of: `a`, `word`, `.`, `,`, `"`, a backtick, `KEY`, `KEY.slice(0, 7)` (a key cut at its end),
        `KEY.slice(-7)` (cut at its start), `BEARER`, `[secret]`, `[secret].`, `"[secret]",`, `…`, `😀`, `'\ud83d'`,
        `'\ude00'`, `'\u0085'`, `'\u180e'`, `'\u200b'`, `fake('-----BEGIN ', 'PRIVATE KEY-----')`, `END` or
        `AbC123+/xyz`.

    And these cases:
    - `it('drops nothing from a text ending in any white space')`. `''`, `' '`, `'done. '`, `'done.\u00a0'`,
      `'a\u3000'`, `'a\u2028'` and `'a\ufeff'` come back unchanged with `{ tail: true }`, as `base` gives.
    - `it('drops the last run by code unit, as the regex did')`. `'use 😀'`, `'use \ud83d'` and `'use \ude00'` give
      `'use'`; `'a\u200bb'`, `'  abc'` and `'abc'` give `''`; `'a \u0085b'` gives `'a'`. Each equals `base`'s.
    - `it('matches its code at 6bd578ced4 on 2,000 generated texts, cut at the head, the tail, both and neither')`.
      For each text and each of `{}`, `{ head: true }`, `{ tail: true }` and `{ head: true, tail: true }`,
      ``expect(maskCut(t, cut), `${JSON.stringify(cut)} ${show(t)}`).toEqual(base.maskCut(t, cut))``. Then the floors,
      computed from `base`: at least 100 tail cuts that drop a run (the text is shorter than the same call without
      `tail`), at least 50 tail cuts whose text ends in a kept mask, and at least 100 calls with `count > 0`. The
      planner's prototype, counting much the same way, gave about 1,800, 800 and 2,750.
- [ ] **Step 2: Run them and watch them fail.**
  `PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH npx vitest run src/lib/secretMaskCut.spec.ts src/lib/recapMask.spec.ts`.
  - Expected to fail: the five timing cases of (a) and (b), about 7 s each.
  - Expected to pass: (c).
  - Commit the tests alone.
- [ ] **Step 3: Implement `tailRunStart`** with the semantics above:
  - `-1` when the text is empty or its last code unit is white space;
  - otherwise step back over the non-white-space code units, then over the white space before them, and return that
    index.

  Line 37 becomes
  `if (cut.tail) { const start = tailRunStart(rest); if (start >= 0 && !TAIL_MASKED.test(rest.slice(start))) rest = rest.slice(0, start) }`.
  The head cut (`/^\S+\s*/`, anchored, so already linear) stays. The comment says why: the unanchored
  `/\s*\S+$/` retried from every position of a run before the last word, 103 ms at 8,000 newlines and quadratic
  (#4993); this scan is the same cut in one pass.
- [ ] **Step 4: Run them and watch them pass.** The same command: all pass.
- [ ] **Step 5: Check that the test has teeth** (nothing committed). Make the scan count only `' '` and `'\n'` as
  white space: the corpus must fail, naming an input. The planner's prototype had 1,984 of 8,000 calls differ. Restore
  the scan and say in the report what failed.
- [ ] **Step 6: Commit** the code.

## Verification

All commands run from `cli/` with `PATH=$HOME/.nvm/versions/node/v22.23.5/bin:$PATH`.

**V1. The touched specs and `cableSession.spec.ts`, on the final head:**
`npx vitest run src/lib/deviceRecap.spec.ts src/lib/secretMaskCut.spec.ts src/lib/recapMask.spec.ts src/cable/cableSession.spec.ts`.
All pass; at 6bd578ced4 the three small specs pass 41 tests. The callers' specs from spec 2.3 run unchanged in PR CI's Linux unit job and are not run again locally:
`cable/windowSelection`, `cable/hosts/observed`, `lib/commander`, `cloud/service`, `lib/autonomous-device/stream`,
`lib/paneQuestionMask`, `services/recaps`, `cable/cableHost`, `services/devices` and `services/fleetRouter`.

**V2. The flaky case, on macOS.** Run the whole `cableSession.spec.ts` 10 times in a row on the final head:
`npx vitest run src/cable/cableSession.spec.ts`, ten consecutive runs, stopping at the first failure. Each run is
about 100 s and 948 tests. Run it in a Mac slot the PM grants, with no dial eval or e2e running. Record each run's
count and duration; it is done at 10 of 10. The case's timeout is not changed. On Linux, the PR's automatic CI run
covers it: the CLI unit job runs the file once.

**V3. Typecheck:** `npm run typecheck`, which runs tsc over src, e2e, evals and scripts with an 8 GB heap: 0 errors.
The CLI has no lint script (`cli/package.json`), so there is no lint step.

**V4. The numbers for the PR body,** from a throwaway `.mts` script in the scratchpad (not committed), run as
`npx tsx <script> <checkout root>`.
- Inputs: `'The answer.' + run + 'Its last line a…'`, where the run is newlines or spaces and the text is 8 KB (8,192
  characters) or 64 KB (65,536).
- Rows (spec 4): `deriveLongRecap`, `maskFullText` and `maskCut(…, { tail: true })`.
- Before: at 6bd578ced4, in a detached worktree (`git -C <main checkout> worktree add --detach <scratch>/base-4993
  6bd578ced4`, with `cli/node_modules` cloned by `cp -c -R`). Take one call each at 64 KB (about 28 s for
  `deriveLongRecap`) and the median of 3 at 8 KB. Then remove the worktree by its exact path.
- After: on the final head, the median of 5 after one warm-up.
- Say how loaded the machine was. The planner's before numbers are in the table above.

**What PR CI does not run** ([the list](../validation-and-release.md#what-pr-ci-does-not-run)):
- **CLI per-file coverage gates:** none. No file is in a gate's area or in the core lists.
- **CLI serial, PTY and login-shell specs:** none. Neither file is serial code.
- **The full CLI end-to-end suite:** none. No user-facing flow changes; the outputs are equal except the accepted
  line-break cases, which Task 1's unit tests pin.
- **The rest:** none; no area is touched.

**Local gates:**
`python3 scripts/local-checks.py --list cli/src/lib/deviceRecap.ts cli/src/lib/deviceRecap.spec.ts cli/src/lib/secretMaskCut.ts cli/src/lib/secretMaskCut.spec.ts cli/src/lib/recapMask.spec.ts docs/plans/2026-12-09-cablesession-masked-flake-design.md docs/plans/2026-12-09-cablesession-masked-flake-plan.md`
printed `{}` at 6bd578ced4 (rechecked without the voiceDraft paths). For comparison, `cli/src/core/main.ts` prints
`cli-core`. So there is no `cli-core` receipt.

**For the PR body (spec 3, 2.1 and 6):** it says this is a security fix in the masking module with no change to any
masking result; it states the accepted line-break changes with their counts (CRLF derives as LF, 0 of 40,000 differ;
a lone CR, U+2028 or U+2029 keeps the breaks of the blank lines before a marker in the headline, and 9 of 40,000
change their body or long text, where a fence meets the lone break, to the LF form's); it carries V4's
numbers and the sweep table of spec 3, where `cable/voiceDraft.ts:65` is **Safe** (one part of at most `PART_BYTES`
480 B, at most 0.4 ms; a whole edit at the 20,000-character cap at most 2.6 ms).

**For the final review (spec 6):**
- Every path that restores a long text takes `deriveLongRecap(maskFullText(…))`: `pushRestores`, `summary` with and
  without the card's text, and `storedFullText`. An agent outside Harness is the one exception: its full text is its
  last answer as `cutAnswer` (observed.ts) masked it, with `maskSecrets` or `maskCut`. The equality of both functions
  covers those paths, and V2 runs them.
- Every caller of `maskCut` and of the derivations is listed in spec 2.3.

No backend, account or production system is involved.
