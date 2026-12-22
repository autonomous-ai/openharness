# Desktop sign-in: a redirect kept when the line is down (#5943)

**Why.** #5942 found two Desktop sign-in flaws while building the phone's sign-in. The PM approved fixing both as the phone does, with
the same rule and no second copy of it.

## 1. A redirect caught while the line is down

**Now.** A sign-in from the Desktop to another computer catches the page's redirect here and sends it with each look until the computer
answers (`AccountSignIn._send`, `_request`). If the person closes the panel while it is finishing, `dispose()` drops what the page gave
(`_sending = const {}`). The sign-in is still looked at, but with no redirect. If the line was down when the redirect was caught, the
computer never gets it, and the sign-in fails at 2 minutes.

**Fix.** The phone's rule (#5942, `c05486a8bc`): `dispose()` keeps `_sending` for a sign-in left finishing.
- `_request` lets it go at the computer's first answer. The computer hands a callback to the login once, however often it arrives, so
  the redirect is delivered once.
- `takesWithin` still ends it after 2 minutes, so it is held no longer than with the panel open.
- It is in memory only: in no file and no log. Sign-in frames are not logged (`ws_conn.dart`), and a log file masks any `callback`
  (#5910).

## 2. Copy link for Codex's System default

Not a Desktop flaw. On the phone it came with #5942's new System default sign-in: Codex's one-time code is an added account's alone
(`cli/src/lib/engineSignIn.ts` refuses `device` without one), so there is no link to give. The Desktop signs in added accounts only
(`computer_accounts.dart`: "The computer signs in to an added account alone"). Its Copy link in the page step always restarts Codex by its
one-time code, which the computer takes. No change and no test (leader).

## Approaches

- **Keep `_sending` in `dispose()`** (picked): one line, the phone's rule, with the existing bounds.
- Send once more from `dispose()`: a second way to send, and lost the same way if the line is still down.
- Keep the redirect in the controller: a second owner for what the sign-in already holds.

## Tests (red first)

- `desktop/test/account_sign_in_test.dart`: "sends what the page gave no more" becomes "sends what the page gave until it is answered".
  Caught with the line down, left, line back: the callback reaches the computer, then is sent no more. "a redirect left with nobody
  taking it ends at its 2 minutes" keeps the old test's bound.
- `desktop/test/accounts_flow_test.dart`: a person signs in, the page returns with the line down, they close the panel, the line comes
  back, and the computer gets the callback once; macOS and Windows.

Platforms: Desktop, macOS and Windows (and Linux, same code).
