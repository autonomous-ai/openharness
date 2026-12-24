# An account whose login no longer works takes no more agents (#6030)

## Why

Before a switch, Harness asks Claude Code who is signed in to the next account. Claude Code still says "signed in" when
that login no longer works. The agent moves, and its first turn there ends in `authentication_failed`. `firstTurn()`
(cli/src/accounts/switcher.ts) keeps the row only for an organization's refusal, so this one clears it. The agent stands
there with "Signed out: run /login", the switch counts as done, and the other agents on the old account follow it to the
same login. One bad login can strand all of them. Ken approved the fix on 2026-12-23, with the PO's points; the PM
approved it with conditions (#6030).

## What the stub check showed

A real Claude Code 2.1.357 ran in a container with no network, against a local stub for the API and token endpoint, with a
fake login (#6030, the stub comment):

- Claude Code renews the login itself, and tries again, before it says `authentication_failed`. A refusal that passes
  never reached it (0 of 45 agents: refused once, a renewal landing mid-turn, three agents renewing at once).
- A **refused renewal** (`invalid_grant`) ends at once. The transcript's error entry has no `apiErrorStatus`, and
  `apiErrorParams: {login_expired: true}`. Its words differ by mode: in a Harness pane "Login expired · Please run
  /login", with `-p` "OAuth session expired and could not be refreshed". The check reads that structure, never the words.
- A renewal that meets a **500, a 429, a timeout or no connection** ends in `authentication_failed` too, with a good
  login. Its entry has `apiErrorStatus: 401` and the server's words. So does a renewed token that is refused again.
- The StopFailure hook says `authentication_failed` for both, and `claude auth status --json` says `loggedIn: true`
  after every case: neither tells them apart.

## Goals

1. **Only the refused renewal counts** (the leader's narrowed point 1): the transcript's last error entry is an
   `isApiErrorMessage` one with `error: 'authentication_failed'`, no `apiErrorStatus`, and `apiErrorParams.login_expired`
   true. Any other entry, as a later Claude Code may write, counts as the 401 one, as do a network error, an overload, a
   limit and an organization's refusal: no mark, no try of another account, the row as it is today.
2. **The account is marked as needing a sign-in on this computer only.** Each computer has its own sign-in. The mark
   goes by itself on a new sign-in of that account through Harness, or on a turn that works on it here.
3. With automatic switching on, **agents not moved yet skip that account**, and **one that met the refusal goes on** to
   the next account.
4. **At most 2 more accounts for one stop**, never one already tried.
5. **With none left**, the agent stays, its row says "Sign in to <account>", and the dial rings once. After the sign-in it
   goes on by itself: it is told to continue.
6. **A switch by tap doesn't go on**: its row says "Sign in to <account>".
7. **Counted as refused**, by a name of its own: `account_switch_refused_login_expired`, and the switch ends `refused`
   instead of `done`.
8. **A daemon restart** in the middle neither repeats a try nor loses the mark. After it, an agent that stands at that
   refusal on a marked account has its "Sign in to <account>" row back, with no count and no ring again, and the sign-in
   tells it to continue.

## Non-goals

- Codex: its first-turn check stays as it is (#5900's).
- No retry of our own on the 401 form: Claude Code has already renewed and retried before it says so.
- No new reading of any login file. Harness still reads no login (loginReads.spec.ts); the mark comes from the
  transcript alone.

## Anti-goals

- A good account taken out by a moment's network trouble, or by a later Claude Code's changed wording.
- A mark that follows the person to another computer, where that login may work.
- The same account tried twice for one stop, or agents going round between dead logins.

## Approaches

1. **An overlay on identity (picked).** A marked account reads as `out` wherever this computer asks who is signed in
   there (`identityOf` and the end of `readNow` in services/accounts.ts). The choice of the next account (`nextAccount`
   skips any not `in`), the pre-move check (`signed_out`), the automatic batch (`TAKES_NONE`), the labels ("Signed
   out") and the row's Sign in button (`signsIn`) all see it with no change of their own. The real identity stays in
   `seen`/`whoIs`, so a changed key is still noticed.
2. A new identity state such as `expired`. This touches every switch on `state`, the labels, and the Desktop's and the
   phone's models, for the same behaviour as `out`.
3. A filter in `nextAccount` alone. The pre-move check, the labels and the Sign in button would still say "signed in".

## How it works

- **Seeing it.** `stops.ts` gains `isLoginExpired(lines, since?)`, read at the same end entry `isOrganizations` reads.
  `tell` checks it after the message to go on, and `firstTurn` for a Claude Code agent before it clears the row. Each
  counts only a refusal written since the switch's restart (its `timestamp` against the restart's time, or the record's
  `at` after a restart of the service): the conversation taken along still ends in the refusal it stood at, which is not
  the next account's. A restart of the service between the message and its refusal is read the same way.
- **The mark** is kept in `accounts-state.json`, this computer's own file, as `signIns: {engine, id, at}[]`: by account,
  not by login. Two accounts may share one login, each in its own folder with its own renewal (#5899), so one refused
  there leaves the other `in`. It is written in the same `change` as the follow-up switch record, so a restart has both or
  neither.
- **Going on.** With the automatic setting on, for a switch that wasn't a tap, `firstTurn` asks the switch again for the same stop, `by: 'auto'`, with
  `tried`: the accounts the stop has been on (`from`, each `to`). `choose()` leaves the tried accounts out, and takes the
  agent as at no limit of the refused login, so another account of that login may take it. `tried` is kept in the
  `SwitchRecord`, so a resumed switch knows them. With `tried` holding 3 accounts after the first (the stop's own and
  2 more), none is tried.
- **None left, or a tap.** The same when the switch it goes on with is refused for any other reason (unsent text, a folder
  that doesn't answer, nobody signed in there…) and the agent stays on the dead login: that switch is counted as it ends,
  and the row says to sign in. The row is `refused` with `why: 'login_expired'` and the stop. Its line is
  "Sign in to <account>", and its button is Sign in, as `signed_out`'s are. The row goes to `refusedShown` with its stop,
  so the devices process rings once for it, as for `lab_refused`.
- **The mark goes** on `signInOver` for that account's folder (a sign-in through Harness; System default's, which has no
  folder of Harness's, comes with no folder and its engine), on a fresh identity read that
  shows another login in that folder or a login after a read that said nobody (a sign-in outside Harness), or on a turn
  read to have ended with no error of any agent on that account, one Harness never switched too, also after a restart (as
  after a `/login` in its pane); a turn whose conversation can't be read shows nothing. While an account is marked, the
  service follows the turns of the agents on it too, within the bound it follows agents by; with no mark, none more. When it goes, the rows that say
  `login_expired` for that account clear, and each running agent on it whose conversation still ends at that refusal is
  told to continue, once: only the call that drops the mark tells.
- **After a restart** nothing more is stored: the mark is kept, and the conversation says the rest. `resume`, and `back` as the core
  finds an agent later, give each running agent on a marked account whose conversation ends at that refusal its
  `login_expired` row back, with no stop,
  no count and no ring.
- **Counts.** The switch ends `refused`, and the row's why is counted once, as each refused why is (#5993):
  `account_switch_refused_login_expired`. `login_expired` joins `ACCOUNT_SWITCH_WHYS` in the CLI's and the backend's
  copies (held equal by their test) and in the Desktop's and the phone's lists. The pull request names it, and the backend
  that knows it is cut before the CLI that sends it (PM condition 4).

## Design (docs/feature-design-rules.md)

- **What is stored:** for each marked account, its engine, its id (the account id the store already keeps) and the time
  of the mark. No email, organization, path or token.
- **Where:** `accounts-state.json` in the daemon's data folder, on this computer only. It isn't synced: the other computers
  have their own sign-ins, which may work.
- **Bounds:** at most 32 marks, the newest kept. A mark older than 30 days is dropped as the file is read.
- **Lifetime:** until a sign-in of that account, a turn that works on it, or its removal (Remove takes its mark with it).
- **Who can see it:** the person's own clients, as the account's `Signed out` state. A guest or a shared tab sees the
  row's ids and codes only, as today (`AccountState`).
- **Failure:** a file that can't be written leaves the agent where it is and logs `[accounts] claude mark not kept ·
  <kind>`. A mark that can't be read is none.
- **Logs and measures:** no key, email or name in a log line. One count per refused switch, by its fixed name.

## Left to the builder

- Where the turn-that-works check hangs: switcher's `turnEnded`, for every agent, by the account its home is on.
- The end-to-end run: the PR's container runs Harness with three fake accounts against the stub. One account's renewal is
  refused; the agent moves to it, then to the next account, and finishes its task.
