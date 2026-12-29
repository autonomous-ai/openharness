# Account switch, part 2: the accounts service (#5661)

The [approved design](2026-12-18-account-switch-design.md) and its [plan](2026-12-18-account-switch-plan.md) stand.
This spec says what part 2 delivers, what changes in it since, and how it is split. The leader's go, with the case of
one account on two computers: issuecomment-7847407822.

## Intent

A service on each computer that knows the person's Claude Code and Codex accounts there, sees an agent stop at its
limit, and moves it to another account in the same pane and conversation. Nothing on a screen or dial offers it yet:
parts 3 and 4 do.

## Two pull requests

Part 2 is 29 tasks in the plan. One pull request of that size can't be reviewed well, and only half of it needs part 1
or the Codex check. So:

| | 2A: accounts | 2B: the switch |
|---|---|---|
| Delivers | The service; the list, order, names, who is signed in, usage by account; add, sign in, remove, also on another computer; the person's setup in folders Harness makes; what linked computers tell each other | The stop, cooldowns, the next account, the choice, the copy, the switch |
| Tasks | 2.1 to 2.4, 2.10, 2.11, 2.14, 2.15, 2.17, 2.24 to 2.28, 2.30, and its share of 2.7, 2.12, 2.16, 2.18, 2.20, 2.21, 2.22 | 2.5, 2.6, 2.8, 2.9, 2.13, 2.19, 2.23, and the rest of 2.7, 2.12, 2.16, 2.18, 2.20, 2.21, 2.22 |
| Core files | The four lines the plan lists, for Builder07 | None |
| Waits for | #5703 merged: they change the same files | 2A merged, and the Codex check below |

2.29, the weekly guard, stays its own small pull request after 2A.

## What changes from the approved design

### 1. An account signed in on another computer only (the PO)

An agent can go only to an account signed in on its own computer. Until now such an account was left out of that
computer's list and choice. Now it is named, with what to do: **`Sign in to <account> on <computer>`**. `<computer>` is
the one the agent runs on.

| Where | What it says |
|---|---|
| A computer's list | The account has a row, with that line in place of its usage |
| An agent at its limit, with an account here that has room | The choice, as approved: `Switch to <B>` |
| An agent at its limit, with no account here to go to, but one not signed in here and not known to be at its limit | `<A> hit its limit (resets 3:45 pm)` · `Sign in to <B> on <computer>` · `Not now`, or `Wait` with Claude Code's menu open |
| Every account known to be at its limit, wherever it is signed in | The approved second line, with the first reset |
| That account picked by name | Refused as `signed_out`, with that line. Nothing is copied and no other account is taken |

- The same goes for an account added here and signed out. The line takes the place of `Sign in to <B> first`.
- The name is the person's own, else `Account 2`. `accounts_sync` carries no email: computers tell each other
  the key alone. The list a person sees on another of their screens has it, as they pick an account by it.
- Once the person signs in here, an open choice offers the account.
- Automatic switching (part 5) never waits for a sign-in: it shows the same line.

**How a computer knows.** Today's plan sends names, places and numbers between linked computers, but not who is signed
in. Each answer to `accounts_sync` now also lists the keys of the accounts signed in on that computer.

On a dial too the line stays this short. When it doesn't fit, the account's name is cut, never the computer's (part 3).

### 2. One account on two computers is one account (the leader)

It has one quota, so it has one usage and one limit, whichever computer they were seen on.

- **Usage:** each answer to `accounts_sync` also carries the last reading of each account signed in there. For each
  window the newest reading wins, so a list shows the same percent on both computers once they have asked each other.
- **Limit:** one cooldown by the account's key, as approved. A reading that is spent makes it, a newer one with room
  ends it, on whichever computer it was taken.
- **Its row:** once in a computer's list. An app that shows several computers knows it by its key and shows it once
  (part 4).
- **No new request and no timer:** readings travel in the answers alone. A list asks when the last answer is over a
  minute old.

### 3. The PO's two adds stay, both in 2B's tests and 2A's reader

- The continue message is `Continue where you left off. Use the same models as before, subagents too.`, sent once.
- An account is not a subscription when its folder's `settings.json` sets a key, a token, another address or another
  service in `env`, or an `apiKeyHelper`: no choice, no switch, never a destination. Only yes or no is kept.

### 4. What part 1 really answers

The plan was written before part 1 was. These are its names and ends as built at 73e358979f:

| `agent_restart` answers | The switch does |
|---|---|
| No `restart-home` in the daemon's `features` | Sends nothing. The agent rings as today |
| `AGENT_CHANGED`, `CONVERSATION_NOT_COPIED` | Copies again, three times at most, then `The agent is still working. Try when it's done.` |
| `SESSION_NOT_IDLE` `working`, `needs_input` | Waits for the turn's end |
| `SESSION_NOT_IDLE` `draft`, `background` | The choice stays, with its line |
| `SESSION_NOT_IDLE` `used`, `unknown` | Looks again, as after a turn. It counts as one of the three tries and is never shown as an error |
| `INVALID_HOME`, `HOME_UNSUPPORTED`, `NATIVE_LAUNCH_HELD` | Ends with nothing closed, and says so |
| `RESTART_FAILED` `old_home` | `<B> did not start. Still on <A>.` |
| `RESTART_FAILED` `none` | Reads the agent's row before it says stopped: the core may start the old launch again by itself |
| `RESTART_FAILED` with no reason, or no answer | Reads the row's home. No second restart, and no message unless the row names the new home and the same conversation |

Already done in part 1, so it leaves this part: the connections in the new home, the folder's trust, and the list that
limits which Codex folder a tool may name.

## The Codex check, before 2B leaves draft (the PO)

Nobody has a second Codex account, so it is one account in two separate Codex homes.

- **It proves** that a conversation we copied resumes in another home, by its id, with its history, against the real
  server.
- **It does not prove** that the limit moves, nor that the server takes one account's history from another account. The
  pull request says both.
- **It can't go through the switch itself.** Two folders with one account are one quota, so the switch refuses to move
  between them, as approved. The check calls the two steps it is about, 2B's copy and part 1's restart, from a script.
- **Where:** an isolated daemon, with `HOME`, `CODEX_HOME` and both Codex homes in a throwaway folder. `~/.codex` is
  neither read nor written.
- **Steps:** a short conversation with one command run; the copy; the restart into the second home; then a question only
  the earlier conversation answers. The id, the pane and the model must be the same.
- **Prepared so that only the two sign-ins are left:** one script makes the homes, then shows for each a link and a
  one-time code (`codex login --device-auth`), which Ken can finish on a phone. It does the rest by itself.
- **After:** the folder is deleted, with no `codex logout`: whether that also ends the account's other sign-ins isn't
  known.
- **Needs a person once:** Ken signs in to each of the two homes, as no login is ever copied. It spends a little of his
  Codex quota, so it waits until #5468's climb isn't running.

If the resume fails, 2B doesn't merge until it is fixed.

## Design: the one new record

The approved design's section covers the rest. New is **what each linked computer last said**, in this computer's
`accounts.json`: the keys it is signed in to, each with its last reading (percent, reset and time by window), and when.

- **Growth:** 16 computers at most, 32 accounts an engine each. Each answer replaces that computer's whole list; of
  an account it still names, the newest reading of each window stays until its reset, as a service that starts again has none. It goes
  when the computer is no longer linked. If the file is lost, the others are asked again.
- **A computer that is off** keeps its last list, so its accounts don't vanish from the screen while it sleeps.
- **Concurrency:** one writer, the service. A computer writes only its own list and is the only one to say it.
- **Cost:** it goes in an answer that is sent today, for at most 32 accounts an engine. The answer stays under 100 KB,
  which a test holds, and no request is added.
- **Compatibility:** nothing released has `accounts_sync`, so there is no older form. Unknown fields are ignored, so 2B
  can add to it.
- **Rollback:** an older release doesn't read the file.
- **Audience:** the owner's own linked computers, sealed. A key is a hash. `accounts_sync` carries no email,
  organization, folder or login, and what a guest may see has no name and no key. The PM allowed readings to cross by
  account key. `accounts_list` is another matter: it is the person's own screen, on whichever of their computers, so it
  shows the email and organization, sealed too. `accounts_list { agentId }` answers the same people which of those
  accounts an agent is on, by its id alone: nothing is stored for it, and no engine, usage or other computer is asked.

## On the person's other computers

As approved: every computer's accounts are listed, added, signed in and removed from any of them, and a switch runs on
the computer the agent lives on. What can't be the same is the sign-in, and change 1 now says so by name.

## Cases added

Each is a test that fails first.

| Case | Expected | In |
|---|---|---|
| `Work` signed in on the MacBook only, the list of the Mac Studio | A row: `Sign in to Work on Mac Studio` | 2A |
| The MacBook is off, and the Mac Studio's service restarts | The row is still there | 2A |
| `Work` signed out or removed on the MacBook, and signed in nowhere else | The row goes after the next answer | 2A |
| The person signs in to it on the Mac Studio | One row, with its name, place and number; none twice | 2A |
| It was never named | `Sign in to Account 2 on Mac Studio`, and no email in what was sent | 2A |
| One account signed in on both, read at 40% here and 5 minutes later at 70% there | One row on each, and 70% on both | 2A |
| The older reading is heard last | Still 70% | 2A |
| Its 5-hour window newer here, its weekly one newer there | Each window's own newest | 2A |
| A spent reading there | `Limited` on both, one cooldown | 2A |
| A newer reading with room here | Not limited on either | 2A |
| An agent at its limit on the Mac Studio, `Work` its only other account | The sign-in line, and never `Every account hit its limit` | 2B |
| The same, with `Work` at its limit on the MacBook | The second line, with the first reset | 2B |
| Another account here has room, `Work` earlier in the order | `Switch to` that other one | 2B |
| The person signs in while the line shows | The line becomes `Switch to Work` | 2B |
| `Work` picked by name there | `signed_out`, nothing copied | 2B |
| Each answer of part 1 in the table above | As the table says, over a fake core, and the ones a real core can be made to give, end to end | 2B |

## Checks

- **2A:** its specs; two computers end to end with fake engines (2.28, and names and sign-ins across them); Windows;
  `npm run test:core` and `npm run test:harnessd`; the edge host's idle memory and CPU before and after.
- **2B:** its specs; the switch end to end for both engines (2.19, 2.20); Windows (2.21); a 100 MB transcript under 2 s
  and 64 MiB; the same two gates; the Codex check.
- The whole CLI end-to-end suite once for each.
- No real account anywhere but the Codex check.

## Decided by the leader

1. Two pull requests for part 2, 2A first. It goes to the PO and Builder07 on its own.
2. The Codex check as written, once 2B is ready and #5468's climb isn't running. The leader asks Ken for the sign-ins.
