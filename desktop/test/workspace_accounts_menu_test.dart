/// The status bar's subscriptions (#5661), clicked through as a person does: what is used of the account in use on this
/// computer, and the menu that picks another.
library;

import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/sections/accounts/accounts_section.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/status_line_style.dart'
    show statusLineInkOnSurface;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/workspace_chrome.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/widgets/desktop_search_panel.dart';
import 'package:harness/widgets/pane_menu.dart';
import 'package:harness/widgets/workspace_accounts_menu.dart';
import 'package:harness/widgets/workspace_bar_control.dart';
import 'package:harness/widgets/workspace_subscription_usage.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Json = Map<String, dynamic>;

/// [used] percent of the week, read now, that starts over in a little more than three hours.
_Json _read(double used, {String window = 'seven_day'}) {
  // The app's own clock, which stands still in a test: by the real one this would be read later than now.
  final now = clock.now();
  return {
    'window': window,
    'usedPercent': used,
    'resetsAt': now
        .add(const Duration(hours: 3, minutes: 11, seconds: 50))
        .millisecondsSinceEpoch,
    'at': now.millisecondsSinceEpoch,
  };
}

_Json _account(
  String id, {
  String? key,
  int? number,
  String? name,
  String state = 'in',
  bool inUse = false,
  Duration? limited,
  List<_Json> usage = const [],
}) => {
  'id': id,
  'key': key ?? id,
  'number': number,
  'name': name,
  'email': state == 'in' ? '$id@example.invalid' : null,
  'state': state,
  'inUse': inUse,
  'limitedUntil': limited == null
      ? null
      : DateTime.now().add(limited).millisecondsSinceEpoch,
  'usage': usage,
};

List<_Json> _claude() => [
  _account('default', inUse: true, usage: [_read(73)]),
  _account('work', number: 1, name: 'Work', usage: [_read(4)]),
  _account('full', number: 2, limited: const Duration(minutes: 30, seconds: 9)),
  _account('out', number: 3, name: 'Lab', state: 'out'),
  _account('gone', number: 4, state: 'missing'),
  _account('bill', number: 5, state: 'apiKey'),
];

/// One computer's daemon with its accounts service.
class _Daemon extends WsConn {
  _Daemon(String id, {this.claude, this.codex})
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// Null: its Harness has no accounts.
  List<_Json>? claude, codex;
  List<_Json> notHere = [];
  final asked = <_Json>[];
  String? refuse;
  Completer<void>? hold;

  /// Holds each list on its way until it completes.
  Completer<void>? holdList;

  /// Its Move all, as `moving` says it (#5820).
  _Json? moving;

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (!type.startsWith('accounts_')) return const {};
    asked.add({'type': type, ...payload});
    final code = claude == null ? 'UNSUPPORTED' : refuse;
    if (type == 'accounts_update') await hold?.future;
    if (type == 'accounts_list') await holdList?.future;
    if (code != null && (claude == null || type == 'accounts_update')) {
      throw WsRequestFailure(responseType: '${type}_result', code: code);
    }
    if (payload['action'] == 'use') {
      claude = [
        for (final each in claude!)
          {...each, 'inUse': each['id'] == payload['id']},
      ];
    }
    if (payload['action'] == 'move') {
      moving = {
        'moveId': payload['moveId'],
        'to': payload['id'],
        'left': 2,
        'moved': <String>[],
        'stayed': <Object?>[],
      };
    }
    return {
      'engines': [
        for (final (engine, accounts) in [('claude', claude), ('codex', codex)])
          if (accounts != null)
            {
              'engine': engine,
              'accounts': accounts,
              'newAgents': accounts.firstWhere(
                (each) => each['inUse'] == true,
                orElse: () => accounts.first,
              )['id'],
              'notHere': engine == 'claude' ? notHere : const <Object?>[],
              if (engine == 'claude') 'moving': ?moving,
            },
      ],
    };
  }
}

/// What the footer makes of [engines], this computer's alone.
WorkspaceSubscriptionUsage _ofHere(
  List<EngineAccounts> engines, {
  required AccountUsage? Function(EngineAccount account) usageOf,
  required DateTime now,
}) => WorkspaceSubscriptionUsage.fromJoined(
  joinAccounts([
    (
      computer: (id: 'studio', name: 'studio', here: true, online: true),
      engines: engines,
    ),
  ], usageOf: usageOf),
  now: now,
);

class _Rows extends ModelsMenuController {
  List<Map<String, Object?>> values = [];

  @override
  List<Map<String, Object?>> get rows => values;

  @override
  Future<void> refresh() async => refreshes++;
  int refreshes = 0;
}

class _Fixture {
  _Fixture(
    this.tester,
    List<_Daemon> daemons, {
    this.native = false,
    this.chrome,
    Set<String> shared = const {},
  }) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) =>
          daemons.firstWhere((each) => each.machineId == id),
    )..hasNavigationRail = false;
    for (final (i, daemon) in daemons.indexed) {
      final machine = Machine(
        machineId: daemon.machineId,
        name: daemon.machineId,
        authMode: MachineAuthMode.remote,
        status: 'online',
        machineShare: shared.contains(daemon.machineId)
            ? const MachineShare(
                ownerName: 'Grace',
                ownerEmail: 'grace@example.invalid',
                via: 'email',
                added: true,
              )
            : null,
      );
      app.machines.add(machine);
      app.machineStates[daemon.machineId] = MachineState(machine)
        ..nodeOnline = true
        ..localOnly = i == 0
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..connectionStatus = ConnectionStatus.connected;
    }
    addTearDown(app.dispose);
    addTearDown(rows.dispose);
  }

  final WidgetTester tester;
  final bool native;

  /// A host's own compact footer, or null for Desktop's.
  final WorkspaceChrome? chrome;
  final rows = _Rows();
  final updates = <Map<Object?, Object?>>[];
  late final AppNotifier app;

  static const _channel = MethodChannel('harness/swarm_tabs');

  Future<void> show() async {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(_channel, (call) async {
      if (call.method == 'update') updates.add(call.arguments as Map);
      return true;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(_channel, null));
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(
          notifier: app,
          nativeTabs: native,
          modelsMenu: rows,
          chrome: chrome,
        ),
      ),
    );
    await app.accounts.refreshAll();
    await tester.pumpAndSettle();
  }

  Finder control(String id) =>
      find.byKey(ValueKey('workspace-subscription:$id'));

  /// What [id]'s control draws, each figure in its own part.
  String figures(String id) => [
    for (final text in tester.widgetList<Text>(
      find.descendant(of: control(id), matching: find.byType(Text)),
    ))
      text.data ?? text.textSpan!.toPlainText(),
  ].join();
  Finder get menu => find.byKey(const ValueKey('accounts-menu'));
  Finder says(String text) =>
      find.descendant(of: menu, matching: find.text(text));
  Finder get overTheScreen => find.byType(AccountsSection);

  Future<void> tap(Finder what) async {
    await tester.tap(what);
    await tester.pumpAndSettle();
  }

  /// What the native bar says of a click.
  Future<void> nativeClick(String? id) async {
    await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
      _channel.name,
      const StandardMethodCodec().encodeMethodCall(
        MethodCall('subscriptions', id == null ? null : {'id': id}),
      ),
      (_) {},
    );
    await tester.pumpAndSettle();
  }

  Iterable<_Json> picks(_Daemon daemon) =>
      daemon.asked.where((each) => each['action'] == 'use');
}

void main() {
  test('each engine says what is used of its account in use here', () {
    final now = DateTime(2026, 12, 19, 12);
    EngineAccount account(
      AccountEngine engine, {
      bool inUse = true,
      AccountState state = AccountState.signedIn,
      DateTime? limited,
    }) => EngineAccount(
      id: '${engine.name}-$inUse',
      engine: engine,
      isDefault: !inUse,
      number: inUse ? 1 : null,
      email: 'ada@example.invalid',
      state: state,
      inUse: inUse,
      limitedUntil: limited,
    );
    AccountUsage read(
      double used, {
      DateTime? resets,
      Duration ago = Duration.zero,
    }) => AccountUsage([
      AccountWindow(
        limit: AccountLimit.weekly,
        label: 'Weekly',
        usedPercent: used,
        at: now.subtract(ago),
        resetsAt: resets ?? now.add(const Duration(hours: 2)),
      ),
    ]);
    WorkspaceSubscriptionUsage of(EngineAccount account, AccountUsage? usage) =>
        _ofHere(
          [
            EngineAccounts(engine: account.engine, accounts: [account]),
          ],
          usageOf: (_) => usage,
          now: now,
        );
    final claude = account(AccountEngine.claude);
    for (final (used, figure, tone) in [
      (0.0, '0%', WorkspaceUsageTone.normal),
      (.4, '<1%', WorkspaceUsageTone.normal),
      (73.0, '73%', WorkspaceUsageTone.normal),
      (79.4, '79%', WorkspaceUsageTone.normal),
      (80.0, '80%', WorkspaceUsageTone.low),
      (95.0, '95%', WorkspaceUsageTone.exhausted),
      (99.8, '99%', WorkspaceUsageTone.exhausted),
    ]) {
      final shown = of(claude, read(used)).accounts.single;
      expect((shown.figure, shown.tone), (figure, tone));
      expect(shown.detail, contains('Account 1'));
      expect(shown.detail, contains('$figure used · resets in 2h 0m'));
    }
    // Unknown is neither 0% nor 100%, also once its window has started over.
    for (final usage in [null, read(100, resets: now)]) {
      final shown = of(claude, usage).accounts.single;
      expect((shown.figure, shown.tone), ('—', WorkspaceUsageTone.normal));
      expect(shown.detail, isNot(contains('%')));
    }
    final limited = of(
      account(
        AccountEngine.codex,
        limited: now.add(const Duration(minutes: 9)),
      ),
      null,
    ).accounts.single;
    // A stopped account says so in place of a figure (#6267).
    expect(
      (limited.figure, limited.tone),
      ('Limited', WorkspaceUsageTone.exhausted),
    );
    expect(limited.detail, contains('Limited · resets in 9m'));
    // So does one whose week or 5-hour window is spent before any agent stopped at it, until it starts over (#6267).
    final session = AccountWindow(
      limit: AccountLimit.fiveHour,
      label: 'Session',
      usedPercent: 100,
      at: now,
      resetsAt: now.add(const Duration(minutes: 21)),
    );
    for (final (usage, line) in [
      (read(100), 'Limited · resets in 2h 0m'),
      (AccountUsage([session, ...read(8).windows]), 'Limited · resets in 21m'),
    ]) {
      final spent = of(claude, usage).accounts.single;
      expect(
        (spent.figure, spent.tone),
        ('Limited', WorkspaceUsageTone.exhausted),
      );
      expect(spent.detail, contains(line));
    }
    // How old a figure is, the tooltip alone says, however old (#6267).
    final old = of(claude, read(30, ago: const Duration(minutes: 12)));
    expect(old.accounts.single.figure, '30%');
    expect(old.detail.split('\n'), [
      'Claude Code',
      'Account 1',
      '30% used · resets in 2h 0m',
      'Read 12 min ago',
      'Weekly — 30% used · resets in 2h 0m',
    ]);
    const hours = Duration(hours: 2, minutes: 5);
    final older = of(claude, read(96, ago: hours)).accounts.single;
    expect((older.figure, older.tone), ('96%', WorkspaceUsageTone.exhausted));
    expect(older.detail.split('\n'), [
      'Claude Code',
      'Account 1',
      '96% used · resets in 2h 0m',
      'Read 2h ago',
      'Weekly — 96% used · resets in 2h 0m',
    ]);
    // A limit read long before the figure says no age of its own.
    final mixed = AccountUsage([
      AccountWindow(
        limit: AccountLimit.fiveHour,
        label: 'Session',
        usedPercent: 20,
        at: now.subtract(hours),
        resetsAt: now.add(const Duration(hours: 2)),
      ),
      ...read(
        60,
        ago: const Duration(minutes: 1),
        resets: now.add(const Duration(hours: 5)),
      ).windows,
    ]);
    expect(of(claude, mixed).detail.split('\n').skip(2), [
      '60% used · resets in 5h 0m',
      'Session — 20% used · resets in 2h 0m',
      'Weekly — 60% used · resets in 5h 0m',
    ]);
    // With another account beside it, each one's tooltip says how old its figure is, as one alone does (#6267).
    final several = _ofHere(
      [
        EngineAccounts(
          engine: AccountEngine.claude,
          accounts: [claude, account(AccountEngine.claude, inUse: false)],
        ),
      ],
      usageOf: (each) => each.inUse
          ? read(96, ago: hours)
          : read(4, ago: const Duration(minutes: 1)),
      now: now,
    ).accounts.single;
    expect(several.figures, '96% · 4%');
    expect(several.detail.split('\n'), [
      'Claude Code',
      'Account 1 — 96% used · resets in 2h 0m',
      'Read 2h ago',
      'System default — 4% used · resets in 2h 0m',
    ]);
    expect(several.perAccount.map((each) => each.tooltip), [
      'Account 1 · 96% used · resets in 2h 0m\nRead 2h ago',
      'System default · 4% used · resets in 2h 0m',
    ]);
    // At its reset it is none.
    final over = of(claude, read(96, ago: hours, resets: now)).accounts.single;
    expect((over.figure, over.tone), ('—', WorkspaceUsageTone.normal));
    expect(over.detail.split('\n'), [
      'Claude Code',
      'Account 1',
      'Usage unavailable',
    ]);
    // A limit stays until it resets, said in place of the week's figure however low that is (#6267): with the week spent
    // too, until the later reset. What was read with it says its age in the tooltip.
    final untilNine = account(
      AccountEngine.claude,
      limited: now.add(const Duration(minutes: 9)),
    );
    for (final (used, ago, reset, lines) in [
      (
        100.0,
        const Duration(minutes: 12),
        '2h 0m',
        ['Read 12 min ago', 'Weekly — 100% used · resets in 2h 0m'],
      ),
      (
        100.0,
        hours,
        '2h 0m',
        ['Read 2h ago', 'Weekly — 100% used · resets in 2h 0m'],
      ),
      (8.0, Duration.zero, '9m', ['Weekly — 8% used · resets in 2h 0m']),
    ]) {
      final shown = of(untilNine, read(used, ago: ago)).accounts.single;
      expect(
        (shown.figure, shown.tone),
        ('Limited', WorkspaceUsageTone.exhausted),
      );
      expect(shown.detail.split('\n').skip(2), [
        'Limited · resets in $reset',
        ...lines,
      ]);
    }
    // No figure but for an account that is signed in: not what was read before it was signed out.
    for (final state in AccountState.values) {
      if (state == AccountState.signedIn) continue;
      final usage = read(100), other = account(AccountEngine.claude);
      final shown = _ofHere(
        [
          EngineAccounts(
            engine: AccountEngine.claude,
            accounts: [
              account(
                AccountEngine.claude,
                state: state,
                limited: now.add(const Duration(minutes: 9)),
              ),
              other,
            ],
          ),
        ],
        usageOf: (_) => usage,
        now: now,
      ).accounts.single;
      expect((shown.figure, shown.tone), ('—', WorkspaceUsageTone.normal));
      expect(shown.detail, isNot(contains(RegExp('%|Limited|Session'))));
    }
    // One whose folder is gone stays, with nobody signed in to another either.
    final gone = _ofHere(
      [
        EngineAccounts(
          engine: AccountEngine.claude,
          accounts: [
            account(
              AccountEngine.claude,
              inUse: false,
              state: AccountState.signedOut,
            ),
            account(AccountEngine.claude, state: AccountState.missing),
          ],
        ),
      ],
      usageOf: (_) => read(30),
      now: now,
    ).accounts.single;
    expect(gone.figure, '—');
    expect(gone.detail, "Claude Code\nAccount 1's folder is gone.");
    // An engine nobody signed in to is not there, and no id names anybody.
    final both = _ofHere(
      [
        EngineAccounts(
          engine: AccountEngine.claude,
          accounts: [account(AccountEngine.claude, inUse: false), claude],
        ),
        EngineAccounts(
          engine: AccountEngine.codex,
          accounts: [
            const EngineAccount(
              id: 'codex',
              engine: AccountEngine.codex,
              isDefault: true,
              state: AccountState.signedOut,
              inUse: true,
            ),
            account(
              AccountEngine.codex,
              inUse: false,
              state: AccountState.signedOut,
            ),
          ],
        ),
      ],
      usageOf: (account) => account.inUse ? read(30) : read(60),
      now: now,
    );
    expect(both.accounts.map((each) => (each.id, each.figure)), [
      ('claude', '30%'),
    ]);
  });

  testWidgets(
    'a click lists the accounts, and a pick is used for new agents at once',
    (tester) async {
      final studio =
          _Daemon(
              'studio',
              claude: _claude(),
              codex: [
                _account('codex', inUse: true, usage: [_read(12)]),
              ],
            )
            ..notHere = [
              {
                'key': 't',
                'number': 6,
                'name': 'Team',
                'computers': ['book'],
              },
            ];
      final book = _Daemon(
        'book',
        claude: [
          _account('b', key: 'default', inUse: true, usage: [_read(80)]),
        ],
      );
      final f = _Fixture(tester, [studio, book]);
      await f.show();
      // The account's newest reading, on any computer.
      expect(f.figures('claude'), '80% · 4% · Limited · — +2');
      expect(f.figures('codex'), '12%');
      await f.tap(f.control('claude'));
      expect(f.rows.refreshes, 0, reason: 'The list is read');
      expect(find.byType(DesktopSearchPanel), findsNothing);
      for (final text in [
        'Claude Code',
        '●',
        'System default',
        '80% used · resets in 3h 11m',
        'Use Work on this machine',
        '4% used · resets in 3h 11m',
        'Use Account 2 on this machine',
        'Limited · resets in 30m',
        'Lab',
        'Sign in to see usage',
        'Account 4',
        'Folder not found',
        'Use Account 5 on this machine',
        'Uses an API key',
        'Sign in to Team on studio',
        'Manage accounts…',
      ]) {
        expect(f.says(text), findsOneWidget, reason: text);
      }
      expect(f.says('Codex'), findsNothing);
      expect(
        find.descendant(
          of: f.menu,
          matching: find.textContaining(RegExp('left|remaining')),
        ),
        findsNothing,
      );
      // Above the bar, beside what was clicked, and all of it in the window.
      final menu = tester.getRect(f.menu);
      final clicked = tester.getRect(f.control('claude'));
      expect(menu.bottom, lessThanOrEqualTo(clicked.top));
      expect(menu.left, closeTo(clicked.left, 12));
      // What can't be used is no button.
      for (final text in ['Sign in to see usage', 'Folder not found']) {
        await f.tap(f.says(text));
      }
      expect(f.picks(studio), isEmpty);
      expect(f.menu, findsOneWidget);

      studio.hold = Completer();
      await f.tap(f.says('Use Work on this machine'));
      expect(f.says('Work'), findsOneWidget);
      expect(f.says('Use System default on this machine'), findsOneWidget);
      expect(f.figures('claude'), '4% · 80% · Limited · — +2');
      studio.hold!.complete();
      await tester.pumpAndSettle();
      expect(f.picks(studio).map((each) => each['id']), ['work']);
      expect(f.says('Use System default on this machine'), findsOneWidget);

      // Only this computer's: the other one was not asked to change.
      expect(f.picks(book), isEmpty);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(f.menu, findsNothing);
      await f.tap(f.control('codex'));
      expect(f.says('Codex'), findsOneWidget);
      expect(f.says('Claude Code'), findsNothing);
      await f.tap(f.control('codex'));
      expect(f.menu, findsNothing, reason: 'Its control closes it');
      await f.tap(f.control('codex'));
      await f.tap(f.says('Manage accounts…'));
      expect(f.menu, findsNothing);
      expect(f.overTheScreen, findsOneWidget);
    },
  );

  testWidgets(
    'the account in use is named while its folder is gone, and another is picked',
    (tester) async {
      final studio = _Daemon(
        'studio',
        claude: [
          _account('default', usage: [_read(73)]),
          _account(
            'work',
            number: 1,
            name: 'Work',
            state: 'missing',
            inUse: true,
            limited: const Duration(hours: 1),
          ),
        ],
      );
      // The same account has room, as another computer reads it.
      final book = _Daemon(
        'book',
        claude: [
          _account('b', key: 'work', inUse: true, usage: [_read(4)]),
        ],
      );
      final f = _Fixture(tester, [studio, book]);
      await f.show();
      // Its figure says nothing, and the account beside it here follows as any other.
      expect(f.figures('claude'), '— · 73%');
      final usage = WorkspaceSubscriptionUsage.of(
        f.app.accounts,
        const [],
        DateTime.now(),
      ).accounts.single;
      expect(
        usage.detail,
        "Claude Code\nWork's folder is gone.\n"
        'System default — 73% used · resets in 3h 11m',
      );
      expect(usage.tone, WorkspaceUsageTone.normal);
      expect(
        find.byTooltip("Claude Code\nWork's folder is gone."),
        findsOneWidget,
      );

      await f.tap(f.control('claude'));
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('accounts-menu:work')),
          matching: find.text('●'),
        ),
        findsOneWidget,
      );
      expect(f.says('Folder not found'), findsOneWidget);
      await f.tap(f.says('Use System default on this machine'));
      expect(f.picks(studio).single['id'], 'default');
      // No longer in use, Work has its figure from the book, where it is signed in.
      expect(f.figures('claude'), '73% · 4%');
    },
  );

  testWidgets('a pick that is refused goes back and says why', (tester) async {
    final studio = _Daemon('studio', claude: _claude())..refuse = 'INTERNAL';
    final f = _Fixture(tester, [studio]);
    await f.show();
    await f.tap(f.control('claude'));
    studio.hold = Completer();
    await f.tap(f.says('Use Work on this machine'));
    expect(f.says('Use Work on this machine'), findsNothing);
    studio.hold!.complete();
    await tester.pumpAndSettle();
    expect(f.says('Use Work on this machine'), findsOneWidget);
    expect(f.says("Couldn't save that. Try again."), findsOneWidget);
    expect(f.figures('claude'), '73% · 4% · Limited · — +2');
    // Closed before the answer, the window says it.
    studio.hold = Completer();
    await f.tap(f.says('Use Work on this machine'));
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    studio.hold!.complete();
    await tester.pump();
    await tester.pump();
    expect(
      find.descendant(
        of: find.byType(SnackBar),
        matching: find.text("Couldn't save that. Try again."),
      ),
      findsOneWidget,
    );
    await tester.pumpAndSettle();
  });

  testWidgets('System default can be picked while it is signed out', (
    tester,
  ) async {
    final studio = _Daemon(
      'studio',
      claude: [
        _account('default', state: 'out'),
        _account(
          'gone',
          number: 1,
          name: 'Work',
          state: 'missing',
          inUse: true,
        ),
      ],
    );
    final f = _Fixture(tester, [studio]);
    await f.show();
    await f.tap(f.control('claude'));
    expect(f.says('Sign in to see usage'), findsOneWidget);
    await f.tap(f.says('Use System default on this machine'));
    expect(f.picks(studio).map((each) => each['id']), ['default']);
  });

  _Json old(Duration ago) => {
    ..._read(61),
    'at': DateTime.now().subtract(ago).millisecondsSinceEpoch,
  };

  testWidgets(
    'an old reading says its reset in its row, never its age (#6267)',
    (tester) async {
      final f = _Fixture(tester, [
        _Daemon(
          'studio',
          claude: [
            _account(
              'default',
              inUse: true,
              usage: [old(const Duration(hours: 2, minutes: 9))],
            ),
            _account(
              'work',
              number: 1,
              name: 'Work',
              usage: [old(const Duration(minutes: 12))],
            ),
          ],
        ),
      ]);
      await f.show();
      expect(f.figures('claude'), '61% · 61%');
      await f.tap(f.control('claude'));
      expect(f.says('61% used · resets in 3h 11m'), findsNWidgets(2));
      expect(find.textContaining(' ago'), findsNothing);
    },
  );

  testWidgets(
    'an old figure stays in the bar until its reset, with nothing read',
    (tester) async {
      final f = _Fixture(tester, native: true, [
        _Daemon(
          'studio',
          claude: [
            _account(
              'default',
              inUse: true,
              usage: [old(const Duration(hours: 2, minutes: 9))],
            ),
          ],
        ),
      ]);
      await f.show();
      String? figure() {
        final usage = f.updates.last['subscriptionUsage'] as Map;
        return ((usage['fields'] as List).single as Map)['text'] as String?;
      }

      expect(figure(), '61%');
      // Its reset is in 3h 11m 50s.
      await tester.pump(const Duration(hours: 3, minutes: 10));
      expect(figure(), '61%');
      await tester.pump(const Duration(minutes: 3));
      expect(figure(), '—');
    },
  );

  testWidgets('old figures are whole in the bar, or under +N', (tester) async {
    final now = DateTime.now();
    final usage = _ofHere(
      [
        for (final engine in AccountEngine.values)
          EngineAccounts(
            engine: engine,
            accounts: [
              EngineAccount(
                id: engine.name,
                engine: engine,
                isDefault: true,
                state: AccountState.signedIn,
                inUse: true,
              ),
            ],
          ),
      ],
      usageOf: (_) => AccountUsage([
        AccountWindow(
          limit: AccountLimit.weekly,
          label: 'Weekly',
          usedPercent: 61,
          at: now.subtract(const Duration(hours: 2)),
          resetsAt: now.add(const Duration(days: 2)),
        ),
      ]),
      now: now,
    );
    Future<void> show(double width) => tester.pumpWidget(
      MaterialApp(
        home: Center(
          child: SizedBox(
            width: width,
            child: WorkspaceSubscriptionStrip(
              usage: usage,
              foreground: Colors.white,
              surface: Colors.black,
              onOpen: (_, _) {},
            ),
          ),
        ),
      ),
    );
    await show(600);
    expect(find.text('61%'), findsNWidgets(2));
    final whole = tester.getSize(find.text('61%').first);
    final both = AccountEngine.values
        .map(
          (each) => find.byKey(ValueKey('workspace-subscription:${each.name}')),
        )
        .fold(0.0, (width, each) => width + tester.getSize(each).width);
    await show(both - 1);
    expect(find.text('61%'), findsOneWidget);
    expect(find.text('+1'), findsOneWidget);
    expect(tester.getSize(find.text('61%')), whole);
  });

  testWidgets('the keyboard picks too', (tester) async {
    final studio = _Daemon('studio', claude: _claude());
    final f = _Fixture(tester, [studio]);
    await f.show();
    await f.tap(f.control('claude'));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(f.picks(studio).map((each) => each['id']), ['work']);
  });

  testWidgets('the keyboard signs in to one that is not here too', (
    tester,
  ) async {
    final studio = _Daemon('studio', claude: [_account('default', inUse: true)])
      ..notHere = [
        {'key': 't', 'number': 6, 'name': 'Team'},
      ];
    final f = _Fixture(tester, [studio]);
    await f.show();
    await f.tap(f.control('claude'));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(f.menu, findsNothing);
    expect(f.overTheScreen, findsOneWidget);
    expect(
      studio.asked.where((each) => each['type'] == 'accounts_add'),
      hasLength(1),
    );
  });

  testWidgets(
    'a computer whose Harness has no accounts still answers a click',
    (tester) async {
      final f = _Fixture(tester, [_Daemon('studio')]);
      f.rows.values = [
        {
          'engine': 'claude',
          'title': 'Anthropic',
          'account': 'ada@example.invalid',
          'usedPercent': 73.0,
          'status': '73% used',
          'details': ['Weekly — 73% used'],
        },
        {
          'engine': 'codex',
          'title': 'OpenAI',
          'account': '',
          'usedPercent': null,
          'status': 'Usage unavailable',
        },
      ];
      await f.show();
      await f.tap(f.control('claude:0'));
      // What it shows may be old too.
      expect(f.rows.refreshes, 1);
      expect(f.says('73% used'), findsOneWidget);
      expect(f.says('ada@example.invalid'), findsOneWidget);
      expect(f.says('Manage accounts…'), findsOneWidget);
      expect(find.textContaining('on this machine'), findsNothing);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await f.tap(f.control('codex:0'));
      expect(f.says('Usage unavailable'), findsOneWidget);
      expect(find.textContaining('0%'), findsNothing);
    },
  );

  testWidgets('the native bar has the same, under an id that names nobody', (
    tester,
  ) async {
    final studio = _Daemon(
      'studio',
      claude: _claude(),
      codex: [
        _account('codex', inUse: true, usage: [_read(12)]),
      ],
    );
    final f = _Fixture(tester, [studio], native: true);
    await f.show();
    final usage = f.updates.last['subscriptionUsage']! as Map;
    expect(
      [
        for (final field in usage['fields'] as List)
          (field['field'], field['text']),
      ],
      [('claude', '73% · 4% · Limited · — +2'), ('codex', '12%')],
    );
    expect('$usage', isNot(contains('example.invalid')));
    expect('$usage', isNot(contains(RegExp('left|remaining|allowance'))));
    await f.nativeClick('claude');
    expect(f.says('Use Work on this machine'), findsOneWidget);
    expect(f.says('Codex'), findsNothing);
    await f.nativeClick('claude');
    expect(f.menu, findsNothing, reason: 'Its control closes it');
    // Its +N, or the keyboard's press: every engine.
    await f.nativeClick(null);
    expect(f.says('Claude Code'), findsOneWidget);
    expect(f.says('Codex'), findsOneWidget);
    await f.tap(f.says('Use Work on this machine'));
    expect(
      ((f.updates.last['subscriptionUsage']! as Map)['fields'] as List)
          .first['text'],
      '4% · 73% · Limited · — +2',
    );
  });

  testWidgets('lays out with large text, and scrolls where it is too long', (
    tester,
  ) async {
    // As wide as letters are: the tests' own font has square ones.
    final mono = rootBundle.load('assets/fonts/roboto-mono/RobotoMono.ttf');
    await (FontLoader(grid.AppType.sansFamily)..addFont(mono)).load();
    final f = _Fixture(tester, [
      _Daemon(
        'studio',
        claude: [
          ..._claude().where((each) => each['id'] != 'gone'),
          _account('gone', number: 4, name: 'g' * 64, state: 'missing'),
        ],
      ),
    ]);
    await f.app.accounts.refreshAll();
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(500, 500);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.light),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: const TextScaler.linear(2)),
          child: child!,
        ),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => unawaited(
                showPaneMenu<void>(
                  context: context,
                  above: true,
                  position: const RelativeRect.fromLTRB(40, 0, 140, 60),
                  minWidth: WorkspaceAccountsMenu.width,
                  maxWidth: WorkspaceAccountsMenu.width,
                  body: (close) => WorkspaceAccountsMenu(
                    accounts: f.app.accounts,
                    subscriptions: f.rows,
                    engine: null,
                    onManage: () => close(null),
                    onSignIn: (_) {},
                    onRefused: (_) {},
                  ),
                ),
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
    await f.tap(find.text('Open'));
    expect(tester.takeException(), isNull);
    expect(
      tester.getRect(f.menu),
      rectMoreOrLessEquals(const Rect.fromLTRB(40, 8, 360, 440), epsilon: 2),
    );
    // Whole, under a name that is cut.
    final gone = tester.renderObject<RenderParagraph>(
      f.says('Folder not found'),
    );
    expect(
      gone.getMaxIntrinsicWidth(double.infinity),
      lessThanOrEqualTo(gone.size.width),
    );
    await tester.scrollUntilVisible(
      f.says('Manage accounts…'),
      80,
      scrollable: find
          .descendant(of: f.menu, matching: find.byType(Scrollable))
          .first,
    );
    await f.tap(f.says('Manage accounts…'));
    expect(f.menu, findsNothing);
  });

  group('every account of an engine here, in the bar', () {
    List<_Json> accounts(int count, {String inUse = 'default'}) => [
      for (final (id, number, name, used) in [
        ('default', null, 'Personal', 73.0),
        ('work', 1, 'Work', 4.0),
        ('lab', 2, 'Lab', null),
        ('big', 3, null, 85.0),
        ('team', 4, 'Team', 1.0),
      ].take(count))
        _account(
          id,
          number: number,
          name: name,
          inUse: id == inUse,
          usage: [?(used == null ? null : _read(used))],
        ),
    ];

    for (final native in [false, true]) {
      final on = native ? 'in the Mac\'s payload' : 'on the Flutter footer';

      /// What the bar draws for Claude Code, and each part's colour.
      List<(String, Color)> drawn(_Fixture f) {
        if (native) {
          final usage = f.updates.last['subscriptionUsage']! as Map;
          final field = (usage['fields'] as List).cast<Map>().firstWhere(
            (each) => each['field'] == 'claude',
          );
          return [
            for (final each in (field['segments'] as List).cast<Map>())
              (each['text'] as String, Color(each['foreground'] as int)),
          ];
        }
        // One span for each part, each in its own colour.
        return [
          for (final text in f.tester.widgetList<Text>(
            find.descendant(
              of: f.control('claude'),
              matching: find.byType(Text),
            ),
          ))
            for (final span
                in (text.textSpan as TextSpan?)?.children?.cast<TextSpan>() ??
                    [TextSpan(text: text.data, style: text.style)])
              (span.text!, span.style!.color!),
        ];
      }

      String said(_Fixture f) => drawn(f).map((each) => each.$1).join();

      testWidgets('1, 2, 4 and 5 accounts ($on)', (tester) async {
        for (final (count, figures) in [
          (1, '73%'),
          (2, '73% · 4%'),
          (4, '73% · 4% · — · 85%'),
          (5, '73% · 4% · — · 85% +1'),
        ]) {
          // A new window for each.
          await tester.pumpWidget(const SizedBox());
          final f = _Fixture(tester, [
            _Daemon('studio', claude: accounts(count)),
          ], native: native);
          await f.show();
          expect(said(f), figures, reason: '$count accounts');
          if (count == 1) continue;
          final parts = drawn(f);
          final surface = grid.AppTheme.palette.value.workspace;
          // The one in use in the bar's ink, the others quieter.
          final quiet = parts[1].$2;
          expect(parts.first.$2, isNot(quiet));
          expect(parts[2].$2, quiet);
          if (count >= 4) {
            expect(
              parts[6].$2,
              statusLineInkOnSurface(grid.AppPalette.usageLow, surface),
            );
          }
          final tooltip = [
            'Claude Code',
            'System default — 73% used · resets in 3h 11m',
            'Work — 4% used · resets in 3h 11m',
            if (count >= 4) ...[
              'Lab — Usage unavailable',
              'Account 3 — 85% used · resets in 3h 11m',
            ],
            if (count == 5) 'Team — 1% used · resets in 3h 11m',
          ].join('\n');
          if (native) {
            final usage = f.updates.last['subscriptionUsage']! as Map;
            expect((usage['fields'] as List).first['detail'], tooltip);
          }
        }
      });

      testWidgets('each figure says whose it is ($on)', (tester) async {
        final semantics = tester.ensureSemantics();
        final f = _Fixture(tester, [
          _Daemon('studio', claude: accounts(5)),
        ], native: native);
        await f.show();
        // Each figure's tooltip and what a screen reader hears, the ` · ` before it with it.
        const figures = [
          (
            '73%',
            'Claude Code\nSystem default · 73% used · resets in 3h 11m',
            'Claude Code: System default, 73% used',
          ),
          ('4%', 'Work · 4% used · resets in 3h 11m', 'Work, 4% used'),
          ('—', 'Lab · Usage unavailable', 'Lab, Usage unavailable'),
          (
            '85%',
            'Account 3 · 85% used · resets in 3h 11m',
            'Account 3, 85% used',
          ),
          (' +1', 'Team · 1% used · resets in 3h 11m', '1 more: Team, 1% used'),
        ];
        if (native) {
          final usage = f.updates.last['subscriptionUsage']! as Map;
          final field = (usage['fields'] as List).cast<Map>().first;
          final segments = (field['segments'] as List).cast<Map>();
          expect(
            [
              for (final each in segments)
                (each['text'], each['tooltip'], each['label']),
            ],
            [
              for (final (index, (figure, tooltip, label)) in figures.indexed)
                if (index == 0)
                  (figure, tooltip, label)
                else if (index < 4) ...[
                  (' · ', tooltip, label),
                  (figure, tooltip, label),
                ] else
                  (figure, tooltip, label),
            ],
          );
          expect('$usage', isNot(contains('example.invalid')));
          semantics.dispose();
          return;
        }
        final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
        addTearDown(mouse.removePointer);
        for (final (_, tooltip, label) in figures) {
          final figure = find.byTooltip(tooltip);
          expect(figure, findsOneWidget, reason: tooltip);
          await mouse.moveTo(tester.getCenter(figure));
          await tester.pump(const Duration(seconds: 1));
          expect(find.text(tooltip), findsOneWidget, reason: 'hovered');
          await mouse.moveTo(Offset.zero);
          await tester.pumpAndSettle();
          // One node for each figure, named, and a press opens the menu.
          final node = tester.getSemantics(find.bySemanticsLabel(label));
          expect(
            node.getSemanticsData().hasAction(SemanticsAction.tap),
            isTrue,
          );
        }
        // The control as a whole says no more than its figures.
        expect(find.bySemanticsLabel(RegExp('^Claude Code\n')), findsNothing);
        tester.semantics.tap(find.semantics.byLabel('Work, 4% used'));
        await tester.pumpAndSettle();
        expect(f.menu, findsOneWidget);
        expect(f.says('Use Work on this machine'), findsOneWidget);
        semantics.dispose();
      });

      testWidgets('another in use comes first; a click opens the menu ($on)', (
        tester,
      ) async {
        final studio = _Daemon('studio', claude: accounts(4));
        final f = _Fixture(tester, [studio], native: native);
        await f.show();
        await (native ? f.nativeClick('claude') : f.tap(f.control('claude')));
        expect(f.menu, findsOneWidget);
        await f.tap(f.says('Use Work on this machine'));
        await tester.pumpAndSettle();
        expect(said(f), '4% · 73% · — · 85%');
      });
    }

    testWidgets('a narrow window keeps the first figure alone', (tester) async {
      final semantics = tester.ensureSemantics();
      final f = _Fixture(tester, [
        _Daemon(
          'studio',
          claude: accounts(5),
          codex: [
            _account('c', inUse: true, usage: [_read(12)]),
          ],
        ),
      ]);
      await f.show();

      expect(f.figures('claude'), '73% · 4% · — · 85% +1');
      const work = 'Work · 4% used · resets in 3h 11m';
      expect(find.byTooltip(work), findsOneWidget);
      tester.view.physicalSize = const Size(800, 800);
      await tester.pumpAndSettle();
      expect(f.figures('claude'), '73%');
      // A figure left out takes its tooltip and name with it.
      expect(find.byTooltip(work), findsNothing);
      expect(find.bySemanticsLabel('Work, 4% used'), findsNothing);
      expect(
        find.byTooltip(
          'Claude Code\nSystem default · 73% used · resets in 3h 11m',
        ),
        findsOneWidget,
      );
      expect(f.control('codex'), findsOneWidget);
      // Engines go under +N only after that.
      tester.view.physicalSize = const Size(720, 800);
      await tester.pumpAndSettle();
      expect(f.figures('claude'), '73%');
      expect(f.control('codex'), findsNothing);
      expect(
        find.byKey(const ValueKey('workspace-subscriptions-overflow')),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
      semantics.dispose();
    });
  });

  testWidgets(
    'with agents running on other accounts, a pick asks first: New only, or Move all as well (#5820)',
    (tester) async {
      final studio = _Daemon(
        'studio',
        claude: [
          {
            ..._account('default', inUse: true, usage: [_read(73)]),
            'agents': ['a1', 'a2'],
          },
          {
            ..._account('work', number: 1, name: 'Work', usage: [_read(4)]),
            'agents': <String>[],
          },
        ],
      );
      final f = _Fixture(tester, [studio]);
      await f.show();
      await f.tap(f.control('claude'));
      await f.tap(f.says('Use Work on this machine'));
      expect(find.text('Use Work on studio'), findsOneWidget);
      expect(find.text('4% used · resets in 3h 11m'), findsWidgets);
      await f.tap(find.text('New only'));
      expect(
        studio.asked
            .where((each) => each['type'] == 'accounts_update')
            .map((each) => each['action']),
        ['use'],
      );

      if (f.menu.evaluate().isEmpty) await f.tap(f.control('claude'));
      await f.tap(f.says('Use System default on this machine'));
      // Work has none on it: nothing to ask.
      expect(find.text('Use System default on studio'), findsNothing);
      if (f.menu.evaluate().isEmpty) await f.tap(f.control('claude'));
      studio.claude = [
        {
          ...studio.claude![0],
          'agents': ['a1', 'a2'],
        },
        {...studio.claude![1]},
      ];
      await f.tap(f.says('Use Work on this machine'));
      await f.tap(find.text('Move all'));
      expect(
        studio.asked
            .where((each) => each['type'] == 'accounts_update')
            .map((each) => each['action']),
        ['use', 'use', 'use', 'move'],
      );
      if (f.menu.evaluate().isEmpty) await f.tap(f.control('claude'));
      expect(f.says('Moving · 2 left'), findsOneWidget);
      await f.tap(find.descendant(of: f.menu, matching: find.text('Stop')));
      expect(studio.asked.last, containsPair('action', 'stop'));
    },
  );

  group('the accounts of each of the person\'s computers, each once (#6324)', () {
    /// This computer: System default in use, and Work, which the book has too.
    _Daemon studio() =>
        _Daemon(
            'studio',
            claude: [
              _account('default', inUse: true, usage: [_read(73)]),
              _account('work', number: 1, name: 'Work', usage: [_read(4)]),
            ],
          )
          ..notHere = [
            {
              'key': 'home',
              'name': 'Home',
              'computers': ['book'],
            },
            {
              'key': 'team',
              'number': 2,
              'name': 'Team',
              'computers': ['book'],
            },
          ];

    /// The book: Home, its System default, and Team, which only it has; Work, read there too. Its Codex, which this
    /// computer has none of.
    _Daemon book() => _Daemon(
      'book',
      claude: [
        _account('home', inUse: true, usage: [_read(20)]),
        _account('bw', key: 'work', number: 1, name: 'Work', usage: [_read(9)]),
        _account('team', number: 2, name: 'Team', usage: [_read(55)]),
      ],
      codex: [
        _account('cx', inUse: true, usage: [_read(12)]),
      ],
    );

    const alone = [
      'Claude Code\nSystem default · 73% used · resets in 3h 11m',
      'Work · 9% used · resets in 3h 11m\nOn: studio, book',
      'Home · 20% used · resets in 3h 11m\nOn: book',
      'Team · 55% used · resets in 3h 11m\nOn: book',
    ];

    /// The tooltip of each part of [id]'s control: one for each figure.
    List<String?> tooltips(_Fixture f, [String id = 'claude']) => [
      for (final control in f.tester.widgetList<WorkspaceBarControl>(
        find.descendant(
          of: f.control(id),
          matching: find.byType(WorkspaceBarControl),
        ),
      ))
        control.tooltip,
    ];

    /// The line under the menu's row [title].
    Finder lineUnder(_Fixture f, String title) => find.descendant(
      of: find.ancestor(of: f.says(title), matching: find.byType(PaneMenuRow)),
      matching: find.byWidgetPredicate(
        (widget) => widget is Text && widget.data != title,
      ),
    );

    String said(Finder finder) =>
        (finder.evaluate().single.widget as Text).data!;

    testWidgets(
      'one on both computers and one on the other alone; the other off, the account removed there, and unlinked',
      (tester) async {
        final here = studio(), there = book();
        final f = _Fixture(tester, [here, there]);
        await f.show();
        // Work's newest reading is the book's. The book's own come after this computer's, as the book has them.
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        expect(tooltips(f), alone);
        expect(f.figures('codex'), '12%');
        await f.tap(f.control('claude'));
        expect(
          said(lineUnder(f, 'Sign in to Home on studio')),
          '20% used · resets in 3h 11m',
        );
        expect(
          said(lineUnder(f, 'Sign in to Team on studio')),
          '55% used · resets in 3h 11m',
        );
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();

        // Off: what it had stays, with its last readings, and nothing asks it.
        f.app.accounts.machineConnected('book');
        await tester.pumpAndSettle();
        // As the app has it go off: no line to it, and its accounts told.
        f.app.machineStates['book']!.connectionStatus =
            ConnectionStatus.disconnected;
        f.app.accounts.machineGone('book');
        await tester.pumpAndSettle();
        expect(f.app.accounts.computers.map((each) => (each.id, each.online)), [
          ('studio', true),
          ('book', false),
        ]);
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        expect(tooltips(f), alone);
        expect(f.figures('codex'), '12%');
        await f.tap(f.control('claude'));
        expect(
          said(lineUnder(f, 'Sign in to Team on studio')),
          '55% used · resets in 3h 11m',
        );
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();

        // Back, with Team removed there: it goes.
        there.claude = [
          for (final each in there.claude!)
            if (each['id'] != 'team') each,
        ];
        f.app.machineStates['book']!.connectionStatus =
            ConnectionStatus.connected;
        f.app.accounts.machineConnected('book');
        await tester.pump(AccountsController.connectEvery);
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · 9% · 20%');

        // Unlinked: what only it had goes at once, and Work is this computer's alone.
        f.app.machineStates['book']!.needsLink = true;
        f.app.notifyListeners();
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · 4%');
        expect(tooltips(f), [
          // A minute on, for the book's list.
          'Claude Code\nSystem default · 73% used · resets in 3h 10m',
          'Work · 4% used · resets in 3h 10m',
        ]);
        expect(f.control('codex'), findsNothing);
      },
    );

    testWidgets(
      'one email is one figure, whose tooltip names each reading and which is Limited; one with no email goes by its key',
      (tester) async {
        final here = _Daemon(
          'studio',
          claude: [
            {
              ..._account(
                'default',
                key: 'a1',
                inUse: true,
                usage: [_read(30)],
              ),
              'email': 'ada@example.invalid',
              'organization': 'Acme',
            },
          ],
        )..notHere = studio().notHere;
        final there = _Daemon(
          'book',
          claude: [
            _account('home', inUse: true, usage: [_read(20)]),
            {
              ..._account(
                'lab',
                key: 'a2',
                number: 1,
                name: 'Lab',
                limited: const Duration(minutes: 30, seconds: 9),
              ),
              'email': 'ADA@example.invalid',
              'organization': 'Lab Co',
            },
            // Neither in use here: the more used is the figure.
            {
              ..._account('g1', number: 2, name: 'Grace', usage: [_read(10)]),
              'email': 'grace@example.invalid',
              'plan': 'pro',
            },
            {
              ..._account('g2', number: 3, usage: [_read(60)]),
              'email': 'grace@example.invalid',
              'plan': 'max',
            },
          ],
          codex: [
            {
              ..._account('c0', inUse: true, usage: [_read(40)]),
              'email': null,
            },
            {
              ..._account('c1', number: 1, usage: [_read(70)]),
              'email': null,
            },
          ],
        );
        final f = _Fixture(tester, [here, there]);
        await f.show();
        expect(f.figures('claude'), '30% · 20% · 60%');
        expect(tooltips(f), [
          'Claude Code\nSystem default · Acme · 30% used · resets in 3h 11m\n'
              'Lab · Lab Co · Limited · resets in 30m\nOn: book',
          'Home · 20% used · resets in 3h 11m\nOn: book',
          'Account 3 · Max · 60% used · resets in 3h 11m\nOn: book\n'
              'Grace · Pro · 10% used · resets in 3h 11m\nOn: book',
        ]);
        // Codex says no email: each is its own, also where nobody uses Codex here.
        expect(f.figures('codex'), '40% · 70%');
        // No email in the footer.
        expect(
          '${tooltips(f)}${tooltips(f, 'codex')}',
          isNot(contains('example.invalid')),
        );
        expect(find.textContaining('example.invalid'), findsNothing);

        // The same Codex account here, with no email either, is one.
        here.codex = [
          {
            ..._account('cx', key: 'c1', inUse: true, usage: [_read(70)]),
            'email': null,
          },
        ];
        await f.app.accounts.refresh('studio');
        await tester.pumpAndSettle();
        expect(f.figures('codex'), '70% · 40%');
      },
    );

    testWidgets(
      'five accounts are four figures and +1; a computer shared with the person shows none of its',
      (tester) async {
        final theirs = _Daemon(
          'theirs',
          claude: [
            _account('grace', inUse: true, usage: [_read(88)]),
            _account('g2', number: 1, name: 'Grace', usage: [_read(99)]),
          ],
        );
        final f = _Fixture(
          tester,
          [studio(), book(), theirs],
          shared: {'theirs'},
        );
        await f.show();
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        final there = book()
          ..claude = [
            ...book().claude!,
            _account('lab', number: 3, name: 'Lab', usage: [_read(1)]),
          ];
        await tester.pumpWidget(const SizedBox());
        final g = _Fixture(
          tester,
          [studio(), there, theirs],
          shared: {'theirs'},
        );
        await g.show();
        expect(g.figures('claude'), '73% · 9% · 20% · 55% +1');
        expect(tooltips(g).last, 'Lab · 1% used · resets in 3h 11m\nOn: book');
        expect(
          '${tooltips(g)}',
          isNot(contains(RegExp('theirs|88%|99%|Grace'))),
        );
        await g.tap(g.control('claude'));
        expect(
          find.descendant(
            of: g.menu,
            matching: find.textContaining(RegExp('theirs|88%|99%|Grace')),
          ),
          findsNothing,
        );
      },
    );

    testWidgets(
      'a new reading and a window that resets reach the footer, with nothing asked',
      (tester) async {
        final here = studio(), there = book();
        final f = _Fixture(tester, [here, there]);
        await f.show();
        there.claude = [
          for (final each in there.claude!)
            each['id'] == 'team'
                ? {
                    ...each,
                    'usage': [_read(66)],
                  }
                : each,
        ];
        await f.app.accounts.refresh('book');
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · 9% · 20% · 66%');
        final asked = here.asked.length + there.asked.length;
        // Each resets in 3h 11m 50s.
        await tester.pump(const Duration(hours: 3, minutes: 10));
        expect(f.figures('claude'), '73% · 9% · 20% · 66%');
        await tester.pump(const Duration(minutes: 3));
        expect(f.figures('claude'), '— · — · — · —');
        expect(f.figures('codex'), '—');
        expect(here.asked.length + there.asked.length, asked);
      },
    );

    for (final native in [false, true]) {
      testWidgets(
        'the footer is drawn no more often while the lists stay (native=$native)',
        (tester) async {
          final f = _Fixture(tester, [studio(), book()], native: native);
          await f.show();
          final updates = f.updates.length;
          var builds = 0;
          debugOnRebuildDirtyWidget = (element, _) {
            if (element.widget is SwarmScreen) builds++;
          };
          try {
            for (var minute = 0; minute < 5; minute++) {
              await tester.pump(const Duration(minutes: 1));
            }
          } finally {
            debugOnRebuildDirtyWidget = null;
          }
          expect((builds, f.updates.length - updates), (0, 0));
        },
      );
    }

    testWidgets(
      'one signed out here and in on another computer has its figure from there; signed in on none, it says sign in',
      (tester) async {
        final here = studio()
          ..claude = [
            _account('default', inUse: true, usage: [_read(73)]),
            _account('work', number: 1, name: 'Work', state: 'out'),
          ];
        final there = book();
        final f = _Fixture(tester, [here, there]);
        await f.show();
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        expect(tooltips(f), [
          alone[0],
          'Work · 9% used · resets in 3h 11m\nOn: book',
          ...alone.skip(2),
        ]);
        // Its row in the menu says where it is signed out, with the footer's figure of it and no reset: one line.
        await f.tap(f.control('claude'));
        expect(said(lineUnder(f, 'Work')), 'Signed out here · 9% used');
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();

        there.claude = [
          for (final each in there.claude!)
            each['id'] == 'bw'
                ? {...each, 'state': 'out', 'email': null}
                : each,
        ];
        await f.app.accounts.refresh('book');
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · — · 20% · 55%');
        expect(tooltips(f)[1], 'Work · Sign in to see usage');
        await f.tap(f.control('claude'));
        expect(said(lineUnder(f, 'Work')), 'Sign in to see usage');
      },
    );

    for (final (case_, row, line) in [
      (
        'at its limit there',
        _account(
          'bw',
          key: 'work',
          number: 1,
          name: 'Work',
          limited: const Duration(minutes: 30),
          usage: [_read(9)],
        ),
        'Signed out here · Limited',
      ),
      (
        'with no reading yet',
        _account('bw', key: 'work', number: 1, name: 'Work'),
        'Signed out here',
      ),
    ]) {
      testWidgets(
        'one signed out here and in on another computer $case_ says so in the menu as the footer does',
        (tester) async {
          final here = studio()
            ..claude = [
              _account('default', inUse: true, usage: [_read(73)]),
              _account('work', number: 1, name: 'Work', state: 'out'),
            ];
          final there = book()
            ..claude = [
              for (final each in book().claude!)
                each['id'] == 'bw' ? row : each,
            ];
          final f = _Fixture(tester, [here, there]);
          await f.show();
          expect(
            f.figures('claude'),
            '73% · ${line.endsWith('Limited') ? 'Limited' : '—'} · 20% · 55%',
          );
          await f.tap(f.control('claude'));
          expect(said(lineUnder(f, 'Work')), line);
        },
      );
    }

    testWidgets(
      'the account new agents use here, signed out here, says sign in though another computer has it signed in',
      (tester) async {
        final here = studio()
          ..claude = [
            _account('default', usage: [_read(73)]),
            _account(
              'work',
              number: 1,
              name: 'Work',
              state: 'out',
              inUse: true,
            ),
          ];
        final f = _Fixture(tester, [here, book()]);
        await f.show();
        expect(f.figures('claude'), '— · 73% · 20% · 55%');
        expect(
          tooltips(f).first,
          'Claude Code\nWork · Sign in to see usage\nOn: book',
        );
        await f.tap(f.control('claude'));
        expect(
          find.descendant(
            of: f.menu,
            matching: find.text('Sign in to see usage'),
          ),
          findsOneWidget,
        );
        expect(
          find.descendant(
            of: f.menu,
            matching: find.textContaining('Signed out here'),
          ),
          findsNothing,
        );
      },
    );

    for (final (state, on) in [
      ('missing', 'book'),
      ('unknown', 'studio, book'),
    ]) {
      testWidgets(
        'one whose state here is $state and in on another computer has its figure from there',
        (tester) async {
          final here = studio()
            ..claude = [
              _account('default', inUse: true, usage: [_read(73)]),
              _account('work', number: 1, name: 'Work', state: state),
            ];
          final f = _Fixture(tester, [here, book()]);
          await f.show();
          expect(f.figures('claude'), '73% · 9% · 20% · 55%');
          expect(tooltips(f)[1], 'Work · 9% used · resets in 3h 11m\nOn: $on');
        },
      );
    }

    testWidgets(
      'a computer back again keeps its accounts while its list is read',
      (tester) async {
        final there = book();
        final f = _Fixture(tester, [studio(), there]);
        await f.show();
        f.app.accounts.machineConnected('book');
        await tester.pumpAndSettle();
        f.app.machineStates['book']!.connectionStatus =
            ConnectionStatus.disconnected;
        f.app.accounts.machineGone('book');
        f.app.notifyListeners();
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');

        // Back after its minute: its list is read at once, and held on its way.
        await tester.pump(AccountsController.connectEvery);
        final held = there.holdList = Completer<void>();
        f.app.machineStates['book']!.connectionStatus =
            ConnectionStatus.connected;
        f.app.accounts.machineConnected('book');
        f.app.notifyListeners();
        await tester.pump();
        expect(there.asked.last, containsPair('type', 'accounts_list'));
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        expect(f.figures('codex'), '12%');

        there.holdList = null;
        held.complete();
        await tester.pumpAndSettle();
        expect(f.figures('claude'), '73% · 9% · 20% · 55%');
        expect(f.figures('codex'), '12%');
      },
    );

    testWidgets('a computer renamed is named so in On:', (tester) async {
      final f = _Fixture(tester, [studio(), book()]);
      await f.show();
      final book_ = f.app.machineStates['book']!;
      book_.machine = book_.machine.copyWith(name: 'Laptop');
      f.app.notifyListeners();
      await tester.pumpAndSettle();
      expect(
        tooltips(f)[1],
        'Work · 9% used · resets in 3h 11m\nOn: studio, Laptop',
      );
      expect(tooltips(f)[2], 'Home · 20% used · resets in 3h 11m\nOn: Laptop');
    });

    testWidgets(
      'macOS\'s footer, Flutter\'s and the compact one say the same',
      (tester) async {
        Future<_Fixture> show({
          bool native = false,
          WorkspaceChrome? chrome,
        }) async {
          await tester.pumpWidget(const SizedBox());
          final f = _Fixture(
            tester,
            [studio(), book()],
            native: native,
            chrome: chrome,
          );
          await f.show();
          return f;
        }

        final mac = await show(native: true);
        final fields =
            (mac.updates.last['subscriptionUsage']! as Map)['fields'] as List;
        final said = [
          for (final field in fields.cast<Map>())
            (field['iconEngine'] as String, field['text'] as String),
        ];
        final details = [
          for (final field in fields.cast<Map>()) field['detail'],
        ];
        final tips = [
          for (final field in fields.cast<Map>())
            [
              for (final segment in (field['segments'] as List).cast<Map>())
                if (segment['text'] != ' · ')
                  segment['tooltip'] ?? field['detail'],
            ],
        ];
        expect(said, [('claude', '73% · 9% · 20% · 55%'), ('codex', '12%')]);

        final flutter = await show();
        expect([for (final (id, _) in said) (id, flutter.figures(id))], said);
        expect([for (final (id, _) in said) tooltips(flutter, id)], tips);

        WorkspaceFooter? footer;
        await show(
          chrome: WorkspaceChrome(
            compactTabs: (_, _) => const SizedBox(),
            compactFooter: (_, given) {
              footer = given;
              return const SizedBox();
            },
            compactBelow: 100000,
          ),
        );
        final engines = {
          for (final engine in AccountEngine.values) engine.name: engine.label,
        };
        final items = [
          for (final item in footer!.items)
            if (engines.values.any((label) => item.title.startsWith('$label ')))
              item,
        ];
        expect(items.map((each) => each.title), [
          for (final (id, figures) in said) '${engines[id]} $figures',
        ]);
        expect(items.map((each) => each.detail), details);
      },
    );

    testWidgets(
      'the folder of the account in use here is gone: the other computer\'s account still follows it',
      (tester) async {
        final here = _Daemon(
          'studio',
          claude: [
            _account(
              'work',
              number: 1,
              name: 'Work',
              state: 'missing',
              inUse: true,
            ),
          ],
        );
        final there = _Daemon(
          'book',
          claude: [
            _account(
              'team',
              number: 2,
              name: 'Team',
              inUse: true,
              usage: [_read(55)],
            ),
          ],
        );
        final f = _Fixture(tester, [here, there]);
        await f.show();
        expect(f.figures('claude'), '— · 55%');
        expect(tooltips(f), [
          "Claude Code\nWork's folder is gone.",
          'System default · 55% used · resets in 3h 11m\nSystem default on book',
        ]);
      },
    );
  });
}
