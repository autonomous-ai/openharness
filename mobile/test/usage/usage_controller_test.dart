import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/usage/usage_accounts.dart';
import 'package:harness_mobile/usage/usage_controller.dart';
import 'package:harness_mobile/usage/usage_window.dart';

/// The Usage page's reader, as a phone runs it: no local account at all, every
/// figure asked of the linked machines over the relay, one machine at a time.
/// When it asks is `usage_read_pacing_test.dart`'s.
///
/// What is pinned here is what the page draws between two answers — above all
/// that a figure already on screen is not blanked by one bad round trip.
void main() {
  late DateTime now;
  setUp(() => now = DateTime.utc(2026, 12, 14, 12));

  ProviderUsage claude({double used = 40, UsageStatus? status}) =>
      ProviderUsage(
        provider: UsageProvider.claude,
        status: status ?? UsageStatus.ok,
        account: 'k1',
        message: status == UsageStatus.failed ? 'Claude answered 429' : null,
        windows: status == null || status == UsageStatus.ok
            ? [UsageWindow(label: kWeeklyWindowLabel, usedPercent: used)]
            : const [],
      );

  ProviderUsage codex({double used = 10}) => ProviderUsage(
    provider: UsageProvider.codex,
    status: UsageStatus.ok,
    account: 'k2',
    windows: [UsageWindow(label: '5h', usedPercent: used)],
  );

  MachineUsage studio(List<ProviderUsage> readings) =>
      MachineUsage(machineName: 'Studio', readings: readings);
  MachineUsage laptop(List<ProviderUsage> readings) =>
      MachineUsage(machineName: 'Laptop', readings: readings);

  /// A page over Studio and Laptop whose every [_Page.cycle] is answered by the
  /// next entry of [cycles]: the machines a list names answer with their
  /// readings and the others with nothing; an error is every read throwing.
  _Page controller(List<Object> cycles) {
    final queue = [...cycles];
    Object? current;
    final usage = UsageController(
      readMachine: (machineId) async {
        final answer = current;
        if (answer is List<MachineUsage>) {
          return answer.where((m) => m.machineName == machineId).firstOrNull;
        }
        throw answer!;
      },
      machineIds: () => const ['Studio', 'Laptop'],
      now: () => now,
    );
    addTearDown(usage.dispose);
    return _Page(usage, () {
      current = queue.removeAt(0);
      // A minute on, so no machine waits out its cap.
      now = now.add(UsageController.machineCap);
    });
  }

  double? weekly(UsageController usage, UsageProvider provider) => usage
      .accounts
      .where((a) => a.provider == provider)
      .firstOrNull
      ?.reading
      .tightest
      ?.usedPercent;

  test('nobody asked yet: not loading, and no answer', () {
    final usage = controller(const []).usage;
    // A controller nobody has asked is not WAITING for anything, so no
    // skeleton is owed.
    expect(usage.loading, isFalse);
    expect(usage.hasAnswer, isFalse);
    expect(usage.readings, isEmpty);
    expect(usage.answered, isEmpty);
  });

  test('with nobody to ask, the first read still resolves — empty', () async {
    final usage = UsageController();
    addTearDown(usage.dispose);
    var notified = 0;
    usage.addListener(() => notified++);
    await usage.refresh();
    expect(usage.hasAnswer, isTrue);
    expect(usage.loading, isFalse);
    expect(usage.accounts, isEmpty);
    expect(usage.stale, isFalse);
    expect(notified, 1);
  });

  test('loading while the first answer is on its way, then the figures', () {
    final answer = Completer<MachineUsage?>();
    final usage = UsageController(
      readMachine: (_) => answer.future,
      machineIds: () => const ['Studio'],
    );
    addTearDown(usage.dispose);
    final read = usage.refresh();
    expect(usage.loading, isTrue);
    answer.complete(studio([claude()]));
    return read.then((_) {
      expect(usage.loading, isFalse);
      expect(usage.machines.single.machineName, 'Studio');
      expect(weekly(usage, UsageProvider.claude), 40);
      expect(usage.stale, isFalse);
    });
  });

  test(
    'a first read that threw resolves to the empty state, not a spinner',
    () async {
      final page = controller([StateError('relay down')]);
      await page.cycle();
      expect(page.usage.hasAnswer, isTrue);
      expect(page.usage.loading, isFalse);
      expect(page.usage.stale, isFalse, reason: 'nothing on screen to be old');
    },
  );

  test('a read that threw keeps the figures, and calls them stale', () async {
    final page = controller([
      [
        studio([claude()]),
      ],
      StateError('relay down'),
    ]);
    await page.cycle();
    await page.cycle();
    expect(weekly(page.usage, UsageProvider.claude), 40);
    expect(page.usage.stale, isTrue);
  });

  test(
    'a read nobody answered keeps the figures, and calls them stale',
    () async {
      final page = controller([
        [
          studio([claude()]),
        ],
        <MachineUsage>[],
      ]);
      await page.cycle();
      await page.cycle();
      expect(weekly(page.usage, UsageProvider.claude), 40);
      expect(page.usage.stale, isTrue);
    },
  );

  test('a fresh answer replaces the figures and is not stale', () async {
    final page = controller([
      [
        studio([claude()]),
      ],
      <MachineUsage>[],
      [
        studio([claude(used: 55)]),
      ],
    ]);
    for (var i = 0; i < 3; i++) {
      await page.cycle();
    }
    expect(weekly(page.usage, UsageProvider.claude), 55);
    expect(page.usage.stale, isFalse);
  });

  group('a partial or failed answer', () {
    test('a vendor that failed this once keeps the figure it last gave', () async {
      // Claude's usage endpoint answers 429 as a matter of course, and a
      // machine that could not reach it this minute has said nothing new about
      // the account — the figure it gave a minute ago is still the best one
      // there is. Replacing it with the failure blanked the card (the page
      // drew "Could not read usage") until the next minute brought it back.
      final page = controller([
        [
          studio([claude(), codex()]),
        ],
        [
          studio([claude(status: UsageStatus.failed), codex(used: 12)]),
        ],
      ]);
      await page.cycle();
      await page.cycle();
      expect(weekly(page.usage, UsageProvider.claude), 40);
      expect(weekly(page.usage, UsageProvider.codex), 12);
      expect(page.usage.stale, isTrue);
    });

    test('a machine that did not answer keeps its figures too', () async {
      // `readMachineUsage` answers null for a machine that timed out — the
      // same silence the rules above keep the page through, for one machine
      // while the other answers.
      final page = controller([
        [
          studio([claude()]),
          laptop([codex()]),
        ],
        [
          laptop([codex(used: 20)]),
        ],
      ]);
      await page.cycle();
      await page.cycle();
      expect(weekly(page.usage, UsageProvider.claude), 40);
      expect(weekly(page.usage, UsageProvider.codex), 20);
      expect(page.usage.stale, isTrue);
    });

    test('signing out there is news, and takes the figure down', () async {
      final page = controller([
        [
          studio([claude()]),
        ],
        [
          studio([claude(status: UsageStatus.signedOut)]),
        ],
      ]);
      await page.cycle();
      await page.cycle();
      expect(weekly(page.usage, UsageProvider.claude), isNull);
      expect(page.usage.stale, isFalse);
    });

    test(
      'a failure with no figure before it is shown as the failure',
      () async {
        final page = controller([
          [
            studio([claude(status: UsageStatus.failed)]),
          ],
        ]);
        await page.cycle();
        expect(page.usage.accounts, isEmpty);
        expect(
          page.usage.machines.single.readings.single.message,
          'Claude answered 429',
        );
        expect(page.usage.stale, isFalse);
      },
    );
  });

  test('an answer that lands after the page closed touches nothing', () async {
    final answer = Completer<MachineUsage?>();
    final usage = UsageController(
      readMachine: (_) => answer.future,
      machineIds: () => const ['Studio'],
    );
    final landed = usage.refresh();
    usage.dispose();
    answer.complete(studio([claude()]));
    // Notifying a disposed ChangeNotifier throws; landing quietly is the pass.
    await landed;
    final nobody = UsageController();
    nobody.dispose();
    await nobody.refresh();
  });

  test('a thrown read after the page closed touches nothing', () async {
    final answer = Completer<MachineUsage?>();
    final usage = UsageController(
      readMachine: (_) => answer.future,
      machineIds: () => const ['Studio'],
    );
    final landed = usage.refresh();
    usage.dispose();
    answer.completeError(StateError('late'));
    await landed;
  });
}

/// A [UsageController] and one more round of its answers, a minute after the
/// last.
class _Page {
  _Page(this.usage, this._next);

  final UsageController usage;
  final void Function() _next;

  /// Every machine read again, with the next round of answers.
  Future<void> cycle() {
    _next();
    return usage.refresh();
  }
}
