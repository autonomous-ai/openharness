# Desktop stall counts · #6256 Implementation Plan

> **For agentic workers:** Use docs/joining/phases.md phase 3 to implement this plan task by task. Steps use checkbox syntax.

**Goal** Count long stalls and watched collector-days for consenting macOS Desktop users and disclose them in Settings.

**Architecture** The existing Mac channel delivers a completion to one active runtime. The visible resource sample and visible completions share the same daily flag. ProductMeasurement uses its existing UTC queue, account epoch, receipts and proxy negotiation.

**Tech Stack** Dart, Flutter MethodChannel, Flutter VM and widget tests.

**Spec** [Desktop stall counts](2026-12-25-6256-stall-counts-desktop-design.md), based on `99e5f9ba527985116f22e589adeffc558b380110`.

## Global Constraints

- Local macOS Desktop only, including a visible unfocused window. Windows, Linux, web and phone send no stall names.
- Nothing counted before the CLI says 12. Release order is backend `17048be45a`, CLI `3aee0b6ec6`, Desktop.
- At most 25 fixed keys. The existing memory queue expires days, bounds values at 1,000, sends up to 32 keys per report and up to eight reports per batch.
- No retained events before sign-in or after the collector goes away. No durable state or new file. No new timer.
- Dart only. Keep the Swift watcher, its log and cap, ProductHealthMeasure, product_health_contract.dart, CLI and backend intact. No exact duration, stack, chip, name, time of day, agent, content or identifier is added.
- Run scoped tests from `desktop/` with the pinned Flutter SDK. Use `HARNESS_TEST_WORKERS=4` on a shared machine. Run commands sequentially per checkout. Any build requires the machine turn in Verification. Use fixtures only.
- Each task has a failing test commit before its passing implementation commit. Stage only the named files, with the required trailer on both commits. `Harness-Agent: Builder14 (builder, Codex, tab openharness-01)`

## File map and dependencies

| Task | Production file | Test file | Depends on | Effort |
| --- | --- | --- | --- | --- |
| 1. Watch evidence | `desktop/lib/logging/stall_log.dart` | Create `desktop/test/stall_log_test.dart` | None | high |
| 2. UTC counts and reports | `desktop/lib/measurement/product_measurement.dart` | Modify `desktop/test/product_health_test.dart` | None | high |
| 3. Collector ownership | `desktop/lib/measurement/product_runtime_health.dart` | Create `desktop/test/product_runtime_stall_test.dart` | 1 and 2 | high |
| 4. Sharing details | `desktop/lib/settings/sections/privacy_section.dart` | Modify `desktop/test/privacy_section_test.dart` | None | medium |

## Review Focus

- A completion arrives before the start reply, then the reply fails. Keep the evidence and count the completion once (1).
- An older CLI answers between enqueue and flush. Keep the older counters sendable and hold the new names (2).
- The same UTC day spans an opt-out and a new choice. Drop the old queue and let the new collector count its own day (2).
- An account changes while runtime startup is awaiting state. Only the current epoch can own the callback (3).
- A visible completion arrives before the first sample of a new UTC day. Record that day once even when the minute sample follows (3).

### Task 1 — Watch evidence

**Files** `desktop/lib/logging/stall_log.dart` and `desktop/test/stall_log_test.dart`. **Depends on** none. **Effort** high.

**Interfaces** Keep `void startStallLog()` as the app entry. Provide `final appStallWatch = StallWatch()` with `Future<void> start(String directory)`, `bool get running` and `void Function(int ms, String place)? onVisibleStall`. Each test constructs its own watch. The app uses only the shared watch.

- [ ] Add a `TestWidgetsFlutterBinding` fixture using the default test messenger. Mock the outbound `start` on `harness/stall_log` with a synthetic absolute path. Feed inbound `MethodCall('stall', arguments)` through `handlePlatformMessage` and `StandardMethodCodec`. Clear both handlers at teardown. Record callbacks in `List<(int, String)> seen`.
- [ ] Write these tests. Use a completer for the reply and await every delivery. Check the outgoing method and directory. Call the real entry under test and assert no start request.

  ```dart
  // 'start installs the handler before the reply'
  expect(watch.running, isTrue); // after a valid completion, before the reply
  expect(seen, [(5000, 'dart')]); // still exactly once after a failed reply
  // 'a successful quiet start establishes the watch'
  expect(watch.running, isTrue);
  expect(seen, isEmpty);
  // 'failed start and malformed messages give no evidence'
  expect(watch.running, isFalse);
  expect(seen, isEmpty);
  // 'a hidden stall proves the watch but never reaches the collector'
  expect(watch.running, isTrue);
  expect(seen, isEmpty);
  // 'a new listener receives only later visible completions'
  expect(seen, [(999, 'clipboard'), (1000, 'unknown')]);
  ```

  In the malformed test send a different method, null and non-map arguments, each missing field, a negative integer, a double and a string for `ms`, a non-string place and a non-bool visibility. Check each case separately. Exercise the last test with a valid event before registration and another after clearing the listener.
- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/stall_log_test.dart`. Expect the missing watch API. Commit the red test as `test: exercise native stall delivery and watch evidence`.
- [ ] Implement `StallWatch.start`. Install the handler before `invokeMethod<void>('start', directory)`. Remove `channelBuffers.allowOverflow` and its import. Preserve the existing warning on failure. A successful reply or a well-formed `stall` with nonnegative integer `ms`, string `place` and bool `visible` establishes running. Only forward visible events synchronously to the current callback. Keep only the running flag and callback. Keep the existing `RuntimePlatform.isMacOS` and `kUnderTest` guards before the app resolves its log path.
- [ ] Repeat the test command. Expect all tests passed. Commit `feat: receive Mac stall completions on the existing log channel`.

### Task 2 — UTC counts and reports

**Files** `desktop/lib/measurement/product_measurement.dart` and `desktop/test/product_health_test.dart`. **Depends on** none. **Effort** high.

**Interfaces** Add `void stallWatched()` and `void visibleStall(int ms, String place)` on ProductMeasurement. The runtime invokes these only for a running watch and a visible completion respectively.

- [ ] Extend the existing `usage`, `choice`, `now`, `reports`, `totals()` fixture. Start with `await usage.flush()` to load consent and set `usage.proxyVocabulary = 12`. Use the following independent test constants and filter `totals()` by this prefix for exact map comparisons.

  ```dart
  const prefix = 'health_desktop_stall_';
  const watched = '${prefix}watched';
  const one = '${prefix}day_over_1s';
  const five = '${prefix}day_over_5s';
  const places = [
    'clipboard', 'process_start', 'file_io', 'file_sync', 'socket_wait',
    'webview', 'text_layout', 'raster_wait', 'swift_handler', 'dart', 'other',
  ];
  ```

- [ ] Add separate tests, flushing after each stage. Use `stalls()` for the filtered map.

  ```dart
  // 'quiet days count once' — call stallWatched twice
  expect(stalls(), {watched: 1});
  expect(totals()['health_desktop_collector_days'], 1);
  // '999 ms only establishes coverage'
  expect(stalls(), {watched: 1});
  // '1000 and 4999 ms count separately on one day' — place dart
  expect(stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 2});
  // '5000 ms alone sets both day flags' — repeat twice
  expect(stalls(), {watched: 1, one: 1, five: 1, '${prefix}dart_over_5s': 2});
  // 'unknown places collapse to other' — send PRIVATE_CANARY at 1234 ms
  expect(stalls(), {watched: 1, one: 1, '${prefix}other_1s_to_5s': 1});
  expect(jsonEncode(reports), isNot(contains('PRIVATE_CANARY')));
  // 'a new UTC day resets daily flags' — 5000 ms at 23:59:59 and 00:00:00
  expect(reports.map((r) => r['day']), ['2026-10-14', '2026-10-15']);
  expect(stalls(), {watched: 2, one: 2, five: 2, '${prefix}dart_over_5s': 2});
  ```

- [ ] Add `all places split across 32-key reports`. Send 1000 and 5000 ms for each of the eleven places. Add seven existing health counts using `ProductHealthMeasure.values.take(7)` with `usage.health`. Flush once. Verify the exact map, the split and the distinct receipts. Check each report has the same UTC day, revision 0, macOS context and only the existing envelope fields.

  ```dart
  expect(stalls(), {
    watched: 1, one: 1, five: 1,
    for (final place in places) '${prefix}${place}_1s_to_5s': 1,
    for (final place in places) '${prefix}${place}_over_5s': 1,
  });
  expect(reports.map((r) => (r['counters'] as Map).length), [32, 1]);
  expect(reports.map((r) => r['id']).toSet(), hasLength(2));
  expect(totals()['health_desktop_collector_days'], 2);
  for (final m in ProductHealthMeasure.values.skip(1).take(6)) {
    expect(totals()['health_desktop_${m.wire}'], 1);
  }
  ```

- [ ] Add independent gate tests. Exercise both methods for each disabled case. Check every report and flush again at vocabulary 12 to expose any counts held by mistake.

  ```dart
  // 'only macOS Desktop counts' — windows, linux, other, null context,
  // phone and web, each with a fresh consented fixture
  expect(stalls(), isEmpty);
  // '11 skips new counts and still sends old ones' — add frameworkError
  expect(stalls(), isEmpty);
  expect(totals()['health_desktop_framework_error'], 1);
  // 'a downgrade holds queued stalls' — enqueue at 12, flush at 11, restore 12
  expect(stalls(), isEmpty); // at 11
  expect(stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1}); // at 12
  // 'sign-out clears the queue' and 'opt-out resets the same day'
  expect(stalls(), isEmpty); // after clearing unsent counts and trying while off
  expect(stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1}); // new consent
  ```

  For sign-out use `usage.account(null)` then rebind a different account with the fixture's choice and send callbacks. For opt-out update both `choice` and `savedChoice` to disabled revision 1 then enabled revision 2. Start with an unsent 5000 ms event, finish with a new 1000 ms event. Check the new report's revision.
- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/product_health_test.dart`. Expect missing measurement methods. Commit `test: pin stall counters, daily coverage and report boundaries`.
- [ ] In ProductMeasurement change `_countedOn` to `Map<String, String>` keyed by the full wire name. Share `void _countOnce(String day, String metric)` between `healthOncePerDay` and stall flags. Preserve existing enum gates, collector-day coverage and `_clear('ui')` resets. Allow `_coverage` to take the already computed UTC day for these calls. Use that day for coverage, flags and the event. Gate both methods on `healthEnabled`, `sharing`, `!_disposed`, `context!.platform == 'macos'` and vocabulary at least 12. Return 12 for the stall prefix in `_vocabularyOf` so queued names respect later proxy answers.
- [ ] In `visibleStall` record watched coverage once, then return below 1000 ms. Use a fixed set of the eleven places with `other` fallback before constructing any key. Count one event with `_count('ui', day, metric)` in the 1000–4999 or 5000+ bucket. Set the one-second flag for either and the five-second flag only in the latter. Keep all other batching behavior.
- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/product_health_test.dart test/product_measurement_test.dart`. Expect all tests passed. Commit `feat: count watched days and long Mac stalls in the signed-in queue`.

### Task 3 — Collector ownership

**Files** `desktop/lib/measurement/product_runtime_health.dart` and `desktop/test/product_runtime_stall_test.dart`. **Depends on** 1 and 2. **Effort** high.

**Interfaces** Add optional named `StallWatch? stallWatch` to ProductRuntimeHealth, defaulting to `appStallWatch`. Use the watch and measurement APIs from tasks 1 and 2.

- [ ] Write a widget fixture using the in-memory choices, account, clock and captured reports from `product_health_test.dart`. Inject a fresh watch, fake lifecycle, async state read/write and fixed version. Mock the channel as in task 1. Use `tester.pump()` for async startup, a completer for delayed reads, and dispose the runtime and measurement at teardown. Drive the channel through to `usage.flush()`, filtering the stall counters by prefix.
- [ ] Add separate tests with these assertions. Use `watched`, `one` and `five` as in task 2. Call `runtime.sampleResources()` directly and advance the injected clock.

  ```dart
  // 'quiet visible samples cover one day' — successful start, inactive, repeat
  expect(stalls(), {watched: 1});
  // 'hidden windows and failed starts leave no quiet coverage'
  expect(stalls(), isEmpty);
  // 'a visible completion covers the next UTC day before the next sample'
  expect(stalls(), {watched: 2, one: 1, five: 1, 'health_desktop_stall_dart_over_5s': 1});
  // 'a hidden completion contributes no event' — native visible false
  expect(stalls(), {watched: 1}); // only the earlier visible resource sample
  // 'consent and disposal bound the listener'
  expect(watch.onVisibleStall, isNull); // before sign-in, after opt-out, sign-out and disposal
  // 'a stale startup cannot take the new account’s listener'
  expect(stalls(), {watched: 1, one: 1, 'health_desktop_stall_dart_1s_to_5s': 1});
  ```

  Test hidden, paused and detached samples separately. For midnight, start with a quiet visible day, advance to the next UTC date and inject a visible stall before sampling twice. For consent, deliver completions before sign-in, while opted out and after disposal. Re-enable between stops and verify only current completions reach the account. For stale startup, hold the first read across account replacement, deliver the new account’s visible completion while its read is pending, let the second finish and release the first. Also verify the stopped runtime cannot detach a newer owner's listener.
- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/product_runtime_stall_test.dart`. Expect the missing constructor parameter. Commit `test: exercise stall delivery across the runtime lifecycle`.
- [ ] Attach the visible callback in `_choiceChanged()` after the active macOS account and choice checks, before asynchronous startup. Bind the current epoch to the callback and delegate to `measurement.visibleStall(ms, place)` only while that epoch is active. In `_stop()` detach only the callback this runtime installed, using identity. Keep the existing epoch check in `_start` to fence late reads. In `sampleResources()` call `measurement.stallWatched()` when running after the visibility and sharing guard, outside the RSS try block. Leave the minute timer and native start independent of consent.
- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/product_runtime_stall_test.dart test/product_health_test.dart test/stall_log_test.dart`. Expect all tests passed. Commit `feat: scope Mac stall collection to the active runtime`.

### Task 4 — Sharing details

**Files** `desktop/lib/settings/sections/privacy_section.dart` and `desktop/test/privacy_section_test.dart`. **Depends on** none. **Effort** medium.

**Interfaces** Use the existing `ProductUsagePreference` and its noncompact `show` test fixture.

- [ ] Add `See what’s shared discloses long stalls` using `show` with enabled revision 0. Exercise the actual disclosure.

  ```dart
  final stalls = find.textContaining('The Mac app also shares counts of long stalls, by a fixed list of places');
  expect(stalls, findsNothing);
  await tester.tap(find.text('See what’s shared'));
  await tester.pumpAndSettle();
  expect(stalls, findsOneWidget);
  await tester.tap(find.text('Hide shared fields'));
  await tester.pumpAndSettle();
  expect(stalls, findsNothing);
  ```

- [ ] Run `flutter test --no-pub --concurrency=2 --timeout=60s test/privacy_section_test.dart`. Expect the new phrase missing after the tap. Commit `test: check stall disclosure in sharing details`.
- [ ] Add “The Mac app also shares counts of long stalls, by a fixed list of places.” to the existing Desktop and CLI paragraph in the expanded SelectableText. Keep the existing controls and styling.
- [ ] Repeat the test command. Expect all tests passed. Commit `feat: disclose long app stalls in sharing details`.

## Verification

1. **Targeted Flutter checks.** In the isolated checkout on MacbookPro, run `flutter test --no-pub --concurrency=2 --timeout=60s test/stall_log_test.dart test/product_health_test.dart test/product_measurement_test.dart test/product_runtime_stall_test.dart test/privacy_section_test.dart` from `desktop/`. Run `flutter analyze --no-pub` on the eight changed Dart files and `dart format --output=none --set-exit-if-changed` on those paths. Expect all cases green, clean analysis and no formatting changes. Capture the expanded sharing details from the widget fixture. PR CI runs Desktop VM tests on Linux. No extra CI run. For the existing resource sample, compare before and after on the same host using the same visible fixture, clock and repeat count. Record elapsed time per sample and verify the timer count stays at one.
2. **End to end within Desktop.** The runtime test drives encoded native calls through the actual handler, runtime and measurement queue into a fixture sender. The widget test clicks Settings → See what’s shared. Expect a quiet visible day with one watched flag, a visible five-second stall with both day flags and one bucket, and the approved text. No app window, installed daemon, real account, production service or backend is needed. No manual workflow covers this path. Use only in-memory fixtures per [isolated testing](../development.md#isolated-end-to-end-testing).
3. **Native compatibility.** Before review compare the current Builder01 watch with `99e5f9ba52` in `desktop/macos/Runner/MainFlutterWindow.swift` and `desktop/macos/Runner/MainThreadStallLog.swift`. Verify the channel, argument types, visibility, eleven places and completion past the line cap. Check the 25 names against the approved backend and CLI revisions. Report drift to the builder. Keep this a source comparison.
4. **Local gates.** From the root, `python3 scripts/local-checks.py --list desktop/lib/logging/stall_log.dart desktop/test/stall_log_test.dart desktop/lib/measurement/product_measurement.dart desktop/test/product_health_test.dart desktop/lib/measurement/product_runtime_health.dart desktop/test/product_runtime_stall_test.dart desktop/lib/settings/sections/privacy_section.dart desktop/test/privacy_section_test.dart docs/plans/2026-12-25-6256-stall-counts-desktop-design.md docs/plans/2026-12-25-6256-stall-counts-desktop-plan.md` returned `{}`. No path-selected gate. Recheck the final diff and run `python3 scripts/local-checks.py --run` on the clean final head. For the macOS-specific checks in [what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run), run the scoped Mac tests in step 1. The equivalent bounded runner from the root is `make desktop-test ARGS="test/stall_log_test.dart test/product_health_test.dart test/product_measurement_test.dart test/product_runtime_stall_test.dart test/privacy_section_test.dart --workers 2"`. Use one runner. The native window gate applies to runner or native check changes.
5. **Logging regression.** The new Dart listener consumes the native callback. The existing logging workflow covers file writes, redaction and log display. This change touches none of those. The targeted fixture exercises the callback and the existing log start. Keep the branch local until the leader's word.
6. **Shared turns.** Before any build take the machine turn using `python3 scripts/turn.py take MacbookPro --as Builder14 --for '#6256'`. Wait for `yours` and release with `python3 scripts/turn.py give MacbookPro --as Builder14` when the run ends. Use the assigned tester's identity if delegated.
