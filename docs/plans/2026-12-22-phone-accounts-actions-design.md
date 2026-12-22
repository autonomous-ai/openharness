# The phone adds, signs in and removes accounts as the Desktop does (#5897, part a)

Builder09, 2026-12-22. Approved by the PM on #5897; the leader's answers to six questions are in the issue.

## Intent

The phone's Settings ▸ Accounts lists every computer's Claude Code and Codex accounts and can switch, rename and
reorder them, but it can't add one, sign one in or remove one: its footer sends the person to a computer
(`Add, sign in or remove on a computer.`). Ken wants the accounts model complete and coherent today, and the person
away from their desk is exactly who needs to sign an account in again when its login runs out. Part (a) gives the
phone the Desktop's three actions; part (b) (the automatic-switch setting and "Moving N") is Builder13's PR.

## Goals

- **Add account** under each computer's engine, which adds the account there and opens its sign-in at once.
- **Sign in** on a signed-out row, and **Sign in again** in a row's sheet (Codex first asks, as the Desktop does,
  because it signs the account out until the person finishes).
- **Sign in to X on Y** for an account signed in on another computer only, and the **Sign in** on an agent's
  limit card, which both run the same sign-in.
- **Remove…** in a row's sheet, which asks first and shows the daemon's answer.
- **One way to sign in on the phone:** the chat's own System default sign-in moves onto the same checked path.
- **No code reaches a log:** no sign-in frame is written to the phone's log (#5910's `worthLogging`), and an
  account's id or folder is in no line, of a request or of its answer.

## Non-goals

- The automatic-switch setting and "Moving N" (part b).
- Changing what Remove does or how it counts agents: that is #5895, which maps its new refusal on both apps.
- Any daemon change: the daemon already serves every request below to the phone (see Constraints).

## Anti-goals

- A second path or a phone-only rule: the phone sends the Desktop's requests with the Desktop's fields.
- Opening a page the phone hasn't checked, or catching a redirect that doesn't carry the page's `state`.
- A sign-in code, a callback URL or a page URL in any log, error line or measure.

## Constraints (found)

- The daemon serves `accounts_add`, `accounts_remove` and `engine_sign_in` (with `account`) to an asker that is the
  account's owner, locally or over the relay as the account's own `web` session (`cli/src/services/accounts.ts`
  `own()`, `cli/src/services/engineProbe.ts`). The phone pairs as `web` and already sends `accounts_update` and
  `accounts_switch` this way. All three are sealed both ways (`cli/src/lib/e2ee/applicationFrames.ts`; the phone's
  `mobile/lib/e2ee/envelope.dart`).
- The daemon pushes nothing after these: a client reads `accounts_list` again, as the Desktop does.
- An account sign-in never sends `engine` beside `account` (`INVALID_REQUEST`), and without `account` it signs
  System default in. The phone's only sign-in today (`mobile/lib/chat/engine_sign_in.dart`) always sends `engine`.
- The phone opens pages through `BrowserHandoff` (in-app browser, link also copied) and catches a redirect on its own
  localhost checking only the path.
- The phone has no gallery; its elements are the Phone section of `desktop/design/desktop-design-system.md`.

## Approaches

1. **The Desktop's protocol, ported into the phone's package, held equal by tests** (chosen). The phone gets its own
   copy of the account sign-in (`AccountSignIn`: start, the 2 s repeat, cancel with `left`, 60 s / 2 min / 15 min),
   the page check and the `state`-checking catcher, as the browser build already shares code with the phone by copy
   plus a parity test. A test holds the phone's page checks equal to the CLI's pins, as the Desktop's
   `sign_in_page_test.dart` does. Same requests, same answers, same words where the words are the same.
2. **A shared Dart package for both apps.** One copy, but the phone is a standalone package by decision and a new
   package is a build change for both apps and the release; too large for this item.
3. **Open the page on the computer.** No port to catch on the phone, but it puts a page in front of nobody when the
   person is away from their desk, which is the case this item is for; refused.

## How it works

### Add account

Each engine heading in a computer's section ends with **Add account** (Desktop words). A tap sends
`accounts_add {engine, creationId}`; a retry of the same add reuses its `creationId`, and `SERVICE_UNAVAILABLE` is
retried after 1, 3 and 5 s, as on the Desktop. While it runs the button reads `Adding…` and the screen's other
actions are off. Then the phone reads the list again and opens the sign-in for the new account. Refusals show under
the button in the Desktop's words (`TOO_MANY`, `UNREACHABLE`, `UNSUPPORTED`, else `Couldn't add the account. Try
again.`).

### Sign in, Sign in again, Sign in to X on Y, the limit card

All four open one **sign-in sheet** (a phone sheet, `showPhoneSheet`), titled as the Desktop's panel
(`Add Codex account · Mac Studio`, `Sign in to Work · Mac Studio`):

1. The phone sends `engine_sign_in {operationId, account, start: true}` and shows `Opening the sign-in page…`.
2. The computer answers with the page. The phone checks it (hosts per engine, the pinned client, the redirect: a
   pinned URL, or loopback with the pinned path and ports; no fragment, user info, port or backslash). A page that
   fails shows `That sign-in page isn't <engine>'s. Try again.`, or, where a newer Harness may take it (the phone's
   own check is the older one), `Update Harness on this phone.`, and nothing opens.
3. The phone opens the page in its in-app browser and listens on the redirect's localhost port, taking only a
   redirect that carries the page's `state`, bounded in size, time and callers. Caught, it is sent as `callback`.
4. When the port can't be caught (taken, or the browser can't reach it): Codex asks again with `device: true` and
   shows its one-time code with Copy; Claude Code shows a field to paste the code the page gives.
5. `Finishing…`, then the sheet closes and the list is read again; the row shows who signed in. A failure shows the
   Desktop's line for its code with **Try again**, but for one a second try from the phone ends the same (a removed
   account, `Update Harness on this phone.`, Codex's System default not caught here), which has Close alone.

Cancel sends `{operationId, account, cancel: true, left: true}` once, without waiting. While finishing or after a
failure Cancel reads Close; a sign-in closed while finishing carries on on the computer. **Sign in again** on Codex
first asks `Sign in again` / `This signs <name> out until you finish.` / `Sign in`.

**Sign in to X on Y** rows come from the list's `notHere` (an account signed in on another computer only), as the
Desktop shows them; a tap adds the account on that computer, then signs it in. The limit card's **Sign in** (an
agent stopped at its limit whose next account is signed out on its computer) does what the Desktop's does: it opens
Accounts at that computer, and starts the sign-in only for an account another computer has.

The **chat's System default sign-in** moves onto this sheet and its checks: it sends `engine_sign_in` with `engine`
alone (System default has no account id), and everything else is the same. The old `EngineSignIn` and its unchecked
catch go. While its page is open the phone asks nothing (the daemon starts a new login when asked about one it no
longer has); a look that answers `starting`, or a second page, ends it as expired with one cancel. Codex's one-time
code needs an account, so when the phone can't catch the redirect for Codex's System default it says `Couldn't sign
in to Codex from this phone. Sign in on <computer>.` with Close alone: a second try from the phone ends the same. The
sheet is titled `Sign in to System default · <computer>`, as the Accounts row names it.

A pane's own browser sign-in (`browser_callback`) uses the same catcher, so its redirect too is taken only with the
page's `state`.

### Remove

**Remove…** (destructive colour) in a row's sheet asks: `Remove <name>?`, the computer's name, then `Its
conversations stay on disk, and a folder Harness made is signed out.`; Cancel and Remove. The question stays open
while it works (`Removing…`, Cancel reads Close) and sends `accounts_remove {id}`. `ok` or `NOT_FOUND` closes it and
reads the list again. A refusal stays in the question in the Desktop's words: `IN_USE {agents}` names the first agent
by the phone's own name for it, then `and N more`; `SIGN_OUT_FAILED` says the account is still signed in; any other
code shows `Couldn't remove <name>. Try again.` System default has no Remove.

### The footer and the logs

The footer `Add, sign in or remove on a computer.` and its test go. No frame of a sign-in is written to the log:
#5910's `WsConn.worthLogging` skips every `engine_sign_in*` type, both ways, and a test pins it for this sign-in's.
Were a line written anyway, the log file's writer masks #5910's list as merged: `code`, `callback`, `userCode`,
`codeUrl`, `user_code` and `device_code`, and each URL's query values; it has no `url`, `state` or `account`. This PR
changes no key list. An account's id is in no line, of a request or of
its answer (#5661): the new `accounts_remove {id}` is logged without its id, as `accounts_update` is, and every
`accounts_` answer keeps only its code, state, yes or no and counts (`WsConn.answerOf`), so `accounts_add`'s account
and its folder, whose path holds the computer's user's name, are never written.

### Every computer (AGENTS.md 14)

The phone acts on each linked computer's accounts, as the Desktop does for any computer: the sign-in runs on the
computer that holds the account and the page opens on the phone. A computer that is off or unreachable shows its
section as today, and its actions answer with the Desktop's `UNREACHABLE` words. What differs from the Desktop: on
the Desktop, an account on the same computer needs no catch (that computer's login gets the redirect); on the phone
every sign-in is remote, so the phone always catches or falls back to a code.

## Design (feature-design-rules)

1. **Growth.** The phone stores nothing new. The daemon's folders are made and removed by the existing requests.
   The catcher holds one redirect at a time, at most one sign-in sheet open.
2. **Concurrency.** One sign-in at a time per account, as the daemon enforces (`SIGN_IN_BUSY`); one add or remove at
   a time on the screen (its other actions are off meanwhile).
3. **Read cost.** One `accounts_list` read of that computer after each action; nothing polls.
4. **Scale.** At most 32 accounts per engine per computer (the daemon's `TOO_MANY`); the sign-in's 2 s repeat lasts
   at most 15 minutes.
5. **Compatibility.** An older Harness on the computer answers `UNSUPPORTED` or an unknown type, shown in the
   Desktop's words, `Update Harness on <computer>.`; nothing new on the wire.
6. **Migration and rollback.** None: no stored state. Rolling back the phone build returns the footer.
7. **Audience.** The daemon decides (`own()`): only the account's own sessions. Copies of private data: the page
   URL, the callback and the code travel sealed and live in memory for the sheet's life (a sign-in closed while
   finishing keeps the redirect until the computer has it, 2 minutes at most); none reaches a log, an error line, a
   measure or the clipboard (but the one-time code and the page link the person copies themselves).
8. **Identity.** Every sign-in signs in the engine's account the person chooses on their own computer; the phone
   never signs in as anyone else.
9. **Failure.** Every refusal and time limit shows in the sheet or the question with an action (Try again, Close);
   a lost connection is the Desktop's `UNREACHABLE` line; a sign-in closed while finishing carries on on the computer.
10. **Platforms.** iOS and Android phones (TestFlight for iOS). Android's in-app browser can fail to reach the
    phone's localhost; then the code ways run, as on any failed catch. Tests use fakes only; on a real phone the
    check is the PM's TestFlight pass with the person's own accounts.

## Measures

None in this PR: neither app nor the daemon counts an add, a sign-in or a removal, and a count needs a new backend
flow (the leader's call, #5897). Recorded as found, not done, for both apps.

## Tests (red first)

- Click-through tests (`mobile/test/`) for: Add account (adds, opens the sheet, refusals), the sign-in sheet
  (page, checked page refused, callback caught with the right `state` and refused without, Codex one-time code,
  Claude paste, Cancel, failure, Try again), Sign in again (Codex asks first), Sign in to X on Y, the limit card's
  Sign in, the chat's System default sign-in on the new sheet, Remove (asks, `Removing…`, `IN_USE` named, closes on
  `ok`), the footer gone. `FakeAccounts` learns `accounts_add`, `accounts_remove` and `engine_sign_in`.
- A test holding the phone's page checks equal to the CLI's pins.
- A log test: our sign-in's frames (`engine_sign_in` with `callback`, `code`, a page's `url`, `codeUrl`, `userCode`,
  `state`) log none of those values. It passes once #5910 is on main; the masking is #5910's.
- A capture of each new state (Add account, the sheet's steps, the remove question) in a phone test; the design doc's
  Phone section describes them.

## Left to the builder

The file layout in `mobile/lib/accounts/` and `mobile/lib/phone/`, and which Desktop words are already in the
phone's `account_lines.dart`.
