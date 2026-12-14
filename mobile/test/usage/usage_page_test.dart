import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/usage_entry.dart';
import 'package:harness_mobile/phone/usage_page.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/usage/usage_accounts.dart';
import 'package:harness_mobile/usage/usage_summary.dart';
import 'package:harness_mobile/usage/usage_window.dart';

/// A phone whose linked machines, one per entry of [answer] and named for it,
/// answer `usage_read` with it.
class _Usage extends AppNotifier {
  _Usage(this.answer)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      );

  final List<MachineUsage> answer;

  /// How many times a machine was asked.
  int reads = 0;

  /// The machines gone offline, which the list no longer names.
  final _gone = <String>{};

  void goOffline(String machineName) {
    _gone.add(machineName);
    notifyListeners();
  }

  @override
  Iterable<String> get usageMachineIds => [
    for (final machine in answer)
      if (!_gone.contains(machine.machineName)) machine.machineName,
  ];

  /// Nobody redials here: what may be read is what stays.
  @override
  Iterable<String> get usageMachineIdsKept => usageMachineIds;

  @override
  Future<MachineUsage?> readMachineUsage(String machineId) async {
    reads++;
    return answer.where((m) => m.machineName == machineId).firstOrNull;
  }
}

/// The Usage page's headline and the Settings row it feeds: the tightest
/// window, as what is LEFT of it — the figure the model sheet and the desktop
/// print — never the weekly one as what is spent.
void main() {
  setUp(() => lastUsageSummary.value = null);
  tearDown(() => lastUsageSummary.value = null);

  ProviderUsage reading(UsageProvider provider, List<UsageWindow> windows) =>
      ProviderUsage(
        provider: provider,
        status: UsageStatus.ok,
        windows: windows,
        account: provider.name,
      );

  /// Opens the page on [answer]: opening is the page's first read.
  Future<_Usage> openPage(
    WidgetTester tester,
    List<MachineUsage> answer,
  ) async {
    final app = _Usage(answer);
    addTearDown(app.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.dark),
        home: UsagePage(notifier: app, now: tester.binding.clock.now),
      ),
    );
    await tester.pumpAndSettle();
    return app;
  }

  Color? inkOf(WidgetTester tester, String text) =>
      tester.widget<Text>(find.text(text)).style?.color;

  testWidgets('each card heads with its tightest window, as what is left', (
    tester,
  ) async {
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          reading(UsageProvider.claude, const [
            UsageWindow(label: 'Session', usedPercent: 85),
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 40),
          ]),
        ],
      ),
      MachineUsage(
        machineName: 'Laptop',
        readings: [
          reading(UsageProvider.codex, const [
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 10),
          ]),
        ],
      ),
    ]);

    // Claude's session window is the one about to stop the work, though its
    // week looks healthy.
    expect(find.text('Session'), findsOneWidget);
    expect(find.text('15% remaining'), findsOneWidget);
    expect(find.text('90% remaining'), findsOneWidget);
    expect(find.textContaining('used'), findsNothing);
    // The week is detail, behind a tap.
    expect(find.text('60% remaining'), findsNothing);
    await tester.tap(find.text('Claude'));
    await tester.pumpAndSettle();
    expect(find.text('60% remaining'), findsOneWidget);

    // The Settings row prints the same words, for the account with least left.
    expect(lastUsageSummary.value, '15% remaining');
    final settings = _Usage(const []);
    addTearDown(settings.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: Builder(
            builder: (context) => buildUsageSettingsRow(context, settings),
          ),
        ),
      ),
    );
    expect(find.text('15% remaining'), findsOneWidget);
  });

  testWidgets('neutral above 20% left, muted amber to 6%, red at 5%', (
    tester,
  ) async {
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          reading(UsageProvider.claude, const [
            UsageWindow(label: 'Session', usedPercent: 79),
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 80),
            UsageWindow(label: 'Fable', usedPercent: 94),
          ]),
        ],
      ),
      MachineUsage(
        machineName: 'Laptop',
        readings: [
          reading(UsageProvider.codex, const [
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 95),
          ]),
        ],
      ),
    ]);
    await tester.tap(find.text('Claude'));
    await tester.pumpAndSettle();

    expect(inkOf(tester, '21% remaining'), AppPalette.textPrimary);
    expect(inkOf(tester, '20% remaining'), AppPalette.usageLow);
    expect(inkOf(tester, '6% remaining'), AppPalette.usageLow);
    expect(inkOf(tester, '5% remaining'), AppPalette.usageCritical);
    // Claude's headline is its 6% window; Codex's 5% is the least left.
    expect(lastUsageSummary.value, '5% remaining');
  });

  testWidgets('a machine that goes offline takes its card with it', (
    tester,
  ) async {
    final app = await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          reading(UsageProvider.claude, const [
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 40),
          ]),
        ],
      ),
      MachineUsage(
        machineName: 'Laptop',
        readings: [
          reading(UsageProvider.codex, const [
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 10),
          ]),
        ],
      ),
    ]);
    expect(find.text('Laptop'), findsOneWidget);

    app.goOffline('Laptop');
    await tester.pump();

    expect(find.text('Laptop'), findsNothing);
    expect(find.text('Studio'), findsOneWidget);
    expect(app.reads, 2, reason: 'nothing asked');
  });

  testWidgets('opened from Settings with no machine to ask, the row behind '
      'keeps its figure', (tester) async {
    // The open read resolves at once with nobody to ask, inside the build
    // that mounts the page: telling the row then would be a setState during
    // build.
    lastUsageSummary.value = '15% remaining';
    final app = _Usage(const []);
    addTearDown(app.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: Builder(
            builder: (context) => buildUsageSettingsRow(context, app),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Usage'));
    await tester.pumpAndSettle();

    expect(find.text('No usage data'), findsOneWidget);
    expect(lastUsageSummary.value, '15% remaining');
  });

  group('an open page with nothing new to read', () {
    /// Studio's Claude account, read at [at]: a session window [used] spent that starts over
    /// [resets] after it, and a week with no reset time.
    List<MachineUsage> studio(
      DateTime at, {
      double used = 30,
      Duration? resets,
    }) => [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          ProviderUsage(
            provider: UsageProvider.claude,
            status: UsageStatus.ok,
            account: 'claude',
            fetchedAt: at,
            windows: [
              UsageWindow(
                label: 'Session',
                usedPercent: used,
                resetsAt: resets == null ? null : at.add(resets),
              ),
              const UsageWindow(label: kWeeklyWindowLabel, usedPercent: 10),
            ],
          ),
        ],
      ),
    ];

    void lifecycle(WidgetTester tester, List<AppLifecycleState> states) {
      for (final state in states) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
    }

    testWidgets('keeps its age and countdown current, and asks nobody', (
      tester,
    ) async {
      final at = tester.binding.clock.now();
      final app = await openPage(
        tester,
        studio(at, resets: const Duration(minutes: 50, seconds: 30)),
      );
      expect(find.text('Updated just now'), findsOneWidget);
      expect(find.text('Resets in 50m'), findsOneWidget);

      await tester.pump(const Duration(minutes: 5));

      expect(find.text('Updated 5m ago'), findsOneWidget);
      expect(find.text('Resets in 45m'), findsOneWidget);
      expect(app.reads, 1, reason: 'the redraw reads nothing');
    });

    testWidgets('a window that starts over while it is open reads as expired', (
      tester,
    ) async {
      final at = tester.binding.clock.now();
      await openPage(
        tester,
        studio(at, used: 100, resets: const Duration(minutes: 10, seconds: 30)),
      );
      expect(find.text('0% remaining'), findsOneWidget);

      await tester.pump(const Duration(minutes: 11));

      // Its spent figure is from before the reset, and no longer true.
      expect(find.text('0% remaining'), findsNothing);
      expect(find.text('Expired. Pull down to refresh.'), findsOneWidget);
    });

    testWidgets('in a pocket it does not redraw; back in front it does', (
      tester,
    ) async {
      final at = tester.binding.clock.now();
      final app = await openPage(tester, studio(at));
      await tester.pump(const Duration(minutes: 1));
      expect(find.text('Updated 1m ago'), findsOneWidget);

      lifecycle(tester, const [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
      ]);
      await tester.pump(const Duration(minutes: 3));
      // No frame is drawn in a pocket, so a redraw asked for there would wait, dirty.
      expect(
        tester.element(find.byType(UsagePage)).dirty,
        isFalse,
        reason: 'no redraw asked for in a pocket',
      );

      lifecycle(tester, const [
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]);
      await tester.pump();
      expect(app.reads, 2, reason: "the return's one read");
      expect(find.text('Updated 4m ago'), findsOneWidget);
    });

    testWidgets('covered by another page it does not redraw; uncovered it does '
        'at once', (tester) async {
      final app = _Usage(studio(tester.binding.clock.now()));
      addTearDown(app.dispose);
      final navigator = GlobalKey<NavigatorState>();
      await tester.pumpWidget(
        MaterialApp(
          navigatorKey: navigator,
          theme: buildAppTheme(brightness: Brightness.dark),
          home: UsagePage(notifier: app, now: tester.binding.clock.now),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Updated just now'), findsOneWidget);

      navigator.currentState!.push(
        MaterialPageRoute<void>(builder: (_) => const Scaffold()),
      );
      await tester.pumpAndSettle();
      await tester.pump(const Duration(minutes: 3));
      // Built offstage, the covered page still says what it said when it was covered.
      expect(
        find.text('Updated just now', skipOffstage: false),
        findsOneWidget,
        reason: 'no redraw while covered',
      );

      navigator.currentState!.pop();
      await tester.pump();
      expect(find.text('Updated 3m ago'), findsOneWidget);
      await tester.pumpAndSettle();
      expect(app.reads, 1);
    });

    testWidgets('closed, it leaves no clock running', (tester) async {
      final app = _Usage(studio(tester.binding.clock.now()));
      addTearDown(app.dispose);
      final navigator = GlobalKey<NavigatorState>();
      await tester.pumpWidget(
        MaterialApp(
          navigatorKey: navigator,
          theme: buildAppTheme(brightness: Brightness.dark),
          home: const SizedBox(),
        ),
      );
      navigator.currentState!.push(
        MaterialPageRoute<void>(
          builder: (_) =>
              UsagePage(notifier: app, now: tester.binding.clock.now),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Updated just now'), findsOneWidget);

      navigator.currentState!.pop();
      await tester.pumpAndSettle();
      await tester.pump(const Duration(minutes: 3));
      expect(app.reads, 1);
      // flutter_test fails a test whose timer is still pending once the tree is gone.
      await tester.pumpWidget(const SizedBox());
    });
  });
}
