# Mask secrets before agent text reaches the dial

## Intent

An agent's text reaches the dial and the Harness Pro: a notice it rings, a permission ask showing the command it wants
to run, a form it asks the person to answer. Agents often carry keys in that text (`curl -H "Authorization: Bearer …"`,
`export OPENAI_API_KEY=sk-…`, pasted command output). A key shown on a device on the desk, kept in its drawer and sent
over the cable has left the agent's terminal. Every such text is masked before it leaves its producer: each match
becomes `[secret]`.

Started as a small item for `harness device notify` alone (PR #4775). The product reviewer asked for every case of the
same cause; the orchestrator scoped this branch to the paths below and the rest to its own item (Remainder).

## Goals

- `harness device notify`: the question and `--suggest` are masked before the line is composed (done in this branch).
  One stderr line says how many were masked.
- Permission asks of Claude Code and Codex: the one line `askedSummary` / `codexAskedSummary` produce (a Bash command's
  first line, a file path, an AskUserQuestion's first question) is masked before it is cut to its 200 bytes. No stderr
  line: a hook's output is the agent's.
- AskUserQuestion in a Harness pane: the questions and options the dial shows are masked; the person's answer goes back
  to the pane in the words the agent asked with.
- The Stripe key shape `(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}`.

## Non-goals and anti-goals

- Never refuse: a masked ask still rings and still answers.
- No mask in the core (cli/AGENTS.md "Protect the core"): every mask point here runs in the CLI, a hook, or the devices
  process.
- No change to the dial's firmware or its frames.
- Masking must not split a key: it always runs on the whole text, before any cut.

## How it works today (survey)

There is one sink: `CableSession.send` (`cli/src/cable/cableSession.ts:3162`), a component in the devices process.
Every JSON frame with agent text goes through it. It cannot be the mask point:

- it runs after every byte cut (in the CLI, the hooks, `cable/notices.ts`, `cable/needs.ts`, the recaps service, and
  `CableSession`'s own `whoIs`, `giveQuestion`, `clipUtf8`, `fullField`), so a key cut in half there no longer matches;
- the dial matches rows by their words (`cable/dialText.ts`), and a question's answer is read back against the words
  asked (`asAsked`): masking at the sink would leave the stored words and the shown words apart.

So each producer masks its own text before its own cut. The producers that put agent text on a dial:

| # | Producer | Read | Cut | This branch |
|---|---|---|---|---|
| 1 | `harness device notify` | `devices/notice.ts` | `composeNotice` | yes (done) |
| 2 | Claude Code permission asks | `deviceClaude/asked.ts` `askedSummary` | `askedLine` → `cutBytes` 200 B | yes |
| 3 | Codex asks | `deviceClaude/codexAsked.ts` → `askedLine` | the same | yes (through 2) |
| 4 | AskUserQuestion in a pane | `cable/questionInbox.ts` `set` (from `cableQuestionFor`, local and remote) | `summaryOnly` `noticeSummary`, 6500 B whole | yes |
| 5 | Recaps and summaries | `services/recaps.ts` `deriveTurnSummary`, `CableSession.fullField` | 180/250 chars, 1200 chars | remainder |
| 6 | Last answer of outside agents | `cable/hosts/lastAnswer.ts` → `deriveAnswerCard` | its own cut | remainder |
| 7 | Live text: reply, turn start, tool steps, terminal activity, errors | `services/devices.ts`, `cableHost.ts` `cableStepFor`, `core/cardText.ts` | `clipUtf8` 188 B, 120 code points, none | remainder |
| 8 | Session titles and agent names | `hook/notify.mjs` `observedTitle`, `whoIs` | 64 chars, 39 B | remainder |
| 9 | Voice transcripts, toasts, `clarify.result` | `CableSession` | `dialText` | remainder |
| 10 | The Wi-Fi device | `core/wifi.ts` → `services/wifi.ts` | its own | remainder; never through `send` |

## Design

1. **One masker.** `cli/src/lib/secretMask.ts` `maskSecrets(text) → { text, count }`, pure, no imports, already in this
   branch, gains the Stripe shape (with its true-positive and false-positive cases).
2. **Asks (2, 3).** `askedLine(shown, tool)` masks `shown` before `oneLine` and `cutBytes`: both engines' asks and every
   tool's line pass through it. Nothing is printed.
3. **AskUserQuestion (4).** `QuestionInbox.set` keeps the questions as asked and builds the questions it shows from a
   masked copy (each `q`, each option, each `key`), before `summaryOnly` cuts a large one. Answers go back in the words
   asked, by position:
   - the reviewed path (`submit`) picks options by their index (`masks`), so it reads the chosen indices against the
     questions as asked and sends those to the pane (`ReviewedAnswer.questions` and `selections` as asked);
   - the older `answer` path (`asAsked`) matches the dial's words against each asked word as the dial reads it, which is
     now `dialReads(maskSecrets(word).text)`; two asked words that read the same once masked are refused, as two
     options in the same words are today.
   - A draft (words the person typed or spoke) is sent as typed.

   Details (builder's calls, from the builder check):
   - The inbox entry keeps both forms. Everything drawn on a dial (the `question` and `question.state` frames, the
     drawer, `resendQuestions`) reads the shown form; `open()` hands a sibling dial the questions as asked
     (`cableFleet.ts` `owedQuestions`), and that dial's own `set` masks them again, so its answers also go back as
     asked.
   - The pane question's Needs row (`services/devices.ts` `paneAsked`, `needs.pane(…, noticeSummary(q))`) is built from
     the masked first question, so the row and the question read the same.
   - The window's unread row of a pane question (desktop `app_unread`) carries that question's own words, and the
     drawer shows it in place of the inbox's row: masked whole as it arrives (`cable/cableHost.ts` `setUnread`), before
     the drawer cuts it. The devices' own rows (`noticeRows`) are not masked again.
   - Only pane questions are masked in `set`. A notice card (its id `SHOWN_ONLY_PREFIX`) was masked by
     `harness device notify` before it was cut; masking its cut line again could change it and leave its drawer row
     (`cable/notices.ts`) and its question apart.
   - **Codex ask dedupe: kept on the masked line, no core change** (harness-po). The observed source rings a Codex ask once per tool and line in a session
     (`cable/hosts/observed.ts` `codexAskedBefore`). Two asks that differ only in a key mask to the same line, so the
     second rings no dial, as two asks in the same words do today; the ask still waits in the agent's app. Keeping them
     apart would need a new field on the hook body, which the core checks (`core/observedHook.ts` `parseObservedHook`),
     and no hash of the unmasked line goes through the core. One cause, two known cases: the dedupe key is the cut
     summary, so asks that differ only in a key, and asks that differ only past the summary's 200 bytes (true before
     this branch), each ring once. Fixing it needs a component-side key, which goes with the remainder item.
4. **No core change.** `questionInbox.ts` is reached from the core by type alone; `secretMask.ts` must not enter
   `architecture.coreFiles.txt`.

## Tests (red first)

- `asked.spec.ts`: a Bash command with `Authorization: Bearer <token>`, an `export OPENAI_API_KEY=sk-…` command, and an
  AskUserQuestion whose first question holds a key: the posted summary holds `[secret]` and no key. The same for Codex
  (`codexAsked.spec.ts`). The mask runs on the raw `shown`, before `oneLine`. A key that the 200-byte cut would split is
  masked whole. A Bash command whose first line opens a PEM private key (`askedSummary` keeps only that line, so the
  mask sees the BEGIN line alone and matches to the end) is masked.
- `questionInbox.spec.ts` / `cableSession.spec.ts`: a question and an option holding a key are shown masked (`read`,
  `open`, the `question` and `question.state` frames); a reviewed answer picking that option sends the option as asked;
  an `answer` naming the masked words is read back as asked; two options masking to the same words are refused; a
  sibling dial handed the question answers it in the words asked, and no frame sent to it holds the key; the pane
question's Needs row is masked.
- `secretMask.spec.ts`: Stripe live/test secret and restricted keys masked; ordinary `sk_` and `rk_` words pass.

## Remainder (its own full item)

Producers 5 to 10, a safety fix to start right after this one, 7 (tool steps: `cableStepFor` shows a Bash command as an
ask does) and 6 (an outside agent's last answer, often pasted output) first (harness-po). Direction from the
orchestrator: mask in the devices service before its cuts, never in the core. It also takes the Codex ask dedupe's
component-side key (Design 3).
The recaps' first cut is in the recaps service (edge process), and the Wi-Fi device's path runs through `core/wifi.ts`,
so that item needs its own look at where each mask can sit outside the core.

## Approaches

- **Mask at the sink (`CableSession.send`)**: one place, but after the cuts and against the stored words; rejected
  (above).
- **Mask in each producer before its cut (chosen)**: several small points, each next to the cut it protects.
- **Mask at the core's tee (`core/main.ts` `onOutboundCommander`)**: in the core, sees only Harness cards and pane
  questions, and after the cuts; rejected.

## Left to the builder

The exact test files for the ask paths, and whether `asAsked`'s masked reading lives in `dialReads` or beside it.
