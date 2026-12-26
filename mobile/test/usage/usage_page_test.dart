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

import '../support/window_picture.dart';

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

/// The Usage page's headline and the Settings row it feeds: an account's week,
/// as what is used of it — the figure the model sheet and the desktop print
/// (#6267).
void main() {
  setUp(() => lastUsageRead.value = null);
  tearDown(() => lastUsageRead.value = null);

  /// What the Settings row says of the accounts the page last read, as of [now].
  String? summary(DateTime now) =>
      usageSummaryLabel(lastUsageRead.value ?? const [], now);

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

  /// How much of the [index]th bar is drawn in colour, 0–1.
  double filled(WidgetTester tester, int index) {
    final bar = find.byType(UsageBar).at(index);
    final boxes = find.descendant(of: bar, matching: find.byType(ColoredBox));
    return tester.getSize(boxes.last).width / tester.getSize(bar).width;
  }

  // Set HARNESS_PHONE_PICTURES to a folder to write what it draws.
  testWidgets('each card heads with its week, as what is used', (tester) async {
    await loadPictureFonts(tester);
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

    // Claude's week heads its card, however full its session is.
    expect(find.text(kWeeklyWindowLabel), findsNWidgets(2));
    expect(find.text('40% used'), findsOneWidget);
    expect(find.text('10% used'), findsOneWidget);
    expect(find.textContaining('remaining'), findsNothing);
    // The bar fills with the same figure the words give.
    expect(filled(tester, 0), moreOrLessEquals(0.40, epsilon: 0.001));
    expect(filled(tester, 1), moreOrLessEquals(0.10, epsilon: 0.001));
    await takePicture(tester, 'phone-usage');
    // The session is detail, behind a tap.
    expect(find.text('85% used'), findsNothing);
    await tester.tap(find.text('Claude'));
    await tester.pumpAndSettle();
    expect(find.text('Session'), findsOneWidget);
    expect(find.text('85% used'), findsOneWidget);
    await takePicture(tester, 'phone-usage-open');

    // The Settings row prints the same words, for the account closest to its limit.
    expect(summary(tester.binding.clock.now()), '40% used');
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
    expect(find.text('40% used'), findsOneWidget);
  });

  testWidgets('a plan with no week: the Settings row says which window', (
    tester,
  ) async {
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          reading(UsageProvider.claude, const [
            UsageWindow(label: 'Session', usedPercent: 9),
          ]),
        ],
      ),
    ]);
    // As Accounts says it (#6267).
    expect(summary(tester.binding.clock.now()), 'Session 9% used');
  });

  // A spent 5-hour window stops the account though its week is low (#6267): its card heads with Limited, in the warning
  // colour, over the week's bar; the Settings row says the same. Set HARNESS_PHONE_PICTURES to a folder to write it.
  testWidgets('a limited account heads with Limited, over its week', (
    tester,
  ) async {
    await loadPictureFonts(tester);
    final now = tester.binding.clock.now();
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          ProviderUsage(
            provider: UsageProvider.claude,
            status: UsageStatus.ok,
            account: 'claude',
            fetchedAt: now,
            windows: [
              UsageWindow(
                label: 'Session',
                usedPercent: 100,
                resetsAt: now.add(const Duration(minutes: 21, seconds: 30)),
              ),
              UsageWindow(
                label: kWeeklyWindowLabel,
                usedPercent: 8,
                resetsAt: now.add(const Duration(days: 3, hours: 9)),
              ),
            ],
          ),
        ],
      ),
    ]);
    expect(find.text(kWeeklyWindowLabel), findsOneWidget);
    expect(find.text('Limited · resets in 21m'), findsOneWidget);
    expect(inkOf(tester, 'Limited · resets in 21m'), AppPalette.warn);
    expect(find.text('8% used'), findsNothing);
    // One reset per word: the week's own figure and reset go under its bar, never a second "Resets in".
    expect(find.text('8% used · resets in 3d 8h'), findsOneWidget);
    expect(find.textContaining('Resets in'), findsNothing);
    expect(filled(tester, 0), moreOrLessEquals(0.08, epsilon: 0.001));
    await takePicture(tester, 'phone-usage-limited');
    expect(summary(tester.binding.clock.now()), 'Limited · resets in 21m');
  });

  // The Settings row is drawn long after the page read it: its Limited and countdown are of the moment it is drawn, so
  // once the spent window starts over it says the week, never a frozen "Limited · resets in 21m" (#6267).
  testWidgets("the Settings row's Limited ends with its reset", (tester) async {
    final now = tester.binding.clock.now();
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          ProviderUsage(
            provider: UsageProvider.claude,
            status: UsageStatus.ok,
            account: 'claude',
            fetchedAt: now,
            windows: [
              UsageWindow(
                label: 'Session',
                usedPercent: 100,
                resetsAt: now.add(const Duration(minutes: 21, seconds: 30)),
              ),
              UsageWindow(
                label: kWeeklyWindowLabel,
                usedPercent: 8,
                resetsAt: now.add(const Duration(days: 3, hours: 9)),
              ),
            ],
          ),
        ],
      ),
    ]);
    final settings = _Usage(const []);
    addTearDown(settings.dispose);
    Widget row() => MaterialApp(
      theme: buildAppTheme(brightness: Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (context) => buildUsageSettingsRow(
            context,
            settings,
            now: tester.binding.clock.now,
          ),
        ),
      ),
    );
    await tester.pumpWidget(row());
    expect(find.text('Limited · resets in 21m'), findsOneWidget);

    await tester.pump(const Duration(minutes: 11));
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(row());
    expect(find.text('Limited · resets in 10m'), findsOneWidget);

    await tester.pump(const Duration(minutes: 11));
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(row());
    expect(find.textContaining('Limited'), findsNothing);
    expect(find.text('8% used'), findsOneWidget);
  });

  // A card is expired only once its week is over (#6267): a 5-hour window that started over leaves the week standing.
  testWidgets('a window over while the week stands is not expired', (
    tester,
  ) async {
    final now = tester.binding.clock.now();
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          ProviderUsage(
            provider: UsageProvider.claude,
            status: UsageStatus.ok,
            account: 'claude',
            fetchedAt: now,
            windows: [
              UsageWindow(
                label: 'Session',
                usedPercent: 100,
                resetsAt: now.subtract(const Duration(minutes: 1)),
              ),
              UsageWindow(
                label: kWeeklyWindowLabel,
                usedPercent: 8,
                resetsAt: now.add(const Duration(days: 3, hours: 9)),
              ),
            ],
          ),
        ],
      ),
    ]);
    expect(find.text('Expired. Pull down to refresh.'), findsNothing);
    expect(find.text('8% used'), findsOneWidget);
    expect(find.textContaining('Limited'), findsNothing);
    // The session's spent figure is from before its reset: no list shows it.
    await tester.tap(find.text('Claude'));
    await tester.pumpAndSettle();
    expect(find.text('Session'), findsNothing);
    expect(find.text('100% used'), findsNothing);
  });

  testWidgets('neutral below 80% used, muted amber to 94%, red at 95%', (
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

    expect(inkOf(tester, '79% used'), AppPalette.textPrimary);
    expect(inkOf(tester, '80% used'), AppPalette.usageLow);
    expect(inkOf(tester, '94% used'), AppPalette.usageLow);
    expect(inkOf(tester, '95% used'), AppPalette.usageCritical);
    // Claude's headline is its 80% week; Codex's 95% is the most used.
    expect(summary(tester.binding.clock.now()), '95% used');
  });

  testWidgets('an untouched window is an empty bar, a spent one a full bar', (
    tester,
  ) async {
    await openPage(tester, [
      MachineUsage(
        machineName: 'Studio',
        readings: [
          reading(UsageProvider.claude, const [
            UsageWindow(label: 'Session', usedPercent: 0),
            UsageWindow(label: kWeeklyWindowLabel, usedPercent: 100),
          ]),
        ],
      ),
    ]);
    await tester.tap(find.text('Claude'));
    await tester.pumpAndSettle();

    expect(find.text('100% used'), findsOneWidget);
    expect(filled(tester, 0), 1);
    expect(find.text('0% used'), findsOneWidget);
    expect(filled(tester, 1), 0);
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
    lastUsageRead.value = [
      UsageAccount(
        reading: reading(UsageProvider.claude, const [
          UsageWindow(label: kWeeklyWindowLabel, usedPercent: 85),
        ]),
        isLocal: false,
      ),
    ];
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
    expect(summary(tester.binding.clock.now()), '85% used');
  });

  group('an open page with nothing new to read', () {
    /// Studio's Claude account, read at [at]: a week [used] spent that starts over [resets] after
    /// it, and a session with no reset time.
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
              const UsageWindow(label: 'Session', usedPercent: 10),
              UsageWindow(
                label: kWeeklyWindowLabel,
                usedPercent: used,
                resetsAt: resets == null ? null : at.add(resets),
              ),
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
        studio(at, resets: const Duration(minutes: 10, seconds: 30)),
      );
      expect(find.text('30% used'), findsOneWidget);

      await tester.pump(const Duration(minutes: 11));

      // Its figure is from before the week's reset, and no longer true.
      expect(find.text('30% used'), findsNothing);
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
