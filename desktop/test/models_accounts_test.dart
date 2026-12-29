/// ⌘K ▸ Models and the pane's model chip, on the person's accounts (#5661): from a pane's chip its agent goes on with
/// another account of its computer; from anywhere else new agents on this computer start on one, and no pane changes.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/models/api_connections_controller.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/swarm_search.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/widgets/desktop_chrome.dart' show DesktopPill;
import 'package:harness/widgets/swarm_switcher.dart' show SwarmSearchResults;
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/real_fonts.dart';
import 'swarm_interactions_test.dart' show chord;

typedef _Json = Map<String, dynamic>;

/// The folder of [name]'s account; System default has none.
String _folder(String name) => '/made/up/$name';

/// Codex's own folder, which the row of every Codex agent names, also on System default.
const _codexHome = '/made/up/.codex';

String _id(String name, {String engine = 'claude'}) =>
    accountId(engine, name == 'default' ? name : _folder(name));

_Json _account(
  String folder, {
  String engine = 'claude',
  int? number,
  String? name,
  String state = 'in',
  double? used,
  Duration read = Duration.zero,
  bool limited = false,
  String? key,
}) {
  final now = DateTime.now();
  int at(Duration from) => now.add(from).millisecondsSinceEpoch;
  return {
    'id': _id(folder, engine: engine),
    'key': key ?? '$engine-$folder',
    'number': number,
    'name': name,
    'email': '$folder@example.invalid',
    'state': state,
    if (limited) 'limitedUntil': at(const Duration(hours: 2, seconds: 30)),
    'usage': [
      if (used != null)
        {
          'window': 'seven_day',
          'usedPercent': used,
          'resetsAt': at(const Duration(hours: 3, seconds: 30)),
          'at': at(-read),
        },
    ],
  };
}

class _Computer extends WsConn {
  _Computer(String id, this.claude, {this.codex = const [], this.owner})
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  List<_Json> claude, codex;

  /// Whose it is, when it is shared with the person.
  final String? owner;

  /// What it answers about its accounts in place of them.
  String? refuses;

  /// What it answers a switch, and holds it until then.
  _Json switched = const {'state': 'moving'};
  Completer<void>? thinking;

  /// Why it takes no pick.
  String? refusesUse;

  /// The account it says an agent runs on, by the agent, in place of the one it was opened on; one that isn't here has
  /// neither a home nor a conversation yet.
  Map<String, String?>? runsOn;
  final openedOn = <String, String?>{};

  /// Whether one on none of its accounts can be switched to one all the same (#6416). Null: a Harness too old to say.
  bool? leaves;

  /// Why it doesn't say it of one that isn't there.
  String notSaid = 'NOT_KNOWN_YET';

  /// Not for a Harness from before, which answers that with its list.
  bool says = true;

  /// Whether its list says its agents switch (#5982): a Harness from before Codex's switch, as 0.7.85, doesn't.
  bool switchesAgents = true;

  /// The agents it was asked that of.
  final located = <Object?>[];

  /// Holds its word on that, when set.
  Completer<void>? locating;

  late final inUse = {
    if (claude.isNotEmpty) 'claude': claude.first['id'],
    if (codex.isNotEmpty) 'codex': codex.first['id'],
  };

  /// The agents running on each of its Claude Code accounts, by the account's id (#5820). Null: a Harness too old to say.
  Map<String, List<String>>? running;

  /// What it was asked to change.
  final asked = <List<Object>>[];
  final refreshed = <String>[];

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  Never _refuse(String type, _Json answer) => throw WsRequestFailure(
    responseType: '${type}_result',
    code: '${answer['error']}',
    payload: answer,
  );

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agent_retarget') asked.add([type, payload]);
    if (type == 'grid_models_list') return _models;
    if (!type.startsWith('accounts_')) return const {};
    if (refuses case final error?) _refuse(type, {'error': error});
    switch (type) {
      case 'accounts_choices':
        return const {'choices': <Object?>[]};
      case 'accounts_switch':
        asked.add([type, payload]);
        await thinking?.future;
        if (switched['error'] != null) _refuse(type, switched);
        return switched;
      case 'accounts_update':
        asked.add([type, payload]);
        await thinking?.future;
        if (refusesUse case final error?) _refuse(type, {'error': error});
        if (payload['action'] == 'use') {
          inUse['${payload['engine']}'] = payload['id'];
        }
      case 'accounts_list' when payload.containsKey('agentId'):
        located.add(payload['agentId']);
        await locating?.future;
        if (says) {
          final runsOn = this.runsOn ?? openedOn;
          final agent = '${payload['agentId']}';
          if (!runsOn.containsKey(agent)) {
            _refuse(type, {'error': notSaid});
          }
          return {
            'agentId': agent,
            'account': runsOn[agent],
            if (runsOn[agent] == null) 'leaves': ?leaves,
          };
        }
      case 'accounts_list':
        if (payload['refresh'] case final String id) refreshed.add(id);
    }
    return {
      'engines': [
        for (final (engine, accounts) in [('claude', claude), ('codex', codex)])
          if (accounts.isNotEmpty)
            {
              'engine': engine,
              if (switchesAgents) 'switchesAgents': true,
              'newAgents': inUse[engine],
              'accounts': [
                for (final each in accounts)
                  {
                    ...each,
                    'inUse': each['id'] == inUse[engine],
                    if (running case final running? when engine == 'claude')
                      'agents': running[each['id']] ?? const <String>[],
                  },
              ],
            },
      ],
    };
  }
}

_Json _refused(String why, {int? commands}) => {
  'error': 'REFUSED',
  'why': why,
  'commands': ?commands,
};

/// A model that a computer of the person's serves, and one that is shared with them. Any agent can run on either.
const _models = {
  'reachable': true,
  'gridName': 'home',
  'grids': [
    {
      'name': 'home',
      'own': true,
      'models': [
        {'id': 'qwen-local', 'node': 'box.lan'},
      ],
    },
    {
      'name': 'Team',
      'own': false,
      'models': [
        {'id': 'gemma-team', 'node': 'team.lan'},
      ],
    },
  ],
};

/// What each computer's `usage_read` came to, as these rows were before accounts.
class _Readings extends ModelsMenuController {
  @override
  Future<void> refresh() async {}

  @override
  List<Map<String, Object?>> get rows => const [
    {
      'engine': 'claude',
      'title': 'Anthropic',
      'account': 'ada@example.invalid',
      'accountKey': 'ada',
      'status': '73% used',
      'local': true,
    },
    {
      'engine': 'codex',
      'title': 'OpenAI',
      'account': 'ada@example.invalid',
      'accountKey': 'ada',
      'status': '16% used',
      'local': true,
    },
  ];

  @override
  Map<String, Object?>? subscriptionFor(
    String engine, {
    required bool local,
    required String machineName,
  }) => rows.where((row) => row['engine'] == engine).firstOrNull;
}

class _Window {
  _Window(this.tester, this.computers) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) =>
          computers.firstWhere((each) => each.machineId == id),
    )..hasNavigationRail = false;
    addTearDown(app.dispose);
    addTearDown(readings.dispose);
    for (final computer in computers) {
      final machine = Machine(
        machineId: computer.machineId,
        name: {
          'studio': 'Mac Studio',
          'book': 'MacBook Pro',
        }[computer.machineId],
        authMode: MachineAuthMode.remote,
        status: 'online',
        ownerName: computer.owner,
        isShared: computer.owner != null,
      );
      app.machines.add(machine);
      app.machineStates[computer.machineId] = MachineState(machine)
        ..nodeOnline = true
        ..localEndpoint = computer == computers.first
            ? LocalCliEndpoint(
                computerId: computer.machineId,
                wsUri: Uri.parse('ws://fixture.invalid'),
                protocolVersion: 1,
                terminalProtocolVersion: 3,
              )
            : null
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..connectionStatus = ConnectionStatus.connected;
    }
  }

  final WidgetTester tester;
  final List<_Computer> computers;
  final readings = _Readings();
  late final AppNotifier app;

  Future<void> show() async {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1280, 900);
    addTearDown(tester.view.reset);
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(notifier: app, modelsMenu: readings),
      ),
    );
    // As the app reads them when a computer connects.
    unawaited(app.accounts.refreshAll());
    await settle();
  }

  Future<void> settle() async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> tap(Finder what) async {
    await tester.ensureVisible(what);
    await tester.pump();
    await tester.tap(what);
    await settle();
  }

  /// A pane with the agent [id] of [on] in it, signed in as [account].
  Future<TerminalPane> openAgent(
    _Computer on, {
    String id = 'a1',
    String engine = 'claude',
    String account = 'default',
    String? model,
  }) async {
    final pane = app.adoptSessionForTest(
      TerminalSession(
          machineId: on.machineId,
          agentId: id,
          agentName: 'Builder $id',
          engineId: engine,
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-$id',
    );
    await frame(on, id: id, engine: engine, account: account, model: model);
    return pane;
  }

  Future<void> frame(
    _Computer on, {
    String id = 'a1',
    String engine = 'claude',
    String account = 'default',
    String? model,
    String? session,
    _Json? says,
  }) async {
    final its = _id(account, engine: engine);
    on.openedOn[id] =
        [...on.claude, ...on.codex].any((each) => each['id'] == its)
        ? its
        : null;
    await app.handleEventForTest(on.machineId, {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': id,
          'name': 'Builder $id',
          'engine': engine,
          'terminal': {'available': true},
          if (account != 'default')
            '${engine}Home': _folder(account)
          else if (engine == 'codex')
            'codexHome': _codexHome,
          if (model != null)
            'grid': {'model': model, 'baseUrl': 'http://localhost:1/v1'},
          'sessionId': ?session,
          'accountState': ?says,
        },
      },
    });
    await settle();
  }

  Future<void> openChip({String on = 'studio', String agent = 'a1'}) =>
      tap(find.byKey(ValueKey(('pane-model', on, agent))));

  /// The picker, then Models in it.
  Future<void> openModels() async {
    await chord(tester, LogicalKeyboardKey.keyP);
    await settle();
    await tap(find.byKey(const ValueKey('search-category-Models')));
    expect(open, isTrue);
  }

  bool get open => find
      .byKey(const ValueKey('model-section:Subscriptions'))
      .evaluate()
      .isNotEmpty;

  String idOf(String account, {String engine = 'claude'}) =>
      'model:account:$engine:${_id(account, engine: engine)}';

  Finder row(String account, {String engine = 'claude'}) =>
      find.byKey(ValueKey(idOf(account, engine: engine)));

  /// The words of a row, from left to right.
  List<String> said(String account, {String engine = 'claude'}) =>
      words(row(account, engine: engine));

  List<String> words(Finder within) => [
    for (final text in tester.widgetList<RichText>(
      find.descendant(of: within, matching: find.byType(RichText)),
    ))
      text.text.toPlainText(),
  ];

  List<String> get heading =>
      words(find.byKey(const ValueKey('model-section:Subscriptions')));

  SwarmSearchController get search =>
      tester.widget<SwarmSearchResults>(find.byType(SwarmSearchResults)).search;

  /// Moves the selection to [account]'s row, as the arrow keys do.
  Future<void> select(String account, {String engine = 'claude'}) async {
    final id = idOf(account, engine: engine);
    await tester.tap(find.byKey(const ValueKey('swarm-search-input')));
    while (search.selected?.id != id) {
      final at = search.rows.indexWhere((row) => row.id == id);
      await tester.sendKeyEvent(
        at > search.cursor
            ? LogicalKeyboardKey.arrowDown
            : LogicalKeyboardKey.arrowUp,
      );
      await tester.pump();
    }
    await settle();
  }

  /// The rows of accounts that are listed.
  int get accountRows => tester
      .widgetList(
        find.byWidgetPredicate(
          (each) => '${each.key}'.contains("'model:account:"),
        ),
      )
      .length;

  /// The words on the buttons of the row that is selected.
  List<String> get buttons =>
      words(find.byKey(const ValueKey('swarm-search-resource-actions')));

  Finder button(String label) => find.descendant(
    of: find.byKey(const ValueKey('swarm-search-resource-actions')),
    matching: find.text(label),
  );

  Future<void> close() async {
    for (var i = 0; i < 2 && open; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await settle();
    }
    expect(open, isFalse);
  }
}

/// Personal at 73% and in use, Work at 4%, and a Codex account.
_Computer _studio() => _Computer(
  'studio',
  [
    _account('default', name: 'Personal', used: 73),
    _account('work', number: 1, name: 'Work', used: 4),
  ],
  codex: [_account('default', engine: 'codex', used: 16)],
);

void main() {
  // Widths are measured here.
  setUpAll(loadRealFonts);

  group('what is listed', () {
    testWidgets(
      'a pane\'s chip lists the accounts of its computer, and marks the pane\'s own',
      (tester) async {
        final studio = _studio();
        final window = _Window(tester, [studio]);
        await window.openAgent(studio, account: 'work');
        await window.show();
        await window.openChip();

        expect(window.heading, [
          'Subscriptions',
          'pane: Builder a1 · Claude Code',
        ]);
        expect(window.said('default'), [
          'System default',
          'Anthropic',
          '73% used · resets in 3h 0m',
        ]);
        expect(window.said('work'), [
          '●',
          'Work',
          'Anthropic',
          '4% used · resets in 3h 0m',
        ]);
        // The other engine's are of no use to this pane.
        expect(window.row('default', engine: 'codex'), findsNothing);
        expect(window.accountRows, 2);
        // Nobody reads two figures for one account.
        expect(find.textContaining('remaining'), findsNothing);
        expect(find.textContaining('@example.invalid'), findsNothing);
      },
    );

    testWidgets(
      'Models alone lists this computer\'s, and marks the ones new agents start on',
      (tester) async {
        final studio = _studio();
        final book = _Computer('book', [_account('default', used: 40)]);
        final window = _Window(tester, [studio, book]);
        await window.openAgent(book, account: 'work');
        await window.show();
        await window.openModels();

        expect(window.heading, ['New agents · Mac Studio']);
        expect(window.said('default').first, '●');
        expect(window.said('work').first, 'Work');
        expect(window.said('default', engine: 'codex').first, '●');
        expect(window.accountRows, 3);
      },
    );

    for (final textScale in [1.0, 2.0]) {
      testWidgets(
        'a long name is cut before its lab and figures are (×$textScale)',
        (tester) async {
          final studio = _Computer('studio', [
            _account('default', name: 'Personal', used: 73),
            _account(
              'long',
              number: 1,
              name: 'The account of the lab on the third floor, next to the stairs',
              state: 'unknown',
            ),
          ]);
          final window = _Window(tester, [studio]);
          await window.openAgent(studio);
          tester.platformDispatcher.textScaleFactorTestValue = textScale;
          addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
          await window.show();
          await window.openChip();
          final row = window.row('long');
          bool cut(Finder text) => tester
              .renderObject<RenderParagraph>(
                find.descendant(of: text, matching: find.byType(RichText)),
              )
              .didExceedMaxLines;
          Finder says(String words) =>
              find.descendant(of: row, matching: find.text(words));
          // The figures end where every model's do.
          double end(Finder text) => tester.getTopRight(text).dx;
          expect(
            end(says("Couldn't check the sign-in")),
            end(find.text('73% used · resets in 3h 0m').first),
          );
          // An everyday name is whole.
          if (textScale == 1) {
            expect(
              cut(
                find.descendant(
                  of: window.row('default'),
                  matching: find.text('System default'),
                ),
              ),
              isFalse,
            );
          }
          // Twice as large, there is no room for all of it: nothing overflows.
          expect(cut(says("Couldn't check the sign-in")), textScale > 1);
          expect(
            cut(
              find.descendant(
                of: row,
                matching: find.byKey(
                  ValueKey('model-row-account:${window.idOf('long')}'),
                ),
              ),
            ),
            isFalse,
          );
        },
      );
    }

    testWidgets(
      'a row is read with its lab, its figures and whether it is in use',
      (tester) async {
        final semantics = tester.ensureSemantics();
        final studio = _studio();
        final window = _Window(tester, [studio]);
        await window.openAgent(studio, account: 'work');
        await window.show();
        await window.openChip();
        expect(
          find.bySemanticsLabel(
            'Work\nAnthropic · Mac Studio · 4% used · resets in 3h 0m, In use',
          ),
          findsOneWidget,
        );
        final other = find.bySemanticsLabel(
          'System default\n'
          'Anthropic · Mac Studio · 73% used · resets in 3h 0m',
        );
        expect(other, findsOneWidget);
        await window.tap(other);
        expect(
          tester.getSemantics(window.button('Switch this pane')),
          isSemantics(
            label: 'Switch this pane',
            isButton: true,
            isFocused: true,
          ),
        );
        semantics.dispose();
      },
    );

    testWidgets('System default is found by the person\'s name for it', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openChip();
      window.search.setQuery(':Personal');
      await window.settle();
      expect(window.accountRows, 1);
      expect(window.said('default'), contains('System default'));
      // Which one that is, the preview says once.
      expect(
        find.textContaining('Personal', findRichText: false),
        findsNWidgets(2),
      );
      expect(find.text('System default · Personal'), findsOneWidget);
    });

    testWidgets('it opens on the pane\'s own, or on the one in use', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'work');
      await window.show();
      await window.openChip();
      expect(window.search.selected?.title, 'Work');
      await window.close();
      await chord(tester, LogicalKeyboardKey.keyI);
      await window.settle();
      expect(window.search.selected?.title, 'System default');
    });

    testWidgets('each row says what its account has used, as its page does', (
      tester,
    ) async {
      final studio = _Computer('studio', [
        _account('default', used: 73, read: const Duration(hours: 2)),
        _account('full', number: 1, name: 'Full', used: 100, limited: true),
        _account('out', number: 2, name: 'Lab', state: 'out'),
        _account('gone', number: 3, name: 'Old', state: 'missing'),
        _account('unsure', number: 4, name: 'Far', state: 'unknown'),
        _account('unread', number: 5),
      ]);
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      for (final opens in [window.openChip, window.openModels]) {
        await opens();
        expect(window.said('default').last, '73% used · resets in 3h 0m');
        // Its week is spent too: until the later reset (#6267).
        expect(window.said('full').last, 'Limited · resets in 3h 0m');
        expect(window.said('out').last, 'Sign in to see usage');
        expect(window.said('gone').last, 'Folder not found');
        expect(window.said('unsure').last, "Couldn't check the sign-in");
        expect(window.said('unread'), ['Account 5', 'Anthropic']);
        await window.close();
      }
    });

    testWidgets(
      'a Codex account its computer couldn\'t check says why, as its computer does',
      (tester) async {
        const why =
            "Codex may be waiting for keychain access. Allow it, then refresh.";
        final studio = _studio()
          ..codex.addAll([
            {
              ..._account(
                'stuck',
                engine: 'codex',
                number: 5,
                state: 'unknown',
              ),
              'unknownLine': why,
            },
            _account('plain', engine: 'codex', number: 6, state: 'unknown'),
          ]);
        final window = _Window(tester, [studio]);
        await window.show();
        await window.openModels();
        expect(window.said('stuck', engine: 'codex').last, why);
        expect(
          window.said('plain', engine: 'codex').last,
          "Couldn't check the sign-in",
        );
      },
    );

    testWidgets(
      'an account\'s newest reading counts, whichever computer took it',
      (tester) async {
        final studio = _Computer('studio', [
          _account('default', used: 20, read: const Duration(hours: 1)),
        ]);
        final book = _Computer('book', [_account('default', used: 61)]);
        final window = _Window(tester, [studio, book]);
        await window.openAgent(studio);
        await window.show();
        await window.openChip();
        expect(window.said('default').last, '61% used · resets in 3h 0m');
      },
    );

    testWidgets('the chip of a pane on another computer lists that one\'s', (
      tester,
    ) async {
      final studio = _studio();
      final book = _Computer('book', [
        _account('default', used: 40, key: 'another'),
        _account('lab', number: 2, name: 'Lab', used: 12),
      ]);
      final window = _Window(tester, [studio, book]);
      await window.openAgent(book, account: 'lab');
      await window.show();
      await window.openChip(on: 'book');
      expect(window.said('default').last, '40% used · resets in 3h 0m');
      expect(window.said('lab').first, '●');
      expect(window.accountRows, 2);
    });

    testWidgets('someone else\'s pane lists no accounts', (tester) async {
      final studio = _studio();
      final grace = _Computer('book', [
        _account('default', used: 40),
      ], owner: 'Grace');
      final window = _Window(tester, [studio, grace]);
      await window.openAgent(grace);
      await window.show();
      await window.openChip(on: 'book');
      expect(find.byKey(const ValueKey('model-section:APIs')), findsOneWidget);
      expect(window.accountRows, 0);
      expect(find.text('Subscriptions'), findsNothing);
      expect(find.textContaining('remaining'), findsNothing);
      expect(find.textContaining('used'), findsNothing);
    });

    testWidgets('a computer without accounts keeps the rows it had', (
      tester,
    ) async {
      final studio = _studio()..refuses = 'UNSUPPORTED';
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      for (final opens in [window.openChip, window.openModels]) {
        await opens();
        expect(window.heading, ['Subscriptions']);
        expect(window.accountRows, 0);
        expect(find.text('73% used'), findsWidgets);
        expect(find.text('16% used'), findsWidgets);
        await window.close();
      }
    });

    testWidgets('accounts that can\'t be read are not gone, nor signed out', (
      tester,
    ) async {
      final studio = _studio()..refuses = 'TIMEOUT';
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openModels();
      expect(find.text('73% used'), findsWidgets);
      expect(find.textContaining('not found'), findsNothing);
      expect(find.textContaining('Not signed in'), findsNothing);

      // They come while the list is open.
      studio.refuses = null;
      await window.app.accounts.refresh('studio');
      await window.settle();
      expect(window.heading, ['New agents · Mac Studio']);
      expect(window.accountRows, 3);
      // The subscriptions' figures are gone, its accounts' lines in their place.
      expect(find.text('73% used'), findsNothing);
      expect(find.text('16% used'), findsNothing);
    });
  });

  group('from a pane\'s chip', () {
    /// This computer with [window] on it, and a pane on System default whose chip was clicked.
    Future<(_Computer, _Window)> opened(
      WidgetTester tester, {
      _Computer? computer,
      String engine = 'claude',
      String? model,
    }) async {
      final studio = computer ?? _studio();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, engine: engine, model: model);
      await window.show();
      await window.openChip();
      return (studio, window);
    }

    testWidgets('another account of its engine switches the pane, asked once', (
      tester,
    ) async {
      final (studio, window) = await opened(tester);
      // A click on the row says what its button would do, and does nothing yet.
      await window.tap(window.row('work'));
      expect(studio.asked, isEmpty);
      expect(window.buttons, ['Switch this pane', 'Refresh']);

      studio.thinking = Completer();
      await tester.tap(window.button('Switch this pane'));
      await tester.tap(window.button('Switch this pane'));
      await window.settle();
      expect(window.open, isTrue);
      studio.thinking!.complete();
      await window.settle();
      expect(studio.asked, [
        [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('work')},
        ],
      ]);
      // The pane's line tells the rest.
      expect(window.open, isFalse);
    });

    for (final closes in [true, false]) {
      testWidgets(
        'another one picked while the first has no answer is asked for too, ${closes ? 'with the list opened again' : 'in the same list'}',
        (tester) async {
          final (studio, window) = await opened(
            tester,
            computer: _Computer('studio', [
              _account('default', used: 73),
              _account('work', number: 1, name: 'Work', used: 4),
              _account('third', number: 2, name: 'Third', used: 5),
            ]),
          );
          final first = studio.thinking = Completer();
          await window.tap(window.row('work'));
          await window.tap(window.button('Switch this pane'));
          if (closes) {
            await window.close();
            await window.openChip();
          }
          studio
            ..thinking = Completer()
            ..switched = _refused('draft');
          await window.tap(window.row('third'));
          await window.tap(window.button('Switch this pane'));
          expect(studio.asked, [
            for (final to in ['work', 'third'])
              [
                'accounts_switch',
                {'agentId': 'a1', 'to': _id(to)},
              ],
          ]);
          // What comes of the first is no more said, nor does it close the list.
          first.complete();
          await window.settle();
          expect(window.open, isTrue);
          expect(find.text('Send or clear your text first'), findsNothing);
          studio.thinking!.complete();
          await window.settle();
          expect(window.open, isTrue);
          expect(find.text('Send or clear your text first'), findsOneWidget);
          expect(window.search.selected?.title, 'Third');
        },
      );
    }

    testWidgets('Return on the row does what its button says', (tester) async {
      final (studio, window) = await opened(tester);
      await window.select('work');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await window.settle();
      expect(studio.asked, [
        [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('work')},
        ],
      ]);
      expect(window.open, isFalse);
    });

    testWidgets('the pane\'s own account has no button', (tester) async {
      final (studio, window) = await opened(tester);
      await window.tap(window.row('default'));
      expect(window.buttons, ['Refresh']);
      await window.select('default');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await window.settle();
      expect(studio.asked, isEmpty);
      expect(find.text('Unavailable'), findsNothing);
    });

    testWidgets('an account it can\'t go on with says why', (tester) async {
      final (studio, window) = await opened(
        tester,
        computer: _Computer('studio', [
          _account('default', used: 20),
          _account('full', number: 1, name: 'Full', used: 100, limited: true),
          _account('out', number: 2, name: 'Lab', state: 'out'),
          // Its week spent, before any agent stopped at it (#6267).
          _account('spent', number: 3, name: 'Spent', used: 100),
        ]),
      );
      for (final (row, why) in [
        // Its week is spent too: until the later reset.
        (window.row('full'), 'Limited · resets in 3h 0m'),
        (window.row('out'), 'Not signed in'),
      ]) {
        await window.tap(row);
        expect(window.buttons, ['Refresh'], reason: why);
        expect(find.text(why), findsWidgets);
      }
      expect(studio.asked, isEmpty);
      // A spent reading says Limited, but is no refusal: one who pays for more goes on past it, so the pane switches
      // there, and its computer answers. Only an agent stopped there takes the button away, as 'Full' (#6267).
      await window.tap(window.row('spent'));
      expect(find.text('Limited · resets in 3h 0m'), findsWidgets);
      expect(window.buttons, ['Switch this pane', 'Refresh']);
      await tester.tap(window.button('Switch this pane'));
      await window.settle();
      expect(studio.asked, [
        [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('spent')},
        ],
      ]);
    });

    for (final (what, own, offers) in [
      ('is an API key', {'state': 'apiKey'}, false),
      (
        'is signed out and nobody knows whose it was',
        {'state': 'out', 'key': null},
        false,
      ),
      ('is signed out since', {'state': 'out'}, true),
      ('could not be read yet', {'state': 'unknown', 'key': null}, true),
    ]) {
      testWidgets(
        'a pane whose account $what is ${offers ? '' : 'not '}switched',
        (tester) async {
          final (_, window) = await opened(
            tester,
            computer: _Computer('studio', [
              {..._account('default'), ...own},
              _account('work', number: 1, name: 'Work', used: 4),
            ]),
          );
          await window.tap(window.row('work'));
          expect(window.buttons, [if (offers) 'Switch this pane', 'Refresh']);
          await window.close();

          // Back on its own it isn't switched either.
          await window.frame(window.computers.single, model: 'qwen-local');
          await window.openChip();
          await window.tap(window.row('work'));
          expect(window.buttons, ['Refresh']);
          expect(
            find.text('Back to System default first'),
            offers ? findsOneWidget : findsNothing,
          );
        },
      );
    }

    testWidgets('a pane is offered only the accounts it can go on with', (
      tester,
    ) async {
      final (_, window) = await opened(
        tester,
        computer: _Computer('studio', [
          _account('default', used: 20, key: 'ada'),
          _account('api', number: 1, name: 'Key', state: 'apiKey'),
          _account('same', number: 2, name: 'Same', key: 'ada'),
          _account('gone', number: 3, name: 'Old', state: 'missing'),
          _account('unsure', number: 4, name: 'Far', state: 'unknown'),
        ]),
      );
      // The same sign-in in another folder is another account, which the pane can go to (#5893).
      for (final account in ['api', 'same', 'gone', 'unsure']) {
        await window.tap(window.row(account));
        expect(window.buttons, [
          if (account == 'same' || account == 'unsure') 'Switch this pane',
          'Refresh',
        ], reason: account);
      }
    });

    // An added account with System default's sign-in: its pane leaves it, so the account can be removed (#5893).
    testWidgets(
      'a pane on an added account goes to System default of the same sign-in',
      (tester) async {
        final studio = _Computer('studio', [
          _account('default', used: 20, key: 'ada'),
          _account('work', number: 1, name: 'Work', used: 20, key: 'ada'),
        ]);
        final window = _Window(tester, [studio]);
        await window.openAgent(studio, account: 'work');
        await window.show();
        await window.openChip();
        await window.tap(window.row('default'));
        expect(window.buttons, ['Switch this pane', 'Refresh']);
        await window.tap(window.button('Switch this pane'));
        expect(studio.asked, [
          [
            'accounts_switch',
            {'agentId': 'a1', 'to': _id('default')},
          ],
        ]);
      },
    );

    testWidgets('a pane on another computer is switched there', (tester) async {
      final studio = _studio();
      final book = _Computer('book', [
        _account('default', used: 40),
        _account('lab', number: 2, name: 'Lab', used: 12),
      ]);
      final window = _Window(tester, [studio, book]);
      await window.openAgent(book);
      await window.show();
      await window.openChip(on: 'book');
      await window.tap(window.row('lab'));
      await window.tap(window.button('Switch this pane'));
      expect(studio.asked, isEmpty);
      expect(book.asked, [
        [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('lab')},
        ],
      ]);
    });

    // Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at and no way
    // back (#5982).
    testWidgets(
      'a Codex pane on a Harness that doesn\'t say it switches lists its accounts and offers no switch',
      (tester) async {
        final studio =
            _Computer(
                'studio',
                [_account('default', used: 20)],
                codex: [
                  _account('default', engine: 'codex', used: 16),
                  _account(
                    'work',
                    engine: 'codex',
                    number: 1,
                    name: 'Work',
                    used: 4,
                  ),
                ],
              )
              ..runsOn = {'a1': _id('default', engine: 'codex')}
              ..switchesAgents = false;
        final (_, window) = await opened(
          tester,
          computer: studio,
          engine: 'codex',
        );
        expect(window.accountRows, 2);
        await window.tap(window.row('work', engine: 'codex'));
        expect(window.buttons, ['Refresh']);
        expect(studio.asked, isEmpty);
      },
    );

    testWidgets('a Codex pane switches to another of its accounts too', (
      tester,
    ) async {
      final studio = _Computer(
        'studio',
        [_account('default', used: 20)],
        codex: [
          _account('default', engine: 'codex', used: 16),
          _account('work', engine: 'codex', number: 1, name: 'Work', used: 4),
        ],
      )..runsOn = {'a1': _id('default', engine: 'codex')};
      final (_, window) = await opened(
        tester,
        computer: studio,
        engine: 'codex',
      );
      expect(window.accountRows, 2);
      expect(window.said('default', engine: 'codex').first, '●');
      expect(
        window.said('work', engine: 'codex').last,
        '4% used · resets in 3h 0m',
      );
      await window.tap(window.row('work', engine: 'codex'));
      expect(studio.asked, isEmpty);
      expect(window.buttons, ['Switch this pane', 'Refresh']);
      await window.tap(window.button('Switch this pane'));
      expect(studio.asked, [
        [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('work', engine: 'codex')},
        ],
      ]);
      expect(window.open, isFalse);
    });

    for (final (answer, line) in [
      (_refused('draft'), 'Send or clear your text first'),
      (
        _refused('other_copy'),
        'Work already has another copy of this conversation',
      ),
      (
        _refused('two_panes'),
        'This conversation is open somewhere else. Close it first.',
      ),
      (_refused('signed_out'), 'Sign in to Work on Mac Studio'),
      (_refused('busy'), "The agent is still working. Try when it's done."),
      (_refused('disk'), 'Not enough disk space to switch'),
      (
        _refused('lab_refused'),
        "Claude Code can't continue this conversation on Work",
      ),
      (_refused('went_back'), 'Work did not start. Still on System default.'),
      (_refused('no_room'), 'Work hit its limit · Still on System default'),
      (const {'error': 'UNSUPPORTED'}, 'Update Harness on Mac Studio.'),
      (
        const {'error': 'SERVICE_UNAVAILABLE'},
        "Couldn't switch the account. Try again.",
      ),
    ]) {
      testWidgets('it stays open and says: $line', (tester) async {
        final (studio, window) = await opened(tester);
        studio.switched = answer;
        await window.tap(window.row('work'));
        await window.tap(window.button('Switch this pane'));
        expect(window.open, isTrue);
        expect(find.text(line), findsOneWidget);
        // It can be tried again, and the line is of this row alone.
        expect(window.buttons, ['Switch this pane', 'Refresh']);
        await window.tap(window.row('default'));
        expect(find.text(line), findsNothing);

        studio.switched = const {'state': 'waiting'};
        await window.tap(window.row('work'));
        await window.tap(window.button('Switch this pane'));
        expect(studio.asked, [
          for (var i = 0; i < 2; i++)
            [
              'accounts_switch',
              {'agentId': 'a1', 'to': _id('work')},
            ],
        ]);
        expect(window.open, isFalse);
      });
    }

    testWidgets('background commands end only on a second, separate press', (
      tester,
    ) async {
      final (studio, window) = await opened(tester);
      studio.switched = _refused('commands', commands: 2);
      await window.tap(window.row('work'));
      // A double click, the second after the button has its other words.
      await tester.tap(window.button('Switch this pane'));
      await tester.pump(const Duration(milliseconds: 100));
      await tester.tap(window.button('Switch anyway'));
      await window.settle();
      expect(studio.asked, hasLength(1));
      expect(window.open, isTrue);
      expect(find.text('2 background commands will stop'), findsOneWidget);
      expect(window.buttons, ['Switch anyway', 'Refresh']);

      // Another row's button doesn't say it.
      await window.tap(window.row('default'));
      await window.tap(window.row('work'));
      studio.switched = const {'state': 'moving'};
      await window.tap(window.button('Switch anyway'));
      expect(studio.asked.last, [
        'accounts_switch',
        {'agentId': 'a1', 'to': _id('work'), 'mayEnd': 2},
      ]);
      expect(studio.asked, hasLength(2));
      expect(window.open, isFalse);
    });

    for (final (what, after, says, sent) in [
      (
        // As another model's Use does when it begins.
        'none once the line that says how many is gone',
        (_Window window) async => window.search
          ..modelUseErrorId = null
          ..modelUseError = null,
        'Switch this pane',
        <String, dynamic>{},
      ),
      (
        'as many as the line says, however long ago it came',
        (_Window window) => window.tester.pump(const Duration(minutes: 1)),
        'Switch anyway',
        {'mayEnd': 2},
      ),
    ]) {
      testWidgets('of background commands a press ends $what', (tester) async {
        final (studio, window) = await opened(tester);
        studio.switched = _refused('commands', commands: 2);
        await window.tap(window.row('work'));
        await window.tap(window.button('Switch this pane'));
        await after(window);
        await window.tap(window.row('default'));
        await window.tap(window.row('work'));
        // More run by now: it is asked again, with the new count.
        studio.switched = _refused('commands', commands: 5);
        await window.tap(window.button(says));
        expect(studio.asked.last, [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('work'), ...sent},
        ]);
        expect(studio.asked, hasLength(2));
        expect(find.text('5 background commands will stop'), findsOneWidget);
        expect(window.buttons, ['Switch anyway', 'Refresh']);
        await tester.pump(const Duration(seconds: 1));
        studio.switched = const {'state': 'moving'};
        await window.tap(window.button('Switch anyway'));
        expect(studio.asked.last, [
          'accounts_switch',
          {'agentId': 'a1', 'to': _id('work'), 'mayEnd': 5},
        ]);
      });
    }

    testWidgets('a refusal is read out, also with the details hidden', (
      tester,
    ) async {
      final (studio, window) = await opened(tester);
      studio.switched = _refused('draft');
      await window.select('work');
      window.search.togglePreview();
      await window.settle();
      expect(window.search.hasPreview, isFalse);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await window.settle();
      final said = find.text('Send or clear your text first');
      expect(said, findsOneWidget);
      expect(tester.getSemantics(said).flagsCollection.isLiveRegion, isTrue);
    });

    testWidgets('a refusal after the picker closed is said all the same', (
      tester,
    ) async {
      final (studio, window) = await opened(tester);
      studio
        ..thinking = Completer()
        ..switched = _refused('draft');
      await window.tap(window.row('work'));
      await window.tap(window.button('Switch this pane'));
      await window.close();
      studio.thinking!.complete();
      await window.settle();
      expect(find.text('Send or clear your text first'), findsOneWidget);
      expect(window.open, isFalse);
    });

    for (final engine in ['claude', 'codex']) {
      testWidgets('on another model, a $engine pane goes back to its own', (
        tester,
      ) async {
        final (studio, window) = await opened(
          tester,
          computer: _Computer(
            'studio',
            [
              _account('default', name: 'Personal', used: 73),
              _account('work', number: 1, name: 'Work', used: 4),
            ],
            codex: [
              _account('default', engine: 'codex', used: 16),
              _account('work', engine: 'codex', number: 1, name: 'Work'),
            ],
          )..runsOn = {'a1': _id('default', engine: engine)},
          engine: engine,
          model: 'qwen-local',
        );
        // It is on neither now.
        expect(
          window.said('default', engine: engine).first,
          startsWith('System default'),
        );
        await window.tap(window.row('work', engine: engine));
        expect(window.buttons, ['Refresh']);
        expect(find.text('Back to System default first'), findsOneWidget);
        await window.tap(window.row('default', engine: engine));
        expect(window.buttons, ['Use', 'Refresh']);
        await window.tap(window.button('Use'));
        expect(studio.asked, [
          [
            'agent_retarget',
            {'agentId': 'a1', 'clearGrid': true},
          ],
        ]);
        expect(window.open, isFalse);
      });
    }

    testWidgets('a folder that is a link is the account it leads to', (
      tester,
    ) async {
      final studio = _studio()..runsOn = {'a1': _id('work')};
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'link');
      await window.show();
      await window.openChip();
      expect(window.said('work').first, '●');
      await window.tap(window.row('work'));
      expect(window.buttons, ['Refresh']);
      await window.tap(window.row('default'));
      expect(window.buttons, ['Switch this pane', 'Refresh']);
      await window.close();

      await window.frame(studio, account: 'link', model: 'qwen-local');
      await window.openChip();
      expect(window.accountRows, 2);
      await window.tap(window.row('default'));
      expect(find.text('Back to Work first'), findsOneWidget);
      await window.tap(window.row('work'));
      await window.tap(window.button('Use'));
      expect(studio.asked, [
        [
          'agent_retarget',
          {'agentId': 'a1', 'clearGrid': true},
        ],
      ]);
    });

    testWidgets('a Codex pane\'s own folder is System default\'s', (
      tester,
    ) async {
      final studio = _studio()
        ..runsOn = {'a1': _id('default', engine: 'codex')};
      final (_, window) = await opened(
        tester,
        computer: studio,
        engine: 'codex',
        model: 'qwen-local',
      );
      expect(window.accountRows, 1);
      await window.tap(window.row('default', engine: 'codex'));
      expect(window.buttons, ['Use', 'Refresh']);
      await window.close();

      await window.frame(studio, engine: 'codex');
      await window.openChip();
      expect(window.said('default', engine: 'codex').first, '●');
    });

    for (final (said, byFolder) in [('it is on none', false), (null, true)]) {
      testWidgets(
        'a pane in the folder of an account, where its computer says ${said ?? 'nothing'}',
        (tester) async {
          final studio = _studio()
            ..says = said != null
            ..runsOn = {'a1': null};
          final window = _Window(tester, [studio]);
          await window.openAgent(studio, account: 'work');
          await window.show();
          await window.openChip();
          expect(find.text('●'), byFolder ? findsOneWidget : findsNothing);
          await window.close();
          await window.frame(studio, account: 'work', model: 'qwen-local');
          await window.openChip();
          expect(window.accountRows, byFolder ? 2 : 3);
          await window.close();

          // With no folder on its row either, it is not taken for System default's.
          await window.frame(studio);
          await window.openChip();
          expect(find.text('●'), findsNothing);
        },
      );
    }

    for (final account in ['default', 'work']) {
      testWidgets(
        'a new agent is on no account until its conversation tells which: $account',
        (tester) async {
          final studio = _studio()..runsOn = {};
          final (_, window) = await opened(tester, computer: studio);
          expect(find.text('●'), findsNothing);
          await window.frame(studio);
          // The footer asks, then the picker as it opens: what wasn't said isn't kept.
          expect(studio.located, ['a1', 'a1']);

          studio.runsOn = {'a1': _id(account)};
          for (var i = 0; i < 2; i++) {
            await window.frame(studio, session: 'conversation-1');
          }
          expect(studio.located, ['a1', 'a1', 'a1']);
          expect(window.said(account).first, '●');
          expect(find.text('●'), findsOneWidget);
          expect(window.search.selected?.id, window.idOf(account));
          expect(studio.asked, isEmpty);
        },
      );
    }

    for (final state in [
      'not answered yet',
      'NOT_KNOWN_YET',
      'NOT_ANSWERING',
      'on none',
    ]) {
      for (final chosen in [false, true]) {
        testWidgets(
          'no switch is offered while the pane\'s own account isn\'t known ($state), ${chosen ? 'nor taken as it is, of the row chosen' : 'and then its own is selected'}',
          (tester) async {
            final studio = _studio()
              ..notSaid = state
              ..runsOn = {if (state == 'on none') 'a1': null};
            if (state == 'not answered yet') studio.locating = Completer();
            final (_, window) = await opened(tester, computer: studio);
            Future<void> offersNone() async {
              expect(window.buttons, ['Refresh']);
              expect(find.text('Switch this pane'), findsNothing);
              expect(find.text('Unavailable'), findsNothing);
              await tester.sendKeyEvent(LogicalKeyboardKey.enter);
              await window.settle();
              expect(studio.asked, isEmpty);
              expect(window.open, isTrue);
            }

            expect(window.search.selected?.title, 'System default');
            await offersNone();
            if (chosen) {
              await tester.tap(window.row('work'));
              await tester.pump(const Duration(milliseconds: 100));
              await tester.tap(window.row('work'));
              await window.settle();
              await offersNone();
            }

            // Of the two, the one that isn't selected.
            final (own, other) = chosen
                ? ('default', 'work')
                : ('work', 'default');
            studio.runsOn = {'a1': _id(own)};
            if (state != 'not answered yet') {
              studio.locating = Completer();
              await window.frame(studio, session: 'conversation-1');
              await offersNone();
            }
            studio.locating!.complete();
            await tester.pump(const Duration(milliseconds: 50));
            await tester.sendKeyEvent(LogicalKeyboardKey.enter);
            await window.settle();
            expect(studio.asked, isEmpty);
            expect(window.said(own).first, '●');
            expect(
              window.search.selected?.id,
              window.idOf(chosen ? other : own),
            );

            await window.tap(window.row(other));
            expect(window.buttons, ['Switch this pane', 'Refresh']);
            await window.tap(window.button('Switch this pane'));
            expect(studio.asked, [
              [
                'accounts_switch',
                {'agentId': 'a1', 'to': _id(other)},
              ],
            ]);
          },
        );
      }
    }

    // Its folder was System default as Harness started, and is no account since (#6416).
    group('of an agent whose folder is no account now', () {
      const unknown = "Can't tell which account this agent is on.";

      for (final engine in ['claude', 'codex']) {
        testWidgets(
          'one that can leave it ($engine) is switched to any account, also to System default, and is as any other then',
          (tester) async {
            final accounts = [
              _account('default', engine: engine, used: 20),
              _account('work', engine: engine, number: 1, name: 'Work'),
              _account(
                'out',
                engine: engine,
                number: 2,
                name: 'Lab',
                state: 'out',
              ),
              _account(
                'full',
                engine: engine,
                number: 3,
                name: 'Full',
                used: 100,
                limited: true,
              ),
            ];
            final studio =
                _Computer(
                    'studio',
                    engine == 'claude' ? accounts : const [],
                    codex: engine == 'codex' ? accounts : const [],
                  )
                  ..runsOn = {'a1': null}
                  ..leaves = true;
            // Its row names no folder, before the switch nor after it: only its computer's answer changes.
            final (_, window) = await opened(
              tester,
              computer: studio,
              engine: engine,
            );
            expect(find.text('●'), findsNothing);
            for (final (account, offered) in [
              ('work', true),
              ('out', false),
              ('full', false),
              ('default', true),
            ]) {
              await window.tap(window.row(account, engine: engine));
              expect(window.buttons, [
                if (offered) 'Switch this pane',
                'Refresh',
              ], reason: account);
              expect(find.text(unknown), findsNothing);
            }

            studio.switched = _refused('commands', commands: 2);
            await window.tap(window.button('Switch this pane'));
            expect(
              find.text('2 background commands will stop'),
              findsOneWidget,
            );
            await tester.pump(const Duration(seconds: 1));
            studio.switched = const {'state': 'moving'};
            await window.tap(window.button('Switch anyway'));
            final to = _id('default', engine: engine);
            expect(studio.asked, [
              [
                'accounts_switch',
                {'agentId': 'a1', 'to': to},
              ],
              [
                'accounts_switch',
                {'agentId': 'a1', 'to': to, 'mayEnd': 2},
              ],
            ]);
            expect(window.open, isFalse);

            studio.runsOn = {'a1': to};
            await window.openChip();
            expect(window.said('default', engine: engine).first, '●');
            await window.tap(window.row('default', engine: engine));
            expect(window.buttons, ['Refresh']);
            await window.tap(window.row('work', engine: engine));
            expect(window.buttons, ['Switch this pane', 'Refresh']);
          },
        );
      }

      testWidgets('a press as the buttons come was for what was there before', (
        tester,
      ) async {
        final studio = _studio()
          ..runsOn = {'a1': null}
          ..leaves = true
          ..locating = Completer();
        final (_, window) = await opened(tester, computer: studio);
        expect(window.buttons, ['Refresh']);
        studio.locating!.complete();
        await tester.pump(const Duration(milliseconds: 50));
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await window.settle();
        expect(studio.asked, isEmpty);
        expect(window.buttons, ['Switch this pane', 'Refresh']);
      });

      for (final (what, leaves) in [
        ('one that can\'t leave it', false),
        ('one of an older Harness, which can\'t say,', null),
      ]) {
        testWidgets('$what has no button, and says why', (tester) async {
          final studio = _studio()..leaves = leaves;
          final window = _Window(tester, [studio]);
          await window.openAgent(studio, account: 'old');
          await window.show();
          await window.openChip();
          for (final account in ['default', 'work']) {
            await window.tap(window.row(account));
            expect(window.buttons, ['Refresh']);
            expect(find.text(unknown), findsOneWidget);
          }
          await window.select('work');
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await window.settle();
          expect(studio.asked, isEmpty);
          await window.close();

          // On another model it goes back to its own first, as before.
          await window.frame(studio, account: 'old', model: 'qwen-local');
          await window.openChip();
          await window.tap(window.row('work'));
          expect(find.text(unknown), findsNothing);
          expect(find.text('Back to its own account first'), findsOneWidget);
        });
      }

      testWidgets(
        'once it is on an account, that is asked again as the picker opens',
        (tester) async {
          final studio = _studio()..runsOn = {'a1': null};
          final (_, window) = await opened(tester, computer: studio);
          expect(find.text(unknown), findsOneWidget);
          await window.close();
          studio.runsOn = {'a1': _id('default')};
          await window.openChip();
          expect(find.text(unknown), findsNothing);
          expect(window.said('default').first, '●');
        },
      );

      testWidgets('nothing is said where Codex agents don\'t switch', (
        tester,
      ) async {
        final studio = _studio()
          ..switchesAgents = false
          ..runsOn = {'a1': null};
        final (_, window) = await opened(
          tester,
          computer: studio,
          engine: 'codex',
        );
        await window.tap(window.row('default', engine: 'codex'));
        expect(window.buttons, ['Refresh']);
        expect(find.text(unknown), findsNothing);
      });

      for (final said in ['not answered yet', 'NOT_ANSWERING']) {
        testWidgets('nothing is claimed while it isn\'t known ($said)', (
          tester,
        ) async {
          final studio = _studio()
            ..notSaid = said
            ..runsOn = {};
          if (said == 'not answered yet') studio.locating = Completer();
          final (_, window) = await opened(tester, computer: studio);
          await window.tap(window.row('work'));
          expect(window.buttons, ['Refresh']);
          expect(find.text(unknown), findsNothing);
          studio.locating?.complete();
          await window.settle();
        });
      }
    });

    testWidgets('its computer is asked whose the pane is once a home', (
      tester,
    ) async {
      final studio = _studio()..runsOn = {'a1': _id('default')};
      final (_, window) = await opened(tester, computer: studio);
      for (var i = 0; i < 2; i++) {
        await window.frame(studio);
      }
      expect(studio.located, ['a1']);
      expect(window.said('default').first, '●');

      // It is moved while the list is open, to a folder that is a link.
      studio.runsOn = {'a1': _id('work')};
      await window.frame(studio, account: 'link');
      expect(studio.located, ['a1', 'a1']);
      expect(window.said('work').first, '●');
      expect(window.said('default').first, 'System default');
      await window.close();

      // New agents are no pane's.
      await window.openModels();
      expect(studio.located, hasLength(2));
    });

    for (final (engine, account, runsOn) in [
      for (final (engine, account) in [
        ('claude', 'link'),
        ('claude', 'default'),
        ('codex', 'link'),
      ])
        for (final said in <Map<String, String?>?>[
          null,
          {'a1': null},
          {},
        ])
          (engine, account, said),
    ]) {
      testWidgets(
        'a $engine pane ($account) whose account is answered $runsOn goes back to its own all the same',
        (tester) async {
          final studio = _studio()
            ..says = runsOn != null
            ..runsOn = runsOn;
          final window = _Window(tester, [studio]);
          await window.openAgent(studio, engine: engine, account: account);
          await window.show();
          await window.openChip();
          expect(find.text('●'), findsNothing);
          expect(find.text('Its own account'), findsNothing);
          await window.close();

          await window.frame(
            studio,
            engine: engine,
            account: account,
            model: 'qwen-local',
          );
          await window.openChip();
          expect(find.text('●'), findsNothing);
          final own = find.byKey(ValueKey('model:account:$engine:'));
          expect(window.words(own), [
            'Its own account',
            engine == 'claude' ? 'Anthropic' : 'OpenAI',
          ]);
          expect(window.accountRows, engine == 'claude' ? 3 : 2);
          await window.tap(window.row('default', engine: engine));
          expect(window.buttons, ['Refresh']);
          expect(find.text('Back to its own account first'), findsOneWidget);
          await window.tap(own);
          expect(window.buttons, ['Use', 'Refresh']);
          await window.tap(window.button('Use'));
          expect(studio.asked, [
            [
              'agent_retarget',
              {'agentId': 'a1', 'clearGrid': true},
            ],
          ]);
          expect(window.open, isFalse);
        },
      );
    }

    for (final (what, change) in [
      (
        'lost the focus',
        (_Window window, _Computer on) async {
          window.app.focusPane(
            window.app.panes.firstWhere((pane) => pane.agentId == 'a2').id,
          );
        },
      ),
      (
        'was closed',
        (_Window window, _Computer on) async {
          window.app.closePane(
            window.app.panes.firstWhere((pane) => pane.agentId == 'a1').id,
          );
        },
      ),
      (
        'has another engine\'s agent',
        (_Window window, _Computer on) async {
          await window.frame(on, engine: 'codex');
        },
      ),
    ]) {
      testWidgets('nothing changes once the pane $what', (tester) async {
        final studio = _studio();
        final window = _Window(tester, [studio]);
        await window.openAgent(studio);
        await window.openAgent(studio, id: 'a2');
        await window.show();
        await window.openChip();
        await window.tap(window.row('work'));
        final press = tester
            .widget<DesktopPill>(
              find.ancestor(
                of: window.button('Switch this pane'),
                matching: find.byType(DesktopPill),
              ),
            )
            .onPressed!;
        await change(window, studio);
        press();
        await window.settle();
        // Another engine's agent has that engine's accounts alone.
        if (window.open && window.row('work').evaluate().isNotEmpty) {
          await window.select('work');
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await window.settle();
        }
        expect(studio.asked, isEmpty);
      });
    }
  });

  group('from anywhere else', () {
    List<Object> used(String account, {String engine = 'claude'}) => [
      'accounts_update',
      {'engine': engine, 'action': 'use', 'id': _id(account, engine: engine)},
    ];

    testWidgets('new agents start on the account, and no pane changes', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openModels();
      await window.tap(window.row('work'));
      expect(studio.asked, isEmpty);
      expect(window.buttons, ['Use', 'Refresh']);

      await tester.tap(window.button('Use'));
      await tester.tap(window.button('Use'));
      await window.settle();
      expect(studio.asked, [used('work')]);
      // The list says so, as the status bar's menu does.
      expect(window.said('work').first, '●');
      expect(window.said('default').first, 'System default');
      expect(window.buttons, ['Refresh']);
      expect(
        window.app.accounts.forNewAgents('studio', 'claude')?.name,
        'Work',
      );

      // Return on its row asks nothing more.
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await window.settle();
      expect(studio.asked, hasLength(1));
      await window.close();
    });

    testWidgets(
      'with agents running on other accounts, Use asks first: Cancel, New only, or Move all as well (#5820)',
      (tester) async {
        final studio = _studio()
          ..running = {
            _id('default'): ['a1', 'a2'],
          };
        final window = _Window(tester, [studio]);
        await window.show();
        await window.openModels();
        Future<void> use(String button) async {
          if (!window.open) await window.openModels();
          await window.tap(window.row('work'));
          await tester.tap(window.button('Use'));
          await window.settle();
          expect(find.text('Use Work on Mac Studio'), findsOneWidget);
          expect(
            find.text(
              "2 agents are running on other accounts. Moving them keeps their conversations, but uses some of Work's quota.",
            ),
            findsOneWidget,
          );
          await tester.tap(find.text(button));
          await window.settle();
        }

        await use('Cancel');
        expect(studio.asked, isEmpty);
        await use('Move all');
        expect(studio.asked.map((each) => each.last), [
          {'engine': 'claude', 'action': 'use', 'id': _id('work')},
          {
            'engine': 'claude',
            'action': 'move',
            'id': _id('work'),
            'moveId': isA<String>(),
          },
        ]);
        await window.close();
      },
    );

    testWidgets('with no pane at all, also a Codex account', (tester) async {
      final studio = _studio()
        ..codex.add(_account('work', engine: 'codex', number: 1, name: 'Work'));
      final window = _Window(tester, [studio]);
      await window.show();
      await window.openModels();
      await window.tap(window.row('work', engine: 'codex'));
      await window.tap(window.button('Use'));
      expect(studio.asked, [used('work', engine: 'codex')]);
      expect(window.said('work', engine: 'codex').first, '●');
    });

    testWidgets('one at its limit can be picked, one signed out can\'t', (
      tester,
    ) async {
      final studio = _Computer('studio', [
        _account('default', state: 'out'),
        _account('work', number: 1, name: 'Work', used: 4),
        _account('full', number: 2, name: 'Full', used: 100, limited: true),
        _account('out', number: 3, name: 'Lab', state: 'out'),
        _account('gone', number: 4, name: 'Old', state: 'missing'),
      ])..inUse['claude'] = _id('work');
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openModels();
      for (final (account, reason) in [
        ('out', 'Not signed in'),
        ('gone', 'Folder not found'),
      ]) {
        await window.tap(window.row(account));
        expect(window.buttons, ['Refresh']);
        expect(find.text(reason), findsWidgets);
      }
      for (final account in ['full', 'default']) {
        await window.tap(window.row(account));
        expect(find.text('Not signed in'), findsNothing);
        await window.tap(window.button('Use'));
      }
      expect(studio.asked, [used('full'), used('default')]);
    });

    testWidgets('a pick that was not kept says so', (tester) async {
      final studio = _studio()..refusesUse = 'SERVICE_UNAVAILABLE';
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openModels();
      await window.tap(window.row('work'));
      await window.tap(window.button('Use'));
      expect(find.text("Couldn't save that. Try again."), findsOneWidget);
      expect(window.said('default').first, '●');
      expect(window.buttons, ['Use', 'Refresh']);
    });

    testWidgets('a chip\'s picker doesn\'t lend its pane to Models', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio);
      await window.show();
      await window.openChip();
      await window.tap(find.byKey(const ValueKey('search-category-Machines')));
      await chord(tester, LogicalKeyboardKey.keyI);
      await window.settle();
      expect(window.heading, ['New agents · Mac Studio']);
      await window.tap(window.row('work'));
      await window.tap(window.button('Use'));
      expect(studio.asked, [used('work')]);
    });
  });

  group('without accounts, a subscription is picked as before', () {
    for (final (from, opens) in [
      ('the pane\'s chip', (_Window window) => window.openChip()),
      ('Models alone', (_Window window) => window.openModels()),
    ]) {
      for (final refuses in ['UNSUPPORTED', 'TIMEOUT']) {
        testWidgets('from $from, where it answers $refuses', (tester) async {
          final studio = _studio()..refuses = refuses;
          final window = _Window(tester, [studio]);
          await window.openAgent(studio, model: 'qwen-local');
          await window.show();
          await opens(window);
          final search = window.search;
          search.move(
            search.rows.indexWhere((row) => row.title.startsWith('Anthropic')) -
                search.cursor,
          );
          await window.settle();
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await window.settle();
          // Alone, while nobody knows whether this computer has accounts, a pick could be meant for new agents.
          expect(studio.asked, [
            if (refuses == 'UNSUPPORTED' || from != 'Models alone')
              [
                'agent_retarget',
                {'agentId': 'a1', 'clearGrid': true},
              ],
          ]);
        });
      }
    }
  });

  group('as its accounts take the place of the rows before,', () {
    for (final (from, model) in [
      ('a pane\'s chip', null),
      ('the chip of a pane on another model', 'qwen-local'),
      ('Models alone', null),
    ]) {
      for (final press in ['Return', 'a click', 'a double click']) {
        testWidgets('$press from $from picks none, and its own is selected', (
          tester,
        ) async {
          final studio = _studio()
            ..refuses = 'TIMEOUT'
            ..inUse['claude'] = _id('work');
          final window = _Window(tester, [studio]);
          await window.openAgent(studio, account: 'work', model: model);
          await window.show();
          await (from == 'Models alone'
              ? window.openModels()
              : window.openChip());
          final search = window.search;
          search.move(
            search.rows.indexWhere((row) => row.title.startsWith('Anthropic')) -
                search.cursor,
          );
          await window.settle();
          final button = tester.getCenter(window.button('Refresh'));
          Future<void> pressed() => press == 'Return'
              ? tester.sendKeyEvent(LogicalKeyboardKey.enter)
              : tester.tapAt(button);

          if (press == 'a double click') await pressed();
          studio.refuses = null;
          unawaited(window.app.accounts.refresh('studio'));
          for (var i = 0; i < 4; i++) {
            await tester.pump(const Duration(milliseconds: 50));
          }
          expect(window.accountRows, from == 'Models alone' ? 3 : 2);
          await pressed();
          if (press == 'a double click') {
            await tester.pump(const Duration(milliseconds: 200));
            await pressed();
          }
          await window.settle();
          expect(studio.asked, isEmpty);
          expect(window.open, isTrue);
          expect(search.selected?.title, 'Work');

          // Once it can be read, it is a press for what it says.
          await window.tap(window.row('default'));
          if (model == null) {
            await window.tap(
              window.button(
                from == 'Models alone' ? 'Use' : 'Switch this pane',
              ),
            );
            expect(studio.asked, hasLength(1));
          }
        });
      }
    }

    testWidgets('also where its computer says only then which is the pane\'s', (
      tester,
    ) async {
      final studio = _studio()
        ..claude.add(_account('lab', number: 2, name: 'Lab'))
        ..runsOn = {'a1': _id('work')};
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'link');
      // Held from the footer's question on: the picker is told the same answer.
      studio.locating = Completer();
      await window.show();
      await window.openChip();
      expect(window.search.selected?.title, 'System default');
      studio.locating!.complete();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await window.settle();
      expect(studio.asked, isEmpty);
      expect(window.search.selected?.title, 'Work');
      await window.close();

      // Not from under a row that the person chose, for its next conversation.
      studio.locating = Completer();
      await window.frame(studio, account: 'link', session: 'conversation-2');
      await window.openChip();
      await window.select('lab');
      studio.locating!.complete();
      await window.settle();
      expect(window.search.selected?.title, 'Lab');
    });
  });

  for (final accounts in [true, false]) {
    testWidgets(
      'until a computer says whether it has accounts, alone offers no pick; it ${accounts ? 'has' : 'has none'}',
      (tester) async {
        final studio = _studio()..refuses = 'TIMEOUT';
        final window = _Window(tester, [studio]);
        await window.openAgent(studio, model: 'qwen-local');
        await window.show();
        await window.openModels();
        final search = window.search;
        search.move(
          search.rows.indexWhere((row) => row.title.startsWith('Anthropic')) -
              search.cursor,
        );
        await window.settle();
        expect(window.buttons, ['Refresh']);
        expect(find.text('Unavailable'), findsNothing);

        // The answer comes, with the list open.
        studio.refuses = accounts ? null : 'UNSUPPORTED';
        await window.app.accounts.refresh('studio');
        await window.settle();
        expect(window.accountRows, accounts ? 3 : 0);
        if (!accounts) expect(find.text('Use'), findsOneWidget);
        expect(studio.asked, isEmpty);
      },
    );
  }

  group('a model that is no account\'s is for the focused pane, as before', () {
    for (final (from, opens) in [
      ('the pane\'s chip', (_Window window) => window.openChip()),
      ('Models alone', (_Window window) => window.openModels()),
    ]) {
      for (final (what, title, asks) in [
        (
          'a local one',
          'qwen-local',
          {'gridModel': 'qwen-local', 'gridName': 'home'},
        ),
        (
          'a shared one',
          'gemma-team',
          {'gridModel': 'gemma-team', 'gridName': 'Team'},
        ),
        (
          'an API\'s',
          'router/small',
          {'apiConnection': 'router', 'apiModel': 'router/small'},
        ),
      ]) {
        testWidgets('$what, from $from', (tester) async {
          final studio = _studio();
          final window = _Window(tester, [studio]);
          await window.openAgent(studio);
          await window.show();
          await opens(window);
          window.app.modelManager.apis
            ..connections = const [
              ApiConnection({
                'id': 'router',
                'name': 'Router',
                'baseUrl': 'https://router.example.invalid/v1',
                'auth': 'bearer',
              }),
            ]
            ..models['router'] = const ApiModels(
              models: [ApiModel(id: 'router/small')],
            );
          await window.app.modelManager.refresh();
          window.search.setQuery(':$title');
          await window.settle();
          window.search.move(
            window.search.rows.indexWhere((row) => row.title.contains(title)) -
                window.search.cursor,
          );
          await window.settle();
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await window.settle();
          expect(studio.asked, [
            [
              'agent_retarget',
              {'agentId': 'a1', ...asks},
            ],
          ]);
          expect(window.open, isFalse);
        });
      }
    }
  });
}
