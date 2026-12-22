# The phone adds, signs in and removes accounts as the Desktop does (#5897a): Implementation Plan

> **For agentic workers:** run this plan as [docs/joining/phases.md](../joining/phases.md) phase 3 says. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings ▸ Accounts on the phone gets the Desktop's Add account, Sign in, Sign in again, Sign in to X on Y and
Remove…, the limit card gets its Sign in, the chat's System default sign-in moves onto the same checked sheet, a pane's
own browser sign-in is caught only with its page's `state`, and no sign-in code, page, callback, state or account id
reaches the phone's log (the masking is #5910's; this plan relies on it).

**Architecture:** The Desktop's sign-in is ported into the phone's own package: the page check and the redirect catcher
as byte copies (`mobile/lib/accounts/{sign_in_page,redirect_catcher}.dart`) that a phone test holds equal to the
Desktop's files and to the CLI's pins; the pane's `BrowserHandoff` catches through the same `RedirectCatcher`; the
protocol (`AccountSignIn`) as the phone's own port, which is never `here`, opens pages in the in-app browser and also
signs System default in for the chat. `AccountsController` gains `add`, `signIn`, `remove` and `signInOffered` from the
Desktop's; one sheet (`showSignInSheet`) shows every sign-in; the page, the limit card and the chat open it. No daemon,
CLI or backend change.

**Tech Stack:** Flutter (Dart) in `mobile/`, `flutter_test`, `fake_async`, `url_launcher` (in-app browser), `dart:io`
sockets for the catcher; Python for the CI planner list.

**Spec:** [2026-12-22-phone-accounts-actions-design.md](2026-12-22-phone-accounts-actions-design.md) (issue #5897).
The leader's answers on #5897 are under [Decisions](#decisions), cited as "decision N".

## Global Constraints

- The phone sends the Desktop's requests with the Desktop's fields, nothing new on the wire:
  `accounts_add {engine, creationId}`, `accounts_remove {id}`, `engine_sign_in {operationId, account, start: true |
  device: true | callback | code | cancel: true, left: true}`; an account's request never carries `engine`
  (`INVALID_REQUEST`). System default (the chat): `engine_sign_in {operationId, engine, folder?, …}`, never `account`.
  No daemon, CLI or backend change; #5895 maps its new `accounts_remove` refusal later.
- Times, as the Desktop's `AccountSignIn`: a look every 2 s; the page within 60 s; a callback or code taken within
  2 min; 15 min in all. An add whose service is late (`SERVICE_UNAVAILABLE`) is asked again after 1, 3 and 5 s, with the
  same `creationId` until one is answered.
- The catcher's bounds are the Desktop's, unchanged: 32 callers, 10 s each, a 16 KiB first line, a 128 KiB head, both
  loopbacks, only a `GET` on the page's path with the page's own `state`.
- Words are the Desktop's (`desktop/lib/accounts/account_lines.dart`, `sign_in_panel.dart`, `account_menu.dart`,
  `account_sign_in.dart`); buttons 1-2 words. An older Harness on the computer (`UNSUPPORTED`, an unknown type) is
  `Update Harness on <computer>.` (decision 8). A page the phone's own check refuses as maybe newer (`PAGE_NEWER`) is
  `Update Harness on this phone.` (decision 10).
- No page URL, callback, code, one-time code, `state` or account id in any log line, error line or measure. No sign-in
  frame is written (#5910's `worthLogging`), and the log writer masks `code`, `callback`, `userCode`, `codeUrl`,
  `user_code` and `device_code`, and each URL's query values (decision 9); an `accounts_` request or answer is
  written without an account's id or folder (`summaryOf`, `answerOf`); our own log lines name a failure only through
  `logToken` (Task 4). Nothing
  reaches the clipboard but what the person copies (Copy, Copy link). The page and the codes live in memory for the
  sheet's life (`AccountSignIn._stop` clears them).
- Phone sizes from the design doc's Phone section: 44-point touch targets, body 17, meta 13, side inset 16, capsule
  buttons, a sheet's top rounded at 12. Sheets go through `phoneSheetRoute` (`mobile/lib/phone/phone_sheet.dart`).
- Every redirect the phone catches, an account's, System default's or a pane's (`browser_callback`), goes through the one
  `RedirectCatcher`: taken only with the page's own `state`.
- Tests use fakes only (decision 7). They run from `mobile/` inside the repository (they read `../cli` and
  `../desktop`), touch no real account or daemon, use no fixed sleep (`fake_async`, completers), and open real
  sockets only inside `tester.runAsync`.
  `flutter analyze` stays at 0 issues outside `third_party/xterm`; Dart is formatted (`scripts/check-dart-format.py`).
- Platforms: the phone app on iOS and Android. The Desktop app's code is untouched (its design doc only).
- No new measures (decision 4). The pull request's body says so, and records the missing counts of an add, a sign-in
  and a removal as found, not done, for both apps.

## Review Focus

1. **The relay drops while the in-app browser covers the app** (Android pauses the app; iOS may lose the socket). The
   caught redirect is sent again every 2 s until the computer answers, within 2 min, and the sign-in ends `done`.
   Covered by Task 4 (`a redirect caught while the line is down is sent again until it is answered`).
2. **Two quick taps** on Add account, or Add account and then a row's Sign in: one `accounts_add`, one sheet. Covered by
   Task 8 (`Adding… holds the page; a second tap adds nothing`).
3. **The computer leaves the account, or goes off, while its sheet is open or finishing.** The sheet says the
   Desktop's `UNAVAILABLE` line; a sign-in left finishing is let go (`letGo`), not looked at for 15 minutes. Covered by
   Task 5 (`a sign-in left finishing is let go when its computer leaves`) and Task 6 (`no answer` case).
4. **The sheet leaves by a tap on the veil, a drag down or Android's back**, not by its Cancel: that is Cancel, one
   `cancel` with `left: true`, and none while finishing. Covered by Task 6 (`the veil and back are Cancel, once`).
5. **The largest text on the smallest phone**: the one-time code stays one line, the sheet's buttons wrap, a 64-character
   account name in the remove question and the sheet's title stays whole. Covered by Task 6 and Task 9 layout tests.

## Tasks at a glance

| Task | What | Effort | Depends on |
| --- | --- | --- | --- |
| 1 | A sign-in's frames log no code, callback, url or state: a receipt of #5910 | medium | none here; #5910 on `main` |
| 2 | The page check and the catcher, copied and held equal; the pane's catch takes only its page's `state` | xhigh | none |
| 3 | An account elsewhere, and the Desktop's words | high | none |
| 4 | The phone's `AccountSignIn` | xhigh | 2 |
| 5 | `AccountsController` adds, signs in and removes | xhigh | 3, 4 |
| 6 | The sign-in sheet | high | 3, 4 |
| 7 | A phone question that stays open while it works | medium | none |
| 8 | Add account, Sign in, Sign in again; the footer goes | high | 5, 6, 7 |
| 9 | Remove | high | 7, 8 |
| 10 | Sign in to X on Y, and the limit card's Sign in | high | 5, 9 |
| 11 | The chat's System default sign-in on the sheet; the old one goes | high | 2, 3, 5, 6 |
| 12 | Captures and the design doc | medium | 8, 9, 10, 11 |

Longest chain: 2 → 4 → 5 → 8 → 9 → 10 → 12 (seven tasks). Task 1 waits only for #5910 to be on `main`.

---

## Task 1: A sign-in's frames log no code, callback, url or state (a receipt of #5910)

**Effort:** medium (one test file). **Depends on:** none in this plan; #5910 on `main`.

The masking is #5910's (Builder03): one shared key list in both apps' log writers, the phone's included, was to hide
`code`, `callback`, `url`, `state`, `account`, `userCode` and `codeUrl` (what it hides as landed is below). This pull
request relies on it and changes no log writer. This task only pins that our sign-in's frames are covered. It is red
until #5910 is on `main`: before writing it, merge `origin/main` into the branch; if #5910 is not in yet, this task
waits for it (the other tasks do not), and the pull request is not opened before it is green.

**As landed (2026-12-22):** #5910 merged its shared list as `code`, `callback`, `userCode`, `codeUrl`, `user_code` and
`device_code`, without `url`, `state` and `account`, and its `WsConn.worthLogging` writes no line for any
`engine_sign_in*` frame. So the test below, which calls `summaryOf` directly, is not what keeps a sign-in out of the
log. Task 1 pins what does instead: no `engine_sign_in*` type our sign-in sends or receives is worth logging, through
both the send and the receive path, and `maskLogText` hides the code and `state` of the callback and code frames.

**Files:**
- Test: `mobile/test/ws_log_filter_test.dart`.

- [ ] **Step 1: Write the test** `test("a sign-in's frames log no code, callback, url or state (#5897, by #5910)")`:
  for each frame below, `WsConn.summaryOf('engine_sign_in', payload)` contains none of `c0de`, `c4llback`,
  `auth.openai.com`, `claude.com/cai`, `st4te`, `ABCD-EFGH`, `acct-1`:

  ```dart
  {'operationId': 'phone-1', 'account': 'acct-1', 'start': true},
  {'operationId': 'phone-1', 'account': 'acct-1', 'callback': 'http://localhost:1455/auth/callback?code=c0de&state=st4te'},
  {'operationId': 'phone-1', 'account': 'acct-1', 'code': 'c0de#st4te'},
  {'state': 'page', 'url': 'https://auth.openai.com/oauth/authorize?client_id=x&state=st4te'},
  {'state': 'page', 'url': 'https://claude.com/cai/oauth/authorize?state=st4te', 'codeUrl': 'https://claude.com/cai/oauth/authorize?state=st4te'},
  {'state': 'page', 'url': 'https://auth.openai.com/codex/device', 'userCode': 'ABCD-EFGH'},
  ```

- [ ] **Step 2: Run it.** From `mobile/`: `env -u TMUX flutter test test/ws_log_filter_test.dart`. Expected: PASS with
  #5910 on `main`; FAIL without it (then wait for #5910, as above).
- [ ] **Step 3: Commit** `A sign-in's frames log none of its secrets: a receipt of #5910 (#5897)`.

## Task 2: The page check and the catcher, copied from the Desktop and held equal; the pane catches with them

**Effort:** xhigh (security: these decide which page opens and which redirect is taken). **Depends on:** none.

**Files:**
- Create: `mobile/lib/accounts/sign_in_page.dart`: `desktop/lib/accounts/sign_in_page.dart` byte for byte.
- Create: `mobile/lib/accounts/redirect_catcher.dart`: `desktop/lib/accounts/redirect_catcher.dart` byte for byte (its
  only import, `../logging/app_log.dart`, is the phone's `appLog` with the same `info`/`debug`).
- Create: `mobile/test/sign_in_page_test.dart`: `desktop/test/sign_in_page_test.dart` with `package:harness/` →
  `package:harness_mobile/`; its group `the computer's own check has the same` reads `../cli/src/lib/engineSignIn.ts`.
- Create: `mobile/test/redirect_catcher_test.dart`: `desktop/test/redirect_catcher_test.dart`, same rename (the phone has
  `StreamAppLog` and `LogStream` too).
- Create: `mobile/test/sign_in_copies_test.dart`: the parity test.
- Modify: `scripts/ci-plan.py`: the `"mobile"` reads list (the one commented "The desktop files the phone's tests read",
  ~line 724) gains `cli/src/lib/engineSignIn.ts`, `desktop/lib/accounts/redirect_catcher.dart` and
  `desktop/lib/accounts/sign_in_page.dart`, with a comment naming the two phone tests.
- Test: `scripts/tests/test_ci_plan.py`: `test_a_desktop_file_the_phone_tests_read_runs_mobile_checks` gains the two
  Desktop files and `cli/src/lib/engineSignIn.ts` (whose selection includes `mobile`).
- Modify: `mobile/lib/phone/browser_handoff.dart`: its own `HttpServer`s on the redirect's port and its path-only
  `_caught` go; it waits through `RedirectCatcher.listen(page)` and `caught`. Its in-app browser calls become the two
  functions below, which `BrowserHandoff` takes as arguments.
- Create: `mobile/test/phone/browser_handoff_test.dart` (`BrowserHandoff` has no test today).

**Why a phone-side parity test, not a row in `desktop/test/p2p/mobile_parity_test.dart`:** the Desktop's `desktop-tests`
job checks out only the mobile files its workflow lists (`.github/workflows/ci.yml`, sparse checkout); adding two would
change a workflow (merged by hand after two security reviews). `mobile-checks` checks out everything, and
`scripts/ci-plan.py` makes a Desktop-only change to either file run it. `account_sign_in.dart` gets no parity test: the
phone's differs on purpose (Task 4); its tests are a port of the Desktop's.

**Interfaces:** Produces, unchanged from the Desktop: `enum SignInRefusal` (with `mayBeNewer`), `signInHosts`,
`signInPins`, `signInPagesOf(String engine, {required Object? url, required Object? codeUrl})`,
`devicePageOf(Object? page)`, `class RedirectCatcher` (`static Future<RedirectCatcher?> listen(Uri page)`,
`Future<String> get caught`, `Future<void> close()`, `@visibleForTesting static Duration patience`). And, in
`browser_handoff.dart`, the phone's one in-app browser, which Task 4 uses too:

```dart
/// Opens [page] in the in-app browser (`launchUrl(page, mode: LaunchMode.inAppBrowserView)`); false when it can't.
Future<bool> openInAppPage(Uri page);
/// Closes it (`closeInAppWebView()`); a failure is swallowed.
Future<void> closeInAppPage();

BrowserHandoff(AppNotifier notifier, {required void Function(String text) say,
    Future<bool> Function(Uri page) open = openInAppPage, Future<void> Function() closeBrowser = closeInAppPage});
```

What the pane's handoff does then: it copies the address and opens the page as today; it waits with
`RedirectCatcher.listen(page)` before opening (null: the page returns elsewhere, carries no `state`, or the port is
taken, so nothing is caught and the program's own address finishes by hand, as today for a taken port); its
`listenFor` (10 min) and a second `open` close the catcher; `caught` closes the browser once and goes to
`browser_callback` with today's 2-minute retry, or to `deliver` while the chat still passes one (Task 11 removes it).

- [ ] **Step 1: Write the failing tests.** The parity test, `mobile/test/sign_in_copies_test.dart`:

  ```dart
  // Literal paths: the planner's scan (test_every_desktop_file_the_phone_tests_read_selects_mobile) finds reads by them.
  const copies = {
    'lib/accounts/sign_in_page.dart': '../desktop/lib/accounts/sign_in_page.dart',
    'lib/accounts/redirect_catcher.dart': '../desktop/lib/accounts/redirect_catcher.dart',
  };
  for (final MapEntry(key: phone, value: desktop) in copies.entries) {
    test("the phone's $phone is the Desktop's, to the letter", () {
      expect(File(phone).readAsStringSync(), File(desktop).readAsStringSync(),
          reason: 'carry the change to both copies');
    });
  }
  ```

  Add the three paths to `test_a_desktop_file_the_phone_tests_read_runs_mobile_checks`.

  And `mobile/test/phone/browser_handoff_test.dart` (an `AppNotifier` subclass whose `browserCallback` records its
  calls and answers `{ok: true}`, as `connectors_page_test.dart`'s `_App`; fake `open` answering true and
  `closeBrowser` counting; real loopback sockets inside `runAsync`, on a port found free by binding port 0; the page
  `https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A<port>%2Fcallback&state=st4te`):
  - `test("a pane's redirect without its page's state is not taken")`: `GET /callback?code=c&state=other` and
    `GET /callback?code=c` are answered 404; no `browserCallback`, the browser still open (red today: the path alone
    is checked).
  - `test("a pane's redirect with its page's state goes to the computer, once")`: then
    `GET /callback?code=c&state=st4te` is answered 200; `closeBrowser` once; one
    `browserCallback('m', 'http://localhost:<port>/callback?code=c&state=st4te')`; a second caller is refused.
  - `test('a page that carries no state is not listened for, and still opens')`: the same page without `state`;
    connecting to the port is refused, and `open` was called (red today: it listens).
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/sign_in_copies_test.dart
  test/phone/browser_handoff_test.dart` (the phone's files are missing; the handoff takes a redirect without the
  `state`); `cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -I run_tests.py -v test_ci_plan.full_checkout_suite`
  and `python3 -I run_tests.py test_ci_plan` (the reads are not declared).
- [ ] **Step 3: Copy** the two library files and the two test files; add the three paths to `scripts/ci-plan.py`;
  move `BrowserHandoff` onto `RedirectCatcher` and the two browser functions (`phone_shell.dart` does not change).
- [ ] **Step 4: Run them to see them pass:** the four phone tests, `test/chat/` (the chat still catches through the
  handoff until Task 11), and both planner commands.
- [ ] **Step 5: Commit** `The phone checks a sign-in page and catches only its page's redirect, a pane's too (#5897)`.

## Task 3: An account elsewhere, and the Desktop's words for the three actions

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `mobile/lib/accounts/accounts_models.dart`.
- Modify: `mobile/lib/accounts/account_lines.dart` (adds only; `kAccountsFooter` goes in Task 8, with its last use).
- Test: `mobile/test/accounts_list_test.dart`, `mobile/test/account_lines_test.dart`.

**Interfaces** (produces; ports of `desktop/lib/accounts/accounts_models.dart:467-520` and `account_lines.dart`):
- `class AccountElsewhere { final String key; final int? number; final String? name; final List<String> computers; }`,
  read from `notHere` as the Desktop's `_from` (no `key`, no row).
- `EngineAccounts.notHere` (`List<AccountElsewhere>`, at most `_most`, once per key); `having` and `startingOn` keep it.
- `EngineAccounts without(String id)`: without that account; where it was `newAgents`, System default's id is.
- `EngineAccount.hasLogin` (`state != signedOut && state != missing`), as the Desktop's.
- `sealed class AccountToSignIn`; `AccountHere(EngineAccount account)`; `AccountNotHere(AccountElsewhere account)`.
- In `account_lines.dart`: `kSystemDefault` (the private `_systemDefault` made public), `kSignIn`, `kSignInAgain`,
  `kTryAgain`, `kAddAccount`, `kAdding`, `kRemove`, `kRemoving`, `kRemoveLine`, `kAccountRemoved` (and `updateError`
  uses it), `String removeTitle(EngineAccount)`, `String signsOutLine(String name)`, `String useAccountLine(String name)`,
  `String elsewhereName(AccountElsewhere)`, `String signInOnLine(AccountElsewhere, String computer)`,
  `String notAnsweringLine(String name)`, `kNotAnswering`, `String shellUnreadLine(String computer)`,
  `String addError(Object? error, AccountEngine engine, String computer)`,
  `String removeError(Map<String, dynamic> answer, EngineAccount account, String computer, String? Function(String agentId) agentName)`.
  The phone passes the code where the Desktop passes the answer (as its `updateError` already does), but for
  `removeError`, which reads `agents`.

- [ ] **Step 1: Write the failing tests.**
  - `accounts_list_test.dart`: `test('an account signed in on another computer only is read, once')`: a list whose
    Claude engine has `notHere: [{'key': 'team', 'number': 3, 'name': 'Team', 'computers': ['n']}, {'key': 'team'},
    {'name': 'no key'}]` gives one `AccountElsewhere` (`key: team`, `name: Team`, `computers: ['n']`).
    `test('without an account, and System default for new agents where it was theirs')`: `without('a')` on a list
    with `newAgents: 'a'` has no `a` and `newAgents` System default's id.
  - `account_lines_test.dart`, `test("an add's and a removal's refusals, in the Desktop's words")`:

    | call | line |
    | --- | --- |
    | `addError('TOO_MANY', claude, 'Mac Studio')` | `Claude Code has 32 accounts already.` |
    | `addError('UNREACHABLE', …)` | `Mac Studio isn't reachable.` |
    | `addError('UNSUPPORTED', …)` | `Update Harness on Mac Studio.` |
    | `addError('INTERNAL', …)` | `Couldn't add the account. Try again.` |
    | `removeError({'error': 'IN_USE', 'agents': ['a1', 'a2']}, work, …, (id) => {'a1': 'Fix login'}[id])` | `Work is in use by Fix login and 1 more.` |
    | the same, no name known | `Work is in use by 2 agents.` |
    | `{'error': 'IN_USE'}` | `Work is in use.` |
    | `{'error': 'SIGN_OUT_FAILED'}` | `Work is still signed in, so it stays. Try again.` |
    | `{'error': 'INTERNAL'}` | `Couldn't remove Work. Try again.` |

    and `signInOnLine(team, 'Laptop')` is `Sign in to Team on Laptop`; `removeTitle(work)` is `Remove Work?`.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/accounts_list_test.dart test/account_lines_test.dart`.
- [ ] **Step 3: Implement** the models and the words.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `The phone reads an account signed in elsewhere, and has the Desktop's words to add, sign in and remove (#5897)`.

## Task 4: The phone's AccountSignIn

**Effort:** xhigh (concurrency, security). **Depends on:** Task 2 (page check, catcher, `openInAppPage`,
`closeInAppPage`).

**Files:**
- Create: `mobile/lib/accounts/account_sign_in.dart`.
- Create: `mobile/test/account_sign_in_test.dart`.
- Modify: `mobile/lib/logging/redact.dart`: adds `logToken` only (#5910 changes this file's key list; merge `main`
  first and keep both).
- Test: `mobile/test/logging/redact_test.dart`.

`String logToken(Object? value)`: [value] itself when it is a string matching `^[A-Za-z0-9_.:-]{1,64}$`, else
`<N chars>` (the Desktop's, `desktop/lib/logging/redact.dart:70`).

**Interfaces** (produces; the Desktop's `desktop/lib/accounts/account_sign_in.dart`, but where listed below):

```dart
typedef SignInAsk = Future<Map<String, dynamic>> Function(Map<String, dynamic> payload);
enum SignInStep { opening, browser, code, device, finishing, done, failed }
enum SignInNote { notOpened, copied, notCopied }

class AccountSignIn extends ChangeNotifier {
  /// [accountId] null signs System default in, by [engine], trusting [folder] once done.
  AccountSignIn({
    required String engine, required String? accountId, required SignInAsk ask, String? folder,
    Future<bool> Function(Uri page) open = openInAppPage,
    Future<void> Function() closeBrowser = closeInAppPage,
    Future<RedirectCatcher?> Function(Uri page) listen = RedirectCatcher.listen,
    Future<void> Function(String text) copy = _toClipboard,
    VoidCallback? onOver,
  });
  static const lookEvery = Duration(seconds: 2), opensWithin = Duration(seconds: 60),
      takesWithin = Duration(minutes: 2), lasts = Duration(minutes: 15);
  String get engine; String? get accountId;
  SignInStep get step; String? get userCode; String? get failure; SignInNote? get note; bool get offersLink;
  bool get isLeft;
  Future<void> start(); Future<void> openPage(); Future<void> copyLink(); Future<void> submitCode(String code);
  Future<void> cancel(); void letGo(); @override void dispose();
}
/// How a Codex System default sign-in fails when this phone can't catch its redirect (decision 2).
const kNotCaught = 'NOT_CAUGHT';
```

What differs from the Desktop's, and only this:
1. **Never `here`.** Every page is listened for before it opens (`listen`), or goes by a code; the answer's `opened` is
   not read; the page always opens in the in-app browser. The `here` branches and their tests go.
2. **The caught redirect closes the in-app browser** (`closeBrowser`, once) before it is sent as `callback`.
3. **System default** (`accountId == null`): each request carries `engine` and, when given, `folder`, never `account`
   (the daemon's `engine_sign_in` without `account`, `cli/src/lib/engineSignIn.ts:403-418`, trusts `folder` once
   `done`). The daemon refuses `device` without an account (`engineSignIn.ts:450`), and, in that path, a look at a
   sign-in it no longer has *starts a new login* (`engineSignIn.ts:437-456`): an account's look gets
   `SIGN_IN_EXPIRED` instead. So, for System default alone (decisions 1 and 2):
   - no look is sent while the page is open (`browser`, `code`); looks resume once a callback or a code is sent;
   - a look answered `starting`, or a second `page`, after a page was shown ends it as `SIGN_IN_EXPIRED`, with one
     cancel (which ends the login the look started);
   - a Codex page that can't be caught fails at once (`_giveUp(kNotCaught)`: one cancel), and
     `offersLink`/`copyLink` offer nothing for Codex; Claude Code takes the code way as an account does.
4. **Operation id** `phone-<32 hex>` (`Random.secure`).
5. **Logs** as the Desktop's, through `logToken`: `sign-in · <engine> · <step>`, `· page refused · <reason>`,
   `· <code>`; never a page, a code or a line of the computer's.
6. **A refused page that may be newer** (`SignInRefusal.mayBeNewer`) fails as `PAGE_NEWER` with no line, which the
   sheet says as `Update Harness on this phone.` (Task 6, decision 10): the phone's own check refused it, so the phone
   is the older one. The Desktop's `Update Harness on this computer, then try again.` is not used. A page that is not
   the engine's keeps the Desktop's line.

- [ ] **Step 1: Write the failing tests** in `mobile/test/account_sign_in_test.dart`: port `desktop/test/account_sign_in_test.dart`'s
  groups `another computer`, `a taken port`, `the line`, `failed`, `a page that is not the engine's own is not opened`,
  `cancel`, `leaving the screen` and `with this computer's own port, browser and clipboard` (its browser is the
  injected `open`; the catch goes through a real `RedirectCatcher` on a free loopback port, inside `runAsync`), and
  the failure-log test; drop `this computer`. Add:
  - `test('the caught redirect closes the in-app browser once, then is sent as callback')`.
  - `test('a redirect caught while the line is down is sent again until it is answered')`: after the catch, `ask`
    answers `{error: UNAVAILABLE}` twice, then `{state: checking}`, then `{state: done}`; with `fake_async`, three
    `callback` requests 2 s apart, then `step == done` (Review Focus 1).
  - group `System default`:
    - `test('every request names its engine and folder, never an account')`: `accountId: null, folder: '/w/p'`; each
      payload has `engine: 'claude'`, `folder: '/w/p'`, no `account`; the first has `start: true`.
    - `test('nothing is asked while its page is open')`: after `browser`, 30 s of `fake_async` add no request.
    - `test('a look answered starting after its page ends it as expired, with one cancel')`: after a code is sent and
      answered `checking`, a look answers `{state: starting}` → `step == failed`, `failure == 'SIGN_IN_EXPIRED'`, one
      payload with `cancel: true`.
    - `test('a second page after its page ends it as expired, with one cancel')`.
    - `test("Codex's page that can't be caught asks for no device")`: `listen` answers null → `step == failed`,
      `failure == 'NOT_CAUGHT'`, no payload has `device`, one payload has `cancel: true`; with a catcher, `offersLink`
      is false in `browser`.
  - `test('a page that may come from a newer Harness fails as PAGE_NEWER')` (a Claude page with another `client_id`:
    `failure == 'PAGE_NEWER'`, nothing opened, one cancel).
  - In `redact_test.dart`, `test('a code is logged as itself only when it is a token')`:
    `logToken('SIGN_IN_EXPIRED')` is `SIGN_IN_EXPIRED`; `logToken('Claude did not take it')` is `<22 chars>`.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/account_sign_in_test.dart
  test/logging/redact_test.dart` (no such file under `lib/`; `logToken` is not defined).
- [ ] **Step 3: Implement** by porting the Desktop's file with the six differences, each with a comment saying why.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `The phone signs an account in by the Desktop's protocol, and System default by its engine (#5897)`.

## Task 5: AccountsController adds, signs in and removes

**Effort:** xhigh (concurrency: one add per creation id, sign-ins that outlive their sheet). **Depends on:** Task 3,
Task 4.

**Files:**
- Modify: `mobile/lib/accounts/accounts_controller.dart`.
- Modify: `mobile/lib/accounts/accounts_models.dart`: `AccountChoice.signsIn` becomes a field the controller sets.
- Modify: `mobile/lib/state/app_state.dart`: the controller's new `agentName` (`stateOf(machineId)?.agents` by id,
  `?.displayName`), and `_askAccounts` keeps a refusal's `detail` (add `'detail': ?failure.detail` if
  `failure.payload` lacks it).
- Modify: `mobile/lib/ws/ws_conn.dart`: `summaryOf('accounts_remove', …)` is `{id: <redacted>}` (an account's id is in
  no line, #5661; #5910's list has neither `account` nor `id`).
- Test: `mobile/test/accounts_list_test.dart`, `mobile/test/accounts_controller_test.dart`,
  `mobile/test/ws_log_filter_test.dart`.

**Interfaces** (produces; ports of the Desktop's `add` 371-397, `signIn` 399-419, `remove` 435-458, `signInOffered` ~586):

```dart
typedef SignInAsked = ({String machineId, AccountEngine engine, AccountElsewhere account});
typedef SignInFinder = SignInAsked? Function();

AccountsController({…, String? Function(String machineId, String agentId)? agentName});
/// Adds a folder there, not signed in yet. Asked again before an id came, it is the same one.
Future<({String? id, String? error})> add(String machineId, AccountEngine engine);
/// The account [id] there, or with none System default. Its sheet disposes it. Once over, an account is read again
/// (`accounts_list {refresh: id}`), then [onOver] is told.
AccountSignIn signIn(String machineId, AccountEngine engine, String? id, {String? folder, VoidCallback? onOver});
/// The one way the phone asks `engine_sign_in`: a computer out of reach answers `{error: UNAVAILABLE}`.
Future<Map<String, dynamic>> askSignIn(String machineId, Map<String, dynamic> payload);
/// Null once removed (or gone already), else the line to show.
Future<String?> remove(String machineId, EngineAccount account);
SignInFinder? signInOffered(AccountChoice shown);
```

Behaviour beside the Desktop's: an ask of a computer that can't be asked (`_canAsk` false) answers
`{error: UNREACHABLE}` without asking; a removal shows the account gone at once (`without`, `asked = ++_asked`) and reads
the list afresh; `machineGone`, `reset` and `dispose` let go the sign-ins of that computer (or all), as the Desktop's
`_letSignInsGo`; `reset` forgets the adds' creation ids. `signsIn` is the Desktop's rule:
`why == signedOut && (state.isOffer || !(to?.hasLogin ?? false))`, `to` being the account `state.to` names there.

- [ ] **Step 1: Write the failing tests.** In `accounts_list_test.dart` (its two-computer `_Fixture`):
  - group `an add`: `test('asked again before it answered, it is the same creationId; answered, the list is read afresh')`;
    `test('one whose service is late is asked again after 1, 3 and 5 s')` (`fake_async`);
    `test('one refused says why')` (`TOO_MANY`, and `UNREACHABLE` also read again);
    `test('of a computer away it asks nothing and says it is not reachable')`.
  - group `a removal`: `test('the account is gone at once, also one gone already, and the list read afresh')`
    (`ok` and `NOT_FOUND`); `test('one refused keeps the account and says why, naming an agent')`
    (`IN_USE {agents: [a1, a2]}`, `agentName` a1 → `Fix login`: `Work is in use by Fix login and 1 more.`).
  - group `a sign-in`: `test('it asks engine_sign_in of its computer with the account, and reads that account once over')`
    (payloads to `m` of type `engine_sign_in`, `account: 'a'`, no `engine`; after `cancel` and `dispose`,
    `accounts_list {refresh: 'a'}`); `test('a computer out of reach is UNAVAILABLE to it')`;
    `test('a sign-in left finishing is let go when its computer leaves')` (Review Focus 3: `machineGone('m')` → no
    more requests after 10 s of `fake_async`).
  - In `accounts_controller_test.dart`: `test("an account only another computer has is found for the limit's Sign in once a list has it")`;
    `test('a refused switch to an account signed in since offers the switch, not a sign-in')`.
  - In `ws_log_filter_test.dart`, `an account's id is in no line (#5661)` gains `('accounts_remove', {'id': 'id-acc'})`.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/accounts_list_test.dart
  test/accounts_controller_test.dart test/ws_log_filter_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass,** and `test/accounts_page_test.dart`, `test/account_choice_test.dart` still pass.
- [ ] **Step 5: Commit** `The phone's accounts add, sign in and remove through the computer, as the Desktop's (#5897)`.

## Task 6: The sign-in sheet

**Effort:** high. **Depends on:** Task 3 (words), Task 4.

**Files:**
- Create: `mobile/lib/accounts/sign_in_sheet.dart`.
- Create: `mobile/test/sign_in_sheet_test.dart`.

**Interfaces:**

```dart
/// Starts [signIn] in a sheet over the page and disposes it as the sheet goes. True once signed in. [accountName]: an
/// account there already; null for one being added.
Future<bool> showSignInSheet(BuildContext context,
    {required AccountSignIn signIn, required String machineName, String? accountName});
```

A port of `desktop/lib/settings/sections/accounts/sign_in_panel.dart` on `phoneSheetRoute<bool>` (the route
`showPhoneSheet` pushes, for content of its own), at the phone's sizes:
- Title: `Sign in to <accountName> · <machine>`, or `Add <Claude Code|Codex> account · <machine>`.
- Footer line (live region, meta size): `Opening the sign-in page…`, `Waiting for <machine>…`, `Finishing…`; then Cancel,
  which reads Close while finishing, done or failed; `Try again` after a failure but `ACCOUNT_NOT_FOUND`.
- `browser`: `Sign in with your browser`, `Use <name>.` or `Use the account you want to add.`, `Open again`, `Copy link`.
- `code`: a field labelled `Paste the code from the page` (focused, no autocorrect; Done sends it), `Copy link` while
  offered.
- `device`: `Open the page and enter this code`, the code in `AppType.display` on one line (scaled down to fit, read
  letter by letter), `Copy`, `Open page`, `Copy link` while offered.
- `Copied` / `Couldn’t copy. Try again` after a copy; `Could not open the browser. Copy the link.` in error colour.
- The failure line, the Desktop's `_failureLine`, here as `signInFailureLine` in this file:

  | failure | line (machine Mac Studio, Claude Code, account Work) |
  | --- | --- |
  | `ACCOUNT_NOT_FOUND` | `That account was removed.` |
  | `NOT_ANSWERING` | `Couldn't reach Work's folder. Try again.` (no name: `Couldn't reach that folder. Try again.`) |
  | `SHELL_NOT_READ` | `Couldn't read your shell's setup on Mac Studio. Try again.` |
  | `ENGINE_UNAVAILABLE` | `Claude Code isn't installed on Mac Studio.` |
  | `ENGINE_LAUNCH_REFUSED` | `Harness can't start Claude Code on Mac Studio.` |
  | `SIGN_IN_BUSY` | `Too many sign-ins. Wait a minute.` |
  | `UNAVAILABLE` | `Mac Studio isn't reachable.` |
  | `INVALID_REQUEST`, `UNSUPPORTED`, `UNKNOWN_TYPE`, `E2EE_REQUIRED` | `Update Harness on Mac Studio.` |
  | `PAGE_NEWER` | `Update Harness on this phone.` |
  | `NOT_CAUGHT` (Codex) | `Couldn't sign in to Codex from this phone. Sign in on Mac Studio.` |
  | a line with a space (the engine's own, a refused page's) | as it is |
  | any other | `The sign-in ended on Mac Studio.` |

- Leaving by the veil, a drag or Android's back is Cancel (the sheet's `dispose` disposes the sign-in, which cancels
  unless it is finishing).

- [ ] **Step 1: Write the failing widget tests** (a fake `ask` scripted per test, fake `open`, `listen`, `copy`;
  `tapAndWait`/`frames` from `phone_edge/edge_fixture.dart`):
  `opening: what it says, and Cancel sends one cancel with left`;
  `browser: its lines, Open again opens the page again, Copy link`;
  `a page that fails the check opens nothing and says whose it isn't` (and `Update Harness on this phone.` for a
  `client` refusal);
  `code: Copy link says Copied; the pasted code goes without its spaces`;
  `device: the code, its Copy, and Open page`;
  `a browser that does not open says so`;
  `finishing: Close leaves it to the computer` (no cancel sent);
  `failed: each code's line, and Try again but where a second try ends the same` (the table above; none for
  `ACCOUNT_NOT_FOUND`, `PAGE_NEWER`, `NOT_CAUGHT`);
  `done closes the sheet, answering true`;
  `the veil and back are Cancel, once` (Review Focus 4);
  `it holds at every text size on every phone` (Review Focus 5: `phones` × `textScales` of
  `phone_edge/edge_fixture.dart`, a 64-character account name; no overflow, the code on one line).
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/sign_in_sheet_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `The phone shows an account's sign-in in a sheet, one step at a time (#5897)`.

## Task 7: A phone question that stays open while it works

**Effort:** medium (one file). **Depends on:** none.

**Files:**
- Modify: `mobile/lib/phone/phone_sheet.dart` (`confirmPhoneAction`, `_ConfirmDialog`).
- Create: `mobile/test/phone/confirm_phone_action_test.dart`.

**Interfaces:** `confirmPhoneAction` gains three optional arguments; its callers do not change:

```dart
Future<bool> confirmPhoneAction(BuildContext context, {required String title, required String message,
    required String confirmLabel, IconData icon = LucideIcons.triangleAlert300, String? detail,
    Future<String?> Function()? run, String? working, bool danger = true});
```

With [run], the action keeps the question open: [working] shows in its place, the action goes and Cancel reads Close;
`null` from [run] closes it, answering true; a line stays under the message in the error colour, with the action back.
Close while it works answers false and the work goes on (the Desktop's `_Confirm`). `danger: false` draws the mark and
the action in the accent, as the Desktop's Sign in again question is no danger.

- [ ] **Step 1: Write the failing tests:** `with run, it stays open while it works and says so`;
  `a refusal stays in the question, and the action can be pressed again`; `Close while it works answers false`;
  `with danger false nothing is red`.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/phone/confirm_phone_action_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass,** and the tests of its callers (`test/phone/`, `test/phone_edge/`).
- [ ] **Step 5: Commit** `A phone question can stay open while its action works (#5897)`.

## Task 8: Add account, Sign in and Sign in again on the Accounts page; the footer goes

**Effort:** high. **Depends on:** Task 5, Task 6, Task 7.

**Files:**
- Modify: `mobile/lib/phone/accounts_page.dart`.
- Modify: `mobile/lib/accounts/account_lines.dart`: `kAccountsFooter` goes.
- Modify: `mobile/test/accounts_list_fixture.dart`: `FakeAccounts` learns `accounts_add` and `engine_sign_in`.
- Create: `mobile/test/accounts_actions_test.dart`: the click-through.
- Modify: `mobile/test/accounts_page_test.dart`: `only what can be done is offered` lists `Sign in again`.

**Interfaces:**
- Consumes `AccountsController.add`, `signIn`; `showSignInSheet`; `confirmPhoneAction(danger: false)`.
- `FakeAccounts` gains:

  ```dart
  /// What engine_sign_in answers, in turn; the last again once they run out.
  List<Json> signIns = [];
  /// In place of an add's own answer, or thrown.
  Object? onAdd;
  /// The folders made, by creation id: one per id, however often it is asked.
  final made = <String, String>{};
  Json answerAdd(Json payload);
  Json answerSignIn(Json payload);
  ```

  An answer `{state: done}` puts a folder that was made into its engine's list, signed in (`accountJson(id, number: …)`).

What the page does:
- Each engine's heading has `Add account` (`LucideIcons.plus300`) at its end; `Adding…` while its add runs, and every
  other action on the page is off meanwhile (row taps, the other buttons); a refusal shows under it, in the error colour.
  Then the sheet opens for the new account (`accountName: null`).
- An added row that is signed out has `Sign in` (`SettingsRow.trailing`), which opens the sheet titled with its name
  (none while nobody has signed in there yet, as the Desktop's). System default's row has none.
- A row's sheet has `Sign in again` (`LucideIcons.logIn300`) after Rename, for an added account whose folder isn't
  missing. A Codex account that is not signed out asks first: `Sign in again`, the computer, `This signs <name> out
  until you finish.`, `Sign in` (`danger: false`).
- One press at a time: a second press while one runs, its sheet included, starts nothing.
- `Add, sign in or remove on a computer.` goes.

- [ ] **Step 1: Write the failing tests** in `accounts_actions_test.dart` (the `phone()` rig of `accounts_page_test.dart`,
  pages answered with Claude's code page, `plugins.flutter.io/url_launcher` mocked as
  `phone_edge/welcome_behavior_test.dart` does):
  - `Add account adds one on that computer and opens its sign-in`: tap `Add account` under Mac Studio's Claude Code →
    one `accounts_add {engine: claude, creationId}` → `Add Claude Code account · Mac Studio` → paste a code → done →
    the sheet is gone and the list shows the new account.
  - `Adding… holds the page; a second tap adds nothing` (Review Focus 2; the add held by a completer).
  - `an add refused says why under its button` (`TOO_MANY`: `Claude Code has 32 accounts already.`).
  - `a signed-out account has Sign in, which opens its sign-in` (`Account 3` → `Sign in to Account 3 · Mac Studio`,
    `engine_sign_in {account: 'third', start: true}`).
  - `Sign in again: Codex asks first, and Cancel there signs nothing in`.
  - `the footer is gone`: `find.text('Add, sign in or remove on a computer.')` finds nothing.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/accounts_actions_test.dart test/accounts_page_test.dart`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass,** and every `test/account*` file.
- [ ] **Step 5: Commit** `The phone adds an account and signs it in from Settings ▸ Accounts (#5897)`.

## Task 9: Remove on the Accounts page

**Effort:** high. **Depends on:** Task 8 (same files), Task 7.

**Files:**
- Modify: `mobile/lib/phone/accounts_page.dart`.
- Modify: `mobile/test/accounts_list_fixture.dart`: `Object? onRemove; Json answerRemove(Json payload)` (removes by id,
  refuses `NOT_FOUND` for none).
- Test: `mobile/test/accounts_actions_test.dart`, `mobile/test/accounts_page_test.dart` (`Remove…` in the offered list;
  none for System default).

**Behaviour:** an added account's sheet ends with a card of its own holding `Remove…` (`LucideIcons.trash2300`,
destructive). It asks `confirmPhoneAction(title: removeTitle(account), detail: <computer>, message: kRemoveLine,
confirmLabel: kRemove, icon: LucideIcons.trash2300, run: () => accounts.remove(machineId, account), working: kRemoving)`.

- [ ] **Step 1: Write the failing tests:**
  - `Remove… asks, says Removing… while it works, and the row goes` (the answer held: `Removing…` and `Close` show;
    then `{ok: true}`: the question closes, the row is gone, one `accounts_remove {id: 'side'}`).
  - `one gone already is gone` (`NOT_FOUND`).
  - `a refusal stays in the question, naming the agent as the phone does` (`IN_USE {agents: ['a1', 'a2']}` with agent
    `a1` on Mac Studio: `Side is in use by <its displayName> and 1 more.`; `SIGN_OUT_FAILED`:
    `Side is still signed in, so it stays. Try again.`).
  - `the question holds a 64-character name at the largest text` (Review Focus 5).
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `The phone removes an account, asking first (#5897)`.

## Task 10: Sign in to X on Y, and the limit card's Sign in

**Effort:** high. **Depends on:** Task 9 (same files), Task 5.

**Files:**
- Modify: `mobile/lib/phone/accounts_page.dart`: `notHere` rows; `opensOn`, `signInTo`.
- Modify: `mobile/lib/accounts/account_choice_card.dart`: `Sign in`.
- Modify: `mobile/test/accounts_list_fixture.dart`: `final notHere = <String, List<Json>>{}`, listed per engine.
- Test: `mobile/test/accounts_actions_test.dart`, `mobile/test/account_choice_test.dart`.

**Interfaces:**
- `AccountsPage({super.key, required AppNotifier notifier, String? opensOn, SignInFinder? signInTo})`: [opensOn]'s
  section is scrolled into view as the page opens; [signInTo] begins once its account is found, as each list comes, and
  never after the person touched the page (a pointer down drops it), as the Desktop's `AccountsScreen._beginAsked` and
  `SettingsScreen` do.
- Consumes `AccountsController.signInOffered`, `AccountChoice.signsIn` (Task 5).

**Behaviour:**
- After an engine's accounts, each `notHere` account is a row `Sign in to <name> on <computer>` with `Sign in`; it adds
  the account on that computer, then opens `Sign in to <name> · <computer>`.
- The limit card (`AccountChoiceCard`), where `choice.signsIn` and the engine switches agents: `Sign in` (main) and
  `Not now`. It pushes `AccountsPage(notifier, opensOn: machineId, signInTo: notifier.accounts.signInOffered(choice))`.
  As on the Desktop, an account that is on that computer (`state.to` set) opens the page at it with nothing begun; one
  only another computer has begins its sign-in (decision 3).

- [ ] **Step 1: Write the failing tests:**
  - `an account signed in on another computer only has Sign in to Team on Mac Studio, which adds it there and signs it in`.
  - In `account_choice_test.dart`, `what cannot be switched from here has its line and Not now` loses its `signed_out`
    case, and a new test, `at a limit, Sign in opens that computer's accounts`: buttons `Sign in`, `Not now`; the tap
    shows `AccountsPage` with Mac Studio's section in view, and no `accounts_add`.
  - `at a limit, the account of another computer is signed in to from the card`: `notHere` Team, the choices' `to:
    'Team'` → `Sign in to Team · studio`, one add.
  - `it begins once a list has it, and not after the person touched the page` (ports of the Desktop's
    `at a limit, Sign in to an account its computer was not told of yet` group).
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `The phone signs in an account another computer has, also from an agent's limit (#5897)`.

## Task 11: The chat's System default sign-in moves onto the sheet; the old one goes

**Effort:** high. **Depends on:** Task 2 (`browser_handoff.dart`), Task 3 (`kSystemDefault`), Task 5, Task 6.

**Files:**
- Modify: `mobile/lib/chat/engine_sign_in.dart`: `EngineSignIn` and `_Refused` go. `EngineSignInPanel` stays as the
  chat's line and button; its `Sign in` opens the sheet, `Continue` finishes the setup.
- Modify: `mobile/lib/phone/terminal_page.dart`: `_engineSignIn`, `_signInFor` and their dispose go; the panel is built
  with the agent's machine, id, engine and folder.
- Modify: `mobile/lib/phone/browser_handoff.dart`: `open`'s `deliver` and its branch go, with the doc lines that name
  the chat (a pane's page keeps `browser_callback` through Task 2's catcher).
- Modify: `mobile/lib/state/app_state.dart`: `engineSignIn` goes (`AccountsController.askSignIn` is the one way).
- Modify: `mobile/lib/terminal/claude_first_run.dart`: its pointer to the chat's sign-in.
- Test: rewrite `mobile/test/chat/engine_sign_in_test.dart`; `mobile/test/chat/engine_sign_in_page_test.dart` keeps
  passing.

**Interfaces:**

```dart
class EngineSignInPanel extends StatefulWidget {
  const EngineSignInPanel({super.key, required AppNotifier notifier, required String machineId,
      required String agentId, required String engine, required String engineName, required String machineName,
      String? folder, bool setup = false, bool checking = false});
}
/// Its engines read again until they say signed in (3 tries, as today), then the harness started again.
Future<void> startAfterSignIn(AppNotifier notifier, String machineId, String agentId);
```

`Sign in` opens `showSignInSheet(signIn: notifier.accounts.signIn(machineId, engine, null, folder: folder, onOver: …),
machineName: …, accountName: kSystemDefault)`, so the title is `Sign in to System default · <computer>` (decision 6);
once it is over at `done`, also when the sheet
was closed while finishing, `startAfterSignIn` runs. `Continue` sends `{engine, folder?, firstRun: true}` through
`askSignIn` (`Starting…` meanwhile; a refusal shows its `detail`, or `Update Harness on <machine>.` for an older Harness),
then `startAfterSignIn`.

- [ ] **Step 1: Write the failing tests** in `engine_sign_in_test.dart` (the `TerminalPage` rig of
  `engine_sign_in_page_test.dart`):
  - `Sign in opens the checked sheet, which signs System default in by its engine and folder`: the sheet reads
    `Sign in to System default · <the agent's computer>`; payloads of `engine_sign_in` have `engine: 'claude'`,
    `folder` the agent's cwd, no `account`.
  - `a page that is not Claude's is not opened`: the old test's page (`https://claude.com/cai/oauth/authorize?redirect_uri=…`,
    no `client_id`) → `That sign-in page isn't Claude's. Try again.`, and the launcher was not called.
  - `nothing is put on the clipboard as the page opens` (the old one copied the page).
  - `once signed in, the engines are read again and the harness starts again`.
  - `Continue finishes the setup, then starts the harness again; a refusal says why`.
- [ ] **Step 2: Run them to see them fail.** `env -u TMUX flutter test test/chat/`.
- [ ] **Step 3: Implement,** removing the old code in the same commit.
- [ ] **Step 4: Run them to see them pass,** and `grep -rn "EngineSignIn\b\|engineSignIn(\|deliver:" mobile/lib mobile/test`
  finds nothing.
- [ ] **Step 5: Commit** `The chat signs System default in on the checked sheet; the unchecked sign-in goes (#5897)`.

## Task 12: Captures of each new state, and the design doc

**Effort:** medium. **Depends on:** Task 8, Task 9, Task 10, Task 11. No behaviour changes: no red test, one commit.

**Files:**
- Create: `mobile/test/phone_edge/accounts_actions_shots_test.dart`: as `account_profile_shots_test.dart`, written to
  `$ACCOUNTS_ACTIONS_SHOTS` and skipped without it; 390 × 844, light and dark.
- Modify: `desktop/design/desktop-design-system.md`, Phone section: a `**Phone accounts**` paragraph after
  `**Phone agent's account**`.

States captured: the page with `Add account`, a signed-out row's `Sign in` and a `Sign in to Team on Mac Studio` row;
`Adding…` with an add's refusal; a row's sheet with `Sign in again` and `Remove…`; the sheet's `opening`, `browser`,
`code`, `device`, `finishing` and `failed`; Codex's Sign in again question; the remove question, `Removing…` and an
`IN_USE` refusal; the limit card with `Sign in`; the chat's panel.

The paragraph says, in the doc's style: where each action is and what it says, that every sign-in is one sheet on the
phone's sheet route with the Desktop panel's steps and words, that the page opens in the in-app browser and the redirect
is caught on the phone or the sign-in goes by a code, that leaving the sheet any way is Cancel, that the remove question
stays open while it works and that Sign in again's question is no danger, and that the footer is gone.

- [ ] **Step 1:** Write the capture test; run it on a Mac:
  `ACCOUNTS_ACTIONS_SHOTS=<folder> env -u TMUX flutter test test/phone_edge/accounts_actions_shots_test.dart`; look at
  every picture in both themes.
- [ ] **Step 2:** Write the paragraph.
- [ ] **Step 3: Commit** `The design doc and captures for the phone's account actions (#5897)`.

---

## Task 13: The Connectors page catches its redirect with the same catcher, only with its page's state

Added on the leader's word (#5897, the same cause as the pane's catch in Task 2). Effort: high. Depends on: Task 2.

**Files:**
- Modify: `mobile/lib/phone/connectors_page.dart` (`_catchRedirect`, `_loopback` and their caller)
- Test: `mobile/test/connectors_page_test.dart`

Today `_catchRedirect` binds IPv4 only and takes any `/callback` on the redirect's port, without the page's `state`,
then hands it to `connectors {action: callback}`. It moves onto `RedirectCatcher` (Task 2's copy in
`mobile/lib/accounts/redirect_catcher.dart`), as the pane's handoff did: both loopbacks, the page's `state` required,
the catcher's limits, the browser closed and the caught URL delivered once. The page answer and the "back in front"
delivery keep their behaviour; a busy port keeps its line.

- [ ] **Red** (commit alone): click-through tests in `connectors_page_test.dart`: a redirect on the port without the
  page's `state` is not taken (no `connectors {action: callback}` sent; answered 404); one with the right `state`
  is delivered once; a page whose URL has no `state` is not listened for (the flow says it can't finish here). Run
  them on the old code and see them fail for that reason.
- [ ] **Green:** `_catchRedirect` built on `RedirectCatcher`; `_loopback` gone if the catcher's own check replaces it.
- [ ] `flutter test --no-pub -j 4 test/connectors_page_test.dart test/redirect_catcher_test.dart`, format, analyze.

## Task 14: A sign-in says done before it says it is over

Found by Task 11. Effort: medium. Depends on: Tasks 4 and 11. No shared file with Tasks 9 and 10.

**Files:** Modify `mobile/lib/accounts/account_sign_in.dart` (the `'done'` answer) and `mobile/lib/chat/engine_sign_in.dart`
(the one-microtask wait that works around it). Test: `mobile/test/account_sign_in_test.dart`,
`mobile/test/chat/engine_sign_in_test.dart`.

In the `'done'` case `_stop()` runs before `_go(SignInStep.done)`, so `onOver` of a sign-in left finishing runs while
its step still reads `finishing`, and done and failed look alike there. The chat checks the step a microtask later.

- [ ] **Red** (alone): `onOver of a sign-in left finishing sees its step done` in `account_sign_in_test.dart`.
- [ ] **Green:** the step is `done` before `onOver` runs (the Desktop's order is checked and kept if it differs only
  because the Desktop has no such reader; say so in a comment). The chat's microtask wait and its comment go; its tests
  stay green.

## Verification

**PR CI** runs `mobile-checks` (every phone test, and formatting), `process-checks` (the planner's tests, for
`scripts/ci-plan.py`) and `cross-read-scan` (the new reads of `../desktop` and `../cli`).

**Local, before the pull request,** from a clean checkout of the branch, with `origin/main` merged in and #5910 in it
(Task 1's receipt; if #5910 is not on `main` yet, the pull request waits for it):
- `cd mobile && flutter analyze` (0 issues outside `third_party/xterm`) and `env -u TMUX flutter test` (all of it).
- `python3 scripts/check-dart-format.py mobile`.
- `cd scripts/tests && CROSS_READ_SCAN_REQUIRED=1 python3 -I run_tests.py -v test_ci_plan.full_checkout_suite`, and
  `python3 -I run_tests.py test_ci_plan`.
- The captures of Task 12, on a Mac, attached to the pull request.
- Local gates: `python3 scripts/local-checks.py --list` names none for these paths (`{}`). Checks PR CI does not run:
  none of that table's rows covers `mobile/`, `scripts/ci-plan.py` or the design doc, so none.

**On phones: the PM's TestFlight pass, after the merge** (decision 7; needs the PM, with test accounts only: a test
Claude Code account and a test Codex account, linked to a test Mac running the current Harness release, no daemon
change). No GitHub workflow runs a phone, and the branch's tests use fakes only. What the PM should see, on an iPhone
and, when a build is at hand, an Android phone:
1. Settings ▸ Accounts ▸ Mac Studio ▸ Claude Code ▸ `Add account`: the sheet, the in-app browser on Claude's page; after
   signing in, the browser closes by itself, `Finishing…`, the sheet closes and the new account's row shows who it is.
2. The same for Codex (its page returns to port 1455 on the phone).
3. On Android, if the in-app browser can't reach the phone's localhost: `Copy link` takes Claude Code to the paste field
   and Codex to its one-time code, and both finish.
4. A Codex account's `Sign in again` asks first; Cancel there leaves it signed in.
5. `Remove…` on an account with an agent running on it: the question stays open with `<name> is in use by <agent>.`;
   on one with none, the row goes.
6. The chat of a harness on a computer whose Claude Code is signed out: `Sign in` opens
   `Sign in to System default · Mac Studio`; once done, the harness starts again past its first-run screens.
7. Claude Code's `/login` typed in a harness's pane from the phone: the page opens on the phone and, once signed in,
   the pane's Claude Code is signed in (the pane's catch, Task 2).
8. The phone's log after the run (Settings ▸ Send logs, or the app's log file) holds none of: the page URLs, a `code=` or
   `state=` value, the one-time code, an account id.

**The pull request's body** names the platforms (the phone app on iOS and Android), the red-then-green tests, the
captures, and the measures found, not done: neither app nor the daemon counts an add, a sign-in or a removal (decision 4).

## Decisions

The leader's answers on #5897 to the draft's questions, each the first option:
1. System default's sign-in sends no look while its page is open; a look answering `starting`, or a second page, ends
   it as expired with one cancel (Task 4).
2. Codex System default with no caught redirect: `Couldn't sign in to Codex from this phone. Try again.` (Task 4).
   The PO's wording on #5942 replaced it: `Couldn't sign in to Codex from this phone. Sign in on <computer>.`, with
   Close alone.
3. The limit card's Sign in is the Desktop's: it opens Accounts at that computer, and starts a sign-in only for an
   account another computer has (Task 10).
4. No measures in this pull request; recorded as found, not done, for both apps in its body.
5. The log hides `code`, `callback`, `url` and `state` wherever they appear, and `account`, `userCode` and `codeUrl`:
   as done, no sign-in frame is written at all (#5910), and no account id in any line (decision 9).
6. The chat's sheet is titled `Sign in to System default · <computer>` (Task 11).
7. Tests use fakes only; the check on a phone is the PM's TestFlight pass (Verification).
8. An older Harness on the computer: `Update Harness on <computer>.` (Tasks 3, 6, 11).

And the leader's later decisions:
9. The masking is #5910's (Builder03): one shared key list in both apps' log writers, the phone's included, as merged
   `code`, `callback`, `userCode`, `codeUrl`, `user_code` and `device_code`, and each URL's query values; it writes no
   line for any `engine_sign_in*` frame. This plan changes no log writer's key list; Task 1 pins that our sign-in's
   frames are never written. An account's id or folder is in no line, of a request or of its answer (Task 9 and
   #5942's security review).
10. A page the phone's own check refuses as maybe newer: the phone is the older one, `Update Harness on this phone.`
    (`PAGE_NEWER`, Tasks 4 and 6). `UNSUPPORTED` or an unknown type from the computer stays
    `Update Harness on <computer>.`

And a requirement beside them: the pane's own browser sign-in (`browser_callback`,
`mobile/lib/phone/browser_handoff.dart`) catches through the same `RedirectCatcher`, taking no redirect without its
page's `state` (Task 2).

## Open questions

None.
