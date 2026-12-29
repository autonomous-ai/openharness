# Waiting cards: answered or not, and how fast

2026-12-01. Status: approved by the maintainer (2026-12-01), "Counts this replaces" included. Written against `322d36e0ce`.

## Intent

The maintainer wants to know whether people answer a waiting card (`harness device notify --waiting`), within which
times, and for which kind of agent. Today's counts cannot say it: `dial_notice_waiting` counts asks, shown or not;
`dial_notice_answered_10m` joins every kind of card and stops at 10 minutes; `dial_wait_*` joins cards with permission
prompts and questions, and loses its waits at a restart or an unplug.

**Goals:** for each waiting card shown, one outcome, its time when answered, and the kind of agent.
**Non-goals:** where the person answered (dial or app); proceeding and plain cards; the past, which cannot be counted.
**Anti-goals:** an agent that forgets `--done` read as a person who did not answer; a card closed with no word of the
person read as an answer; a guess where Harness cannot know.

## Approaches

- **A. The agent's close alone.** Simplest. A forgotten `--done` looks like no answer.
- **B. The person's first prompt after the card.** Needs nothing of the agent, but the first prompt is often about
  something else, and in a Harness pane nobody knows who typed.
- **C. Both: the agent's close gives the answer and its time; the person's prompt checks it, and tells a forgotten close
  from silence.** Picked by the maintainer (2026-12-01), with the kind of agent apart. In the cases checked by hand,
  agents closed their card within half a minute of the answer, so the close is a fair clock.

## Kinds of agent (a call of this design)

`claude`, `codex`: outside a Harness pane. `claude_pane`, `codex_pane`: in one (the card's host is `harness`). `other`: a
caller that names no engine or session. Panes are apart because Harness cannot tell there who wrote a prompt.

## Outcomes

A waiting card is *prompted* once the person's own prompt to its agent starts after it was shown: the hook's `person` or
`dial` start, never a relayed one. The desk is told at the same place that ends other cards today.

| How the card ends | `claude`, `codex` | Panes, `other` |
|---|---|---|
| The agent's `--done`, prompted | `answered_<time>` | `answered_<time>` (the agent's word alone) |
| The agent's `--done`, not prompted | `unprompted` | `answered_<time>` |
| Any other end, prompted | `maybe` | `unknown` |
| Any other end, not prompted | `none` | `unknown` |
| A tap that ends the card of an agent no list holds | `maybe` | `unknown` |

`maybe`: the person spoke to the agent, which never said the ask was answered. `none`: nobody spoke to it before the card
went (the agent left, 24 hours, pushed out).

**Times**, by the wall clock from the card's own `at` to its end: `under_30s`, `30s_to_2m`, `2m_to_10m`, `10m_to_1h`,
`over_1h` (24 hours at most). A sleeping computer counts as time passing. A clock set back counts as the first.

**Names**, `dial_notice_waiting_<kind>_` and:
- every kind: `shown`, `answered_<time>` (five), `installation_days` (a computer flag, set by a `shown` or an end);
- `claude`, `codex`: `unprompted`, `maybe`, `none`. Panes and `other`: `unknown`.

44 names. A card is counted by the day it was shown (`shown`) and the day it ended (its outcome). Rates divide by the
ended, all outcomes added: never by `shown`, whose cards may end the next day.

## What changes

- **The desk (`cable/notices.ts`).** A waiting card keeps `prompted: boolean`. `prompted(caller)` sets it on that
  caller's waiting cards and still closes only the others. `closed` passes the card's kind of agent, `at` and
  `prompted`; a card aged out at a restore is told to it too.
- **The file (`cable/noticeFile.ts`).** `prompted` is one optional boolean, so a restart or an update loses nothing. Its
  presence also says that this CLI counted the card's `shown`: a card without it, from an older CLI, is never counted,
  so every outcome has its `shown`.
- **Cards aged out while the devices were down.** At the restore nothing can be counted yet, as whether the computer is
  signed in is not known. They are kept, 20 at most, and counted at the devices' first view of the core.
- **The counts (`cable/dialUsage.ts`).** Two calls, a card shown and a card ended. They keep no state of their own, and
  count with or without a dial attached: the agent may close its card after an unplug.
- **The contract** (`cli/src/lib/dialUsageContract.ts` and the backend's copy, the same bytes): the names.
- **The review (`dailyDialReview.ts`).** A section "Waiting cards", one block a kind: shown; answered, by time; closed
  with no prompt; maybe; none; cannot tell. The kind's `installation_days` is the computers of every row, so fewer than
  five shows `<5`.
- **`docs/product-measurement.md`**: one row, with the limits below.

The core, the hook, the protocol, the skill and the firmware do not change.

What the review shows (made-up numbers):

```
Waiting cards            shown  <30s  30s-2m  2-10m  10m-1h  >1h  no prompt  maybe  none  cannot tell
claude                      90     4      15     12       7    3          2     18    24            -
claude_pane                 60     2      11      9       5    2          -      -     -           28
codex                        6     -       1      1       -    -          -      1     3            -
```

## Counts this replaces

Every dial count was read for overlap with the new ones (2026-12-01).

**Two names go**, as the new ones say the same and more:
- `dial_notice_answered_10m`: the same close, up to 10 minutes, every kind of card joined. What it adds, a proceeding or
  plain card gone at the person's next prompt, was never an answer.
- `dial_notice_present_answered_10m`: the same for cards held quiet. Whether quiet cards are answered is then no longer
  told apart. That rule is settled and nothing is decided from it.

With them go `noticeAnswered`, the `notices` map and `noticeEnded` of `cable/dialUsage.ts` (a wait is told it is a notice
as it opens), their two review rows and the review's limit "Answered is the person's prompt…", which has been wrong since
the agent closes its card (#4679), and their part of `docs/product-measurement.md`.

**Old rows and old CLIs.** Nothing in the database is deleted: the two names' rows stay until their 396-day TTL, unread by
the review. An older CLI goes on sending them, and a report that carries no name the backend knows is refused and tried
again for days. So the contract keeps both in one list, `DIAL_RETIRED_METRICS`, that the backend takes and that no CLI
writes or sends and no review reads. A newer CLI drops them from an older file one by one, as it drops any name it does
not know.

**Kept, as each answers another question:**
- `dial_notice_waiting`: waiting asks, also with no dial or limited. `_shown` here are the shown ones, by kind of agent.
- `dial_notice_shown`, `_no_dial`, `_limited`, `_proceeding`, `_plain`, `_present`, `_roused`: no answer in them.
- `dial_wait_*`: on the dial or elsewhere, and used days beside unused ones, with prompts and questions. A waiting card
  that rang is in it, so its time is counted there too: taking it out would lose the one count that says where a card was
  answered. Its times are never read as a waiting card's; the measurement doc says so.
- `dial_value_ring_answered_*`: whether a computer got value, from every ring. Its flags are what is read.

Outside this design, and left: totals that their parts add up to (`dial_voice_failed`, `dial_open_failed`).

## With the round dial's Voice and Clarify (its own design)

Whichever merges second carries this mapping. Voice on the card that reached: `answered_<time>`. Typing or plain voice that
closes every card of an agent: `maybe`, since the words may answer another ask. `/clear`: as any other end. Clarify: a name
of its own, added with it. This set replaces the `closed_*` names proposed there: one set of counts for how a card ends.

## Limits, said in the docs

- A cron or `/loop` prompt, and a program that types into the terminal, read as the person's: `none` is at least what is
  shown, and some `answered` and `maybe` are not the person's.
- An answer given in a permission or question screen is no prompt. Codex words sent into a running turn may not be heard.
- A prompt to the agent about something else makes a forgotten card `maybe`, never `answered`.
- A session opened before CLI 0.7.3 may not know `--done`: its cards read `maybe` or `none`.
- A lost or unreadable card file, and a crash within a second of a change (the file's write delay): those cards can have
  a `shown` and no outcome, or a prompt that is not remembered.
- A computer signed in or out between a card's showing and its end has one of the two and not the other.
- A prompt no hook hears leaves the card not prompted.

## Tests (red first)

`notices.spec.ts`: prompted set by `person` and `dial`, never by a relayed start, another agent's prompt or one before
the card; set on every waiting card of the caller; each end told once, with it; kept over a restore; aged out at a
restore. `noticeFile.spec.ts`: the field round-trips; a file without it, and one with a wrong type.
`dialUsage.spec.ts`: each row of the table for each kind, each time's edges, a clock set back, no dial attached.
`devices.spec.ts`: the wiring, a pane's agent and one that names no engine. Contract, backend allowlist and review
specs: the names, the section, `<5`; a report with a retired name alone is taken; the review never reads one; a file with
one loads without it. `e2e/dialUsage.e2e.ts`: a waiting card answered, one left.

## Design (docs/feature-design-rules.md)

1. **Growth.** Backend: at most 44 names, three rows each a day (`staff:`, `testing:`), under the existing 396-day TTL.
   Computer: the same names in `dial-usage.json` (35 days, its byte limit). Card file: one boolean a card, 20 cards.
2. **Concurrency.** One writer each, as today: the desk, the usage sink, the gateway's report.
3. **Read cost.** The review's `$in` grows by 44 × 3 names for 28 days (at most 3,696 rows), on the (day, name) index;
   its plan test covers the longer list.
4. **Scale.** Counts do not grow with people; each stops at `DIAL_USAGE_MAX_COUNT` a computer a day.
5. **Compatibility.** An older CLI sends none of the new names and still sends the retired two, which the backend takes. An older CLI after a rollback drops the field when it writes the file, and
   a newer one then counts nothing for those cards. An older backend drops the names and keeps the rest of the report.
6. **Migration and rollback.** None stored. Backend release, then CLI release.
7. **Audience.** Names and numbers only: no line, id, agent, session, folder or path. Read by the team's review alone.
8. **Identity.** The existing signed-in report and its opt-out.
9. **Failure.** A count that throws never stops a card's close (`count`). An unreadable file is the existing log line.
10. **Platforms.** macOS, Linux, Windows: the same.

## Left to the builder

Where the outcome is decided (one pure function, table-tested), the order of the review's rows, the specs' shape.
