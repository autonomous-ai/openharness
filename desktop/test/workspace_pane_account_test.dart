/// The footer names the account the focused pane runs on, first in its context, and a click opens the Models picker for
/// that pane (#5815). On the Flutter footer (Windows, Linux) and in what the Mac's AppKit footer is sent.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show SemanticsAction;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/status_line_style.dart'
    show statusLineInkOnSurface;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/real_fonts.dart';

typedef _Json = Map<String, dynamic>;

/// The folder of [name]'s account; System default has none.
String _folder(String name) => '/made/up/$name';

String _id(String name, {String engine = 'claude'}) =>
    accountId(engine, name == 'default' ? name : _folder(name));

_Json _account(
  String folder, {
  String engine = 'claude',
  int? number,
  String? name,
  double? used,
  Duration? limitedFor,
  Duration? sessionSpentFor,
}) {
  final now = DateTime.now();
  int at(Duration from) => now.add(from).millisecondsSinceEpoch;
  return {
    'id': _id(folder, engine: engine),
    'key': '$engine-$folder',
    'number': number,
    'name': name,
    'email': '$folder@example.invalid',
    'state': 'in',
    if (limitedFor != null) 'limitedUntil': at(limitedFor),
    'usage': [
      if (sessionSpentFor != null)
        {
          'window': 'five_hour',
          'usedPercent': 100,
          'resetsAt': at(sessionSpentFor),
          'at': at(Duration.zero),
        },
      if (used != null)
        {
          'window': 'seven_day',
          'usedPercent': used,
          'resetsAt': at(const Duration(hours: 3, seconds: 30)),
          'at': at(Duration.zero),
        },
    ],
  };
}

/// A computer's accounts service, and what it says each agent runs on.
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

  final List<_Json> claude, codex;

  /// Whose it is, when it is shared with the person.
  final String? owner;

  /// The account each agent was last opened on.
  final openedOn = <String, String?>{};

  /// Each agent as its last frame told it, which its list says after a reconnect too.
  final agents = <String, _Json>{};

  /// The agents on none of its accounts that can be switched to one all the same (#6416).
  final leaving = <String>{};

  /// Not for a Harness from before, which answers that with its list.
  bool says = true;

  /// Whether its list says its agents switch (#5982): a Harness from before Codex's switch, as 0.7.85, doesn't.
  bool switchesAgents = true;

  /// The agents it was asked that of.
  final located = <Object?>[];

  /// Holds its word on that, when set.
  Completer<void>? locating;

  /// Why it can't say that now, as a computer that doesn't answer: none when set to null.
  String? fails;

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
    if (type == 'agents_list') return {'agents': agents.values.toList()};
    if (type == 'terminal_capabilities') {
      return {
        'protocolVersion': TerminalSession.protocolVersion,
        'backend': 'tmux',
        'available': true,
      };
    }
    if (!type.startsWith('accounts_')) return const {};
    if (type == 'accounts_choices') return const {'choices': <Object?>[]};
    if (type == 'accounts_list' && payload.containsKey('agentId')) {
      located.add(payload['agentId']);
      await locating?.future;
      if (fails case final code?) {
        throw WsRequestFailure(
          responseType: 'accounts_list_result',
          code: code,
          payload: {'error': code},
        );
      }
      if (says) {
        final agent = '${payload['agentId']}';
        if (!openedOn.containsKey(agent)) {
          throw WsRequestFailure(
            responseType: 'accounts_list_result',
            code: 'NOT_KNOWN_YET',
            payload: const {'error': 'NOT_KNOWN_YET'},
          );
        }
        return leaving.contains(agent)
            ? {'agentId': agent, 'account': null, 'leaves': true}
            : {'agentId': agent, 'account': openedOn[agent]};
      }
    }
    return {
      'engines': [
        for (final (engine, accounts) in [('claude', claude), ('codex', codex)])
          if (accounts.isNotEmpty)
            {
              'engine': engine,
              if (switchesAgents) 'switchesAgents': true,
              'newAgents': accounts.first['id'],
              'accounts': [
                for (final each in accounts)
                  {...each, 'inUse': each == accounts.first},
              ],
            },
      ],
    };
  }
}

class _Readings extends ModelsMenuController {
  @override
  Future<void> refresh() async {}

  @override
  List<Map<String, Object?>> get rows => const [];
}

class _Window {
  _Window(this.tester, this.computers, {this.native = false}) {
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
  final bool native;
  final readings = _Readings();
  late final AppNotifier app;

  /// What the Mac's footer was sent, newest last.
  final updates = <Map>[];
  static const channel = MethodChannel('harness/swarm_tabs');

  Future<void> show({double width = 1280}) async {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = Size(width, 900);
    addTearDown(tester.view.reset);
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    if (native) {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
        call,
      ) async {
        if (call.method == 'update') updates.add(call.arguments as Map);
        return null;
      });
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          null,
        ),
      );
    }
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(
          notifier: app,
          modelsMenu: readings,
          nativeTabs: native,
        ),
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

  /// A pane with the agent [id] of [on] in it, signed in as [account].
  Future<TerminalPane> openAgent(
    _Computer on, {
    String id = 'a1',
    String engine = 'claude',
    String account = 'default',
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
    await frame(on, id: id, engine: engine, account: account);
    return pane;
  }

  Future<void> frame(
    _Computer on, {
    String id = 'a1',
    String engine = 'claude',
    String account = 'default',
    _Json? says,
  }) async {
    final its = _id(account, engine: engine);
    on.openedOn[id] =
        [...on.claude, ...on.codex].any((each) => each['id'] == its)
        ? its
        : null;
    final agent = on.agents[id] = {
      'id': id,
      'name': 'Builder $id',
      'engine': engine,
      'terminal': {'available': true},
      if (account != 'default')
        '${engine}Home': _folder(account)
      else if (engine == 'codex')
        'codexHome': '/made/up/.codex',
      'accountState': ?says,
    };
    await app.handleEventForTest(on.machineId, {
      'type': 'agent_synced',
      'payload': {'agent': agent},
    });
    await settle();
  }

  Future<void> focus(TerminalPane pane) async {
    app.focusPane(pane.id);
    await settle();
  }

  static final field = find.byKey(const ValueKey('workspace-context-account'));

  /// The account's field, as the footer draws it: null for none.
  String? get shown {
    if (native) return nativeField?['text'] as String?;
    if (field.evaluate().isEmpty) return null;
    return [
      for (final text in tester.widgetList<RichText>(
        find.descendant(of: field, matching: find.byType(RichText)),
      ))
        text.text.toPlainText(),
    ].join();
  }

  /// The context's fields, as AppKit is sent them.
  List<Map> get nativeFields =>
      ((updates.last['focusedContext'] as Map?)?['fields'] as List? ?? const [])
          .cast<Map>();

  Map? get nativeField =>
      nativeFields.where((each) => each['field'] == 'account').firstOrNull;

  /// The figure's colour, or null where there is none.
  Color? get figureInk {
    if (native) {
      final segments = (nativeField!['segments'] as List).cast<Map>();
      final figure = segments.where((each) => each['dropsFirst'] == true);
      return figure.isEmpty ? null : Color(figure.single['foreground'] as int);
    }
    final spans = <TextSpan>[];
    for (final text in tester.widgetList<RichText>(
      find.descendant(of: field, matching: find.byType(RichText)),
    )) {
      text.text.visitChildren((span) {
        // A percent, or Limited in its place.
        if (span is TextSpan && '${span.text}'.contains(RegExp('%|Limited'))) {
          spans.add(span);
        }
        return true;
      });
    }
    return spans.isEmpty ? null : spans.single.style!.color;
  }

  Future<void> click() async {
    if (native) {
      final payload = nativeField!;
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        channel.name,
        const StandardMethodCodec().encodeMethodCall(
          MethodCall('focusedContext', {
            'field': payload['field'],
            'paneId': payload['paneId'],
          }),
        ),
        (_) {},
      );
    } else {
      await tester.tap(field);
    }
    await settle();
  }

  bool get modelsOpen => find
      .byKey(const ValueKey('model-section:Subscriptions'))
      .evaluate()
      .isNotEmpty;

  List<String> words(Finder within) => [
    for (final text in tester.widgetList<RichText>(
      find.descendant(of: within, matching: find.byType(RichText)),
    ))
      text.text.toPlainText(),
  ];

  List<String> get heading =>
      words(find.byKey(const ValueKey('model-section:Subscriptions')));

  /// The words of [account]'s row in the Models picker.
  List<String> row(String account, {String engine = 'claude'}) => words(
    find.byKey(
      ValueKey('model:account:$engine:${_id(account, engine: engine)}'),
    ),
  );
}

/// System default, which is Personal's, at 73% and in use, Work at 4%, and one Codex account.
_Computer _studio({List<_Json>? codex}) => _Computer('studio', [
  _account('default', name: 'Personal', used: 73),
  _account('work', number: 1, name: 'Work', used: 4),
], codex: codex ?? [_account('default', engine: 'codex', used: 16)]);

void main() {
  setUpAll(loadRealFonts);

  for (final native in [false, true]) {
    final on = native ? 'the Mac footer' : 'the Flutter footer';

    testWidgets(
      'two panes on two accounts: it follows the focus, asked once a pane ($on)',
      (tester) async {
        final studio = _studio();
        final window = _Window(tester, [studio], native: native);
        final work = await window.openAgent(studio, account: 'work');
        final personal = await window.openAgent(studio, id: 'a2');
        await window.show();

        // Never an email; System default by that name.
        expect(window.shown, 'System default 73%');
        await window.focus(work);
        expect(window.shown, 'Work 4%');
        expect(studio.located, ['a2', 'a1']);
        // A focus back to a pane already answered asks nothing.
        await window.focus(personal);
        await window.focus(work);
        expect(window.shown, 'Work 4%');
        expect(studio.located, ['a2', 'a1']);
        if (native) {
          final field = window.nativeField!;
          expect(field['paneId'], work.id);
          expect(field['interactive'], isTrue);
          expect(field['label'], 'Work, 4% used');
          expect(
            field['detail'],
            startsWith('Work\nClaude Code\n4% used · resets in 3h 0m'),
          );
          // First in the context, before the machine.
          expect(window.nativeFields.first['field'], 'account');
          expect(
            (window.updates.last['focusedContext'] as Map)['text'],
            'Work 4%  Mac Studio',
          );
        } else {
          // A button named by what it says; its tooltip has the windows, and a screen reader hears them as its hint.
          // The subscriptions at the left name Work's figure too.
          final named = find.descendant(
            of: find.byKey(const ValueKey('workspace-pane-context')),
            matching: find.bySemanticsLabel('Work, 4% used'),
          );
          expect(named, findsOneWidget);
          final tooltip = RegExp(
            r'^Work\nClaude Code\n4% used · resets in 3h 0m',
          );
          expect(find.byTooltip(tooltip), findsOneWidget);
          final node = tester.getSemantics(named).getSemanticsData();
          expect(node.hint, matches(tooltip));
          expect(node.hasAction(SemanticsAction.tap), isTrue);
        }
        // A neutral figure has the line's ink.
        expect(window.figureInk, isNot(grid.AppPalette.usageLow));
        expect(tester.takeException(), isNull);
      },
    );

    testWidgets('a switch changes it: its frame is asked of again ($on)', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio], native: native);
      await window.openAgent(studio, account: 'work');
      await window.show();
      expect(window.shown, 'Work 4%');

      await window.frame(
        studio,
        says: const {'show': 'moved', 'from': 'x', 'to': 'y'},
      );
      expect(window.shown, 'System default 73%');
      expect(studio.located, ['a1', 'a1']);
    });

    testWidgets('a figure from 80% is amber, from 95% red ($on)', (
      tester,
    ) async {
      final studio = _Computer('studio', [
        _account('default', used: 96),
        _account('work', number: 1, name: 'Work', used: 85),
      ]);
      final window = _Window(tester, [studio], native: native);
      final work = await window.openAgent(studio, account: 'work');
      final personal = await window.openAgent(studio, id: 'a2');
      await window.show();
      final surface = grid.AppTheme.palette.value.workspace;
      expect(window.shown, 'System default 96%');
      expect(
        window.figureInk,
        statusLineInkOnSurface(grid.AppPalette.usageCritical, surface),
      );
      await window.focus(work);
      expect(window.shown, 'Work 85%');
      expect(
        window.figureInk,
        statusLineInkOnSurface(grid.AppPalette.usageLow, surface),
      );
      expect(personal.id, isNot(work.id));
    });

    // A stopped account says so in place of its week's figure (#6267), in red, whether an agent stopped at its limit or
    // its 5-hour window is spent before any did; its tooltip stays as it is.
    for (final (why, recorded) in [
      ('an agent stopped at its limit', true),
      ('its 5-hour window spent', false),
    ]) {
      testWidgets('an account says Limited with $why ($on)', (tester) async {
        const resets = Duration(minutes: 21, seconds: 30);
        final studio = _Computer('studio', [
          _account('default', used: 73),
          _account(
            'work',
            number: 1,
            name: 'Work',
            used: 8,
            limitedFor: recorded ? resets : null,
            sessionSpentFor: recorded ? null : resets,
          ),
        ]);
        final window = _Window(tester, [studio], native: native);
        await window.openAgent(studio, account: 'work');
        await window.show();
        expect(window.shown, 'Work Limited');
        expect(
          window.figureInk,
          statusLineInkOnSurface(
            grid.AppPalette.usageCritical,
            grid.AppTheme.palette.value.workspace,
          ),
        );
        final tooltip = RegExp(r'^Work\nClaude Code\nLimited · resets in 21m');
        if (native) {
          expect(window.nativeField!['label'], 'Work, Limited');
          expect(window.nativeField!['detail'], matches(tooltip));
        } else {
          expect(
            find.descendant(
              of: find.byKey(const ValueKey('workspace-pane-context')),
              matching: find.bySemanticsLabel('Work, Limited'),
            ),
            findsOneWidget,
          );
          expect(find.byTooltip(tooltip), findsOneWidget);
        }
      });
    }

    testWidgets('a click opens the Models picker for that pane ($on)', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio], native: native);
      await window.openAgent(studio, account: 'work');
      await window.show();
      expect(window.modelsOpen, isFalse);

      await window.click();
      expect(window.modelsOpen, isTrue);
      expect(window.heading, [
        'Subscriptions',
        'pane: Builder a1 · Claude Code',
      ]);
      expect(window.row('work').first, '●');
      expect(window.row('default').first, 'System default');
    });

    testWidgets(
      'before its computer says it: nothing, never another pane\'s ($on)',
      (tester) async {
        final studio = _studio();
        final window = _Window(tester, [studio], native: native);
        final work = await window.openAgent(studio, account: 'work');
        await window.show();
        expect(window.shown, 'Work 4%');

        final held = studio.locating = Completer<void>();
        final personal = await window.openAgent(studio, id: 'a2');
        await window.focus(personal);
        expect(window.shown, isNull);
        held.complete();
        await window.settle();
        expect(window.shown, 'System default 73%');
        expect(work.id, isNot(personal.id));
      },
    );

    // Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at and no way
    // back (#5982).
    testWidgets(
      'Codex on a Harness that doesn\'t say it switches shows, and a click opens nothing ($on)',
      (tester) async {
        final studio = _studio(
          codex: [
            _account('default', engine: 'codex', used: 16),
            _account(
              'work',
              engine: 'codex',
              number: 1,
              name: 'Work',
              used: 30,
            ),
          ],
        )..switchesAgents = false;
        final window = _Window(tester, [studio], native: native);
        await window.openAgent(studio, engine: 'codex', account: 'work');
        await window.show();
        expect(window.shown, 'Work 30%');
        if (native) expect(window.nativeField!['interactive'], isFalse);
        await window.click();
        expect(window.modelsOpen, isFalse);
      },
    );

    testWidgets('a Codex pane\'s click opens the Models picker too ($on)', (
      tester,
    ) async {
      final studio = _studio(
        codex: [
          _account('default', engine: 'codex', used: 16),
          _account('work', engine: 'codex', number: 1, name: 'Work', used: 30),
        ],
      );
      final window = _Window(tester, [studio], native: native);
      await window.openAgent(studio, engine: 'codex', account: 'work');
      await window.show();
      expect(window.shown, 'Work 30%');
      if (native) expect(window.nativeField!['interactive'], isTrue);
      await window.click();
      expect(window.modelsOpen, isTrue);
      expect(window.heading, ['Subscriptions', 'pane: Builder a1 · Codex']);
      expect(window.row('work', engine: 'codex').first, '●');
      expect(window.row('default', engine: 'codex').first, 'System default');
    });

    testWidgets(
      'nothing, and no question: one account, a terminal, a shared agent ($on)',
      (tester) async {
        final single = _Computer('studio', [_account('default', used: 5)]);
        final shared = _Computer('book', [
          _account('default', used: 5),
          _account('work', number: 1, name: 'Work', used: 9),
        ], owner: 'Grace');
        final window = _Window(tester, [single, shared], native: native);
        final alone = await window.openAgent(single);
        final terminal = await window.openAgent(
          single,
          id: 't1',
          engine: 'terminal',
        );
        final theirs = await window.openAgent(shared, id: 'b1');
        await window.show();
        for (final pane in [alone, terminal, theirs]) {
          await window.focus(pane);
          expect(window.shown, isNull);
        }
        expect(single.located, isEmpty);
        expect(shared.located, isEmpty);
      },
    );

    testWidgets('an older Harness says nothing of it: nothing ($on)', (
      tester,
    ) async {
      final studio = _studio()..says = false;
      final window = _Window(tester, [studio], native: native);
      await window.openAgent(studio, account: 'work');
      await window.show();
      expect(studio.located, ['a1']);
      expect(window.shown, isNull);
    });
  }

  group('an answer that did not come is asked for again', () {
    testWidgets('as the pane gets the focus back', (tester) async {
      final studio = _studio()..fails = 'TIMEOUT';
      final window = _Window(tester, [studio]);
      final work = await window.openAgent(studio, account: 'work');
      final personal = await window.openAgent(studio, id: 'a2');
      await window.show();
      expect(window.shown, isNull);
      expect(studio.located, ['a2']);

      studio.fails = null;
      await window.focus(work);
      expect(window.shown, 'Work 4%');
      await window.focus(personal);
      expect(window.shown, 'System default 73%');
      expect(studio.located, ['a2', 'a1', 'a2']);
      // An answer is kept: a focus back asks nothing.
      await window.focus(work);
      await window.focus(personal);
      expect(studio.located, ['a2', 'a1', 'a2']);
    });

    testWidgets('as its computer connects again, while it has the focus', (
      tester,
    ) async {
      final studio = _studio()..fails = 'UNREACHABLE';
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'work');
      await window.show();
      expect(window.shown, isNull);
      expect(studio.located, ['a1']);

      // Nothing else asks: no timer.
      await window.settle();
      expect(studio.located, ['a1']);
      // It goes off, and comes back.
      studio.fails = null;
      await window.app.handleEventForTest('studio', {
        'type': 'node_status',
        'payload': {'online': false},
      });
      await window.app.handleEventForTest('studio', {
        'type': 'node_status',
        'payload': {'online': true},
      });
      await window.settle();
      expect(window.shown, 'Work 4%');
      expect(studio.located, ['a1', 'a1']);
    });

    testWidgets('after one on its way as its computer connects again', (
      tester,
    ) async {
      final studio = _studio()..locating = Completer<void>();
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'work');
      await window.show();
      expect(studio.located, ['a1']);

      for (final online in [false, true]) {
        await window.app.handleEventForTest('studio', {
          'type': 'node_status',
          'payload': {'online': online},
        });
      }
      await window.settle();
      // Still one on its way: the next waits for it.
      expect(studio.located, ['a1']);
      studio.locating!.complete();
      await window.settle();
      expect(studio.located, ['a1', 'a1']);
      expect(window.shown, 'Work 4%');
    });

    testWidgets('by the Models picker after the footer\'s', (tester) async {
      final studio = _studio()..fails = 'TIMEOUT';
      final window = _Window(tester, [studio]);
      // In a folder that links to Work's: only its computer tells.
      await window.openAgent(studio, account: 'linked');
      studio.openedOn['a1'] = _id('work');
      await window.show();
      expect(studio.located, ['a1']);

      studio.fails = null;
      await tester.tap(
        find.byKey(const ValueKey(('pane-model', 'studio', 'a1'))),
      );
      await window.settle();
      expect(window.modelsOpen, isTrue);
      expect(studio.located, ['a1', 'a1']);
      expect(window.row('work').first, '●');
    });

    testWidgets('by the open Models picker as its computer connects again', (
      tester,
    ) async {
      final studio = _studio()..fails = 'TIMEOUT';
      final window = _Window(tester, [studio]);
      await window.openAgent(studio, account: 'linked');
      studio.openedOn['a1'] = _id('work');
      await window.show();
      await tester.tap(
        find.byKey(const ValueKey(('pane-model', 'studio', 'a1'))),
      );
      await window.settle();
      expect(window.modelsOpen, isTrue);
      expect(studio.located, ['a1', 'a1']);
      expect(window.row('work').first, isNot('●'));

      studio.fails = null;
      for (final online in [false, true]) {
        await window.app.handleEventForTest('studio', {
          'type': 'node_status',
          'payload': {'online': online},
        });
      }
      await window.settle();
      // The footer and the picker ask it together: one question.
      expect(studio.located, ['a1', 'a1', 'a1']);
      expect(window.modelsOpen, isTrue);
      expect(window.row('work').first, '●');
    });

    // Its folder was System default as Harness started, and is no account since: its row names none, before a switch to
    // System default nor after it (#6416).
    group('as the switch of an agent on none of the accounts ends', () {
      const waiting = {'show': 'waiting', 'from': '', 'to': 'x'};
      const moving = {'show': 'moving', 'from': '', 'to': 'x'};

      testWidgets('once, and the account it went to is there', (tester) async {
        final studio = _studio()..leaving.add('a1');
        final window = _Window(tester, [studio]);
        await window.openAgent(studio);
        await window.show();
        expect(window.shown, isNull);
        expect(studio.located, ['a1']);

        for (final state in [waiting, moving, moving]) {
          await window.frame(studio, says: state);
        }
        expect(studio.located, ['a1']);
        studio.leaving.clear();
        for (var i = 0; i < 3; i++) {
          await window.frame(studio);
        }
        expect(window.shown, 'System default 73%');
        expect(studio.located, ['a1', 'a1']);
      });

      testWidgets('still on none, it waits for the end of the next', (
        tester,
      ) async {
        final studio = _studio()..leaving.add('a1');
        final window = _Window(tester, [studio]);
        await window.openAgent(studio);
        await window.show();
        for (var asked = 2; asked < 4; asked++) {
          await window.frame(studio, says: moving);
          for (var i = 0; i < 3; i++) {
            await window.frame(
              studio,
              says: const {'show': 'refused', 'why': 'draft', 'to': 'x'},
            );
          }
          expect(window.shown, isNull);
          expect(studio.located, hasLength(asked));
        }
      });

      testWidgets('once too where its folder changes with it', (tester) async {
        final studio = _studio()..leaving.add('a1');
        final window = _Window(tester, [studio]);
        await window.openAgent(studio);
        await window.show();
        await window.frame(studio, says: moving);
        studio.leaving.clear();
        await window.frame(studio, account: 'work');
        expect(window.shown, 'Work 4%');
        expect(studio.located, ['a1', 'a1']);
      });

      testWidgets('not of one whose account is known', (tester) async {
        final studio = _studio();
        final window = _Window(tester, [studio]);
        await window.openAgent(studio);
        await window.show();
        await window.frame(studio, says: moving);
        await window.frame(studio);
        expect(window.shown, 'System default 73%');
        expect(studio.located, ['a1']);
      });
    });

    testWidgets('but an agent on no listed account is an answer', (
      tester,
    ) async {
      final studio = _studio();
      final window = _Window(tester, [studio]);
      final pane = await window.openAgent(studio, account: 'elsewhere');
      final other = await window.openAgent(studio, id: 'a2');
      await window.show();
      await window.focus(pane);
      expect(window.shown, isNull);
      expect(studio.located, ['a2', 'a1']);
      await window.focus(other);
      await window.focus(pane);
      expect(studio.located, ['a2', 'a1']);
    });
  });

  testWidgets('a narrow window drops the figure first and keeps the name', (
    tester,
  ) async {
    final studio = _studio();
    final window = _Window(tester, [studio]);
    await window.openAgent(studio, account: 'work');
    await window.show(width: 1280);
    expect(window.shown, 'Work 4%');
    await window.show(width: 560);
    expect(window.shown, 'Work');
    // Then today's rules: the machine is still there.
    expect(
      find.byKey(const ValueKey('workspace-context-machine')),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
  });
}
