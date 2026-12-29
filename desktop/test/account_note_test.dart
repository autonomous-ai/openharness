/// What the pane of an agent at its usage limit says, and the person's answer there (#5661): its line and its buttons,
/// from the frames its computer sends.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_note.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/shared/theme/app_type.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/pane_note.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/real_fonts.dart';

typedef _Json = Map<String, dynamic>;

/// Today at 3:45 in the afternoon, or tomorrow once that has passed: within a day either way.
int _resetsAt() {
  final now = DateTime.now();
  var at = DateTime(now.year, now.month, now.day, 15, 45);
  if (!at.isAfter(now)) at = DateTime(now.year, now.month, now.day + 1, 15, 45);
  return at.millisecondsSinceEpoch;
}

_Json _choice({String? why, String? to = 'work', int? commands}) => {
  'show': 'choice',
  'stop': 'stop-1',
  'from': 'default',
  'to': ?to,
  'why': ?why,
  'commands': ?commands,
  'resetsAt': _resetsAt(),
};

_Json _refused(String why, {String? stop, int? commands}) => {
  'show': 'refused',
  'why': why,
  'stop': ?stop,
  'from': 'default',
  'to': 'work',
  'commands': ?commands,
};

const _menuAsks = 'What do you want to do?';
const _menu = [
  'Stop and wait for limit to reset',
  'Wait here, then continue automatically at 3:45pm',
  'Upgrade your plan',
];

class _Computer extends WsConn {
  _Computer(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// Every question about accounts.
  final asked = <(String, _Json)>[];

  /// Every other request, by its type: a restart's among them.
  final others = <String>[];
  _Json answer = const {'ok': true};
  bool codex = false;
  String name = 'Work';

  /// Holds what its accounts are called, when set.
  Completer<void>? reading;

  /// Whose accounts it has.
  String engine = 'claude';

  /// Whether its list says its agents switch (#5982): a Harness from before Codex's switch, as 0.7.85, doesn't.
  bool switchesAgents = true;

  List<_Json> get switches => [
    for (final (type, payload) in asked)
      if (type == 'accounts_switch') payload,
  ];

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
    if (!type.startsWith('accounts_')) {
      others.add(type);
      return const {};
    }
    asked.add((type, payload));
    if (type != 'accounts_switch') await reading?.future;
    return switch (type) {
      'accounts_choices' => {
        'choices': [
          {
            'agentId': 'a1',
            'state': {'show': 'none', 'stop': 'stop-1'},
            'from': 'System default',
            'to': name,
            'codex': codex,
          },
        ],
      },
      'accounts_switch' when answer['error'] is String =>
        throw WsRequestFailure(
          responseType: '${type}_result',
          code: '${answer['error']}',
          payload: answer,
        ),
      'accounts_switch' => answer,
      _ => {
        'engines': [
          {
            'engine': engine,
            if (switchesAgents) 'switchesAgents': true,
            'accounts': [
              {'id': 'default', 'key': 'd', 'name': 'Ada', 'state': 'in'},
              {
                'id': 'work',
                'key': 'w',
                'number': 1,
                'name': name,
                'state': 'out',
              },
            ],
          },
        ],
      },
    };
  }
}

class _Pane {
  _Pane(
    this.tester, {
    this.on = 'studio',
    this.width = 900,
    this.textScale = 1,
    this.machine,
  }) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => computer,
    )..hasNavigationRail = false;
    addTearDown(app.dispose);
    final machine = this.machine ?? _own(on);
    app.machines.add(machine);
    app.machineStates[on] = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = on == 'studio'
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..connectionStatus = ConnectionStatus.connected;
    session =
        TerminalSession(
            machineId: on,
            agentId: 'a1',
            agentName: 'Builder',
            engineId: 'claude',
            send: (type, payload) async {
              if (payload['rows'] case final int tall) rows.add(tall);
              if (type.contains('input')) typed.add(type);
              return true;
            },
            sendBinary: (_) async {
              typed.add('binary');
              return true;
            },
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-1';
    addTearDown(session.dispose);
  }

  static Machine _own(String id) => Machine(
    machineId: id,
    name: id == 'studio' ? 'Mac Studio' : 'Ada’s MacBook',
    authMode: MachineAuthMode.remote,
    status: 'online',
  );

  final WidgetTester tester;
  final String on;
  final double width, textScale;
  final Machine? machine;

  /// How tall its terminal told the computer it is.
  final rows = <int>[];

  /// What was typed into the agent's terminal.
  final typed = <String>[];
  late final _Computer computer = _Computer(on);
  late final AppNotifier app;
  late final TerminalSession session;

  Future<void> frame(_Json? state) async {
    await app.handleEventForTest(on, {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': 'a1',
          'name': 'Builder',
          'engine': computer.engine,
          'terminal': {'available': true},
          'accountState': ?state,
        },
      },
    });
    await settle();
  }

  /// The agent's turn starts, or ends.
  Future<void> turn(String type) async {
    await app.handleEventForTest(on, {
      'type': type,
      'agentId': 'a1',
      'payload': const <String, dynamic>{},
    });
    await settle();
  }

  bool get working => app.stateOf(on)!.processingAgentIds.contains('a1');

  /// The agent's pane shows [rows] under [q].
  Future<void> asks(List<String> rows, {String q = _menuAsks}) => asked({
    'requestId': 'q',
    'questions': [
      {'key': q, 'q': q, 'options': rows},
    ],
  });

  /// The core tells of a question of the agent's, whichever kind.
  Future<void> asked(_Json payload) async {
    await app.handleEventForTest(on, {
      'type': 'commander_question',
      'agentId': 'a1',
      'payload': payload,
    });
    await settle();
  }

  Future<void> closes() async {
    await app.handleEventForTest(on, {
      'type': 'commander_question_close',
      'agentId': 'a1',
      'payload': {'requestId': 'q'},
    });
    await settle();
  }

  /// Its questions are answered, and the terminal has told the computer its new size.
  Future<void> settle() async {
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> open([_Json? state]) async {
    tester.view.physicalSize = const Size(1200, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await frame(state);
    await tester.pumpWidget(
      MaterialApp(
        home: MediaQuery.withClampedTextScaling(
          minScaleFactor: textScale,
          maxScaleFactor: textScale,
          child: Scaffold(
            body: SizedBox(
              width: width,
              height: 420,
              child: ListenableBuilder(
                listenable: app,
                builder: (context, _) => TerminalPanel(
                  notifier: app,
                  session: session,
                  focused: true,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await settle();
  }

  Finder get note => find.byType(PaneNote);

  /// The line the pane shows of the account, or null.
  String? get line =>
      note.evaluate().isEmpty ? null : tester.widget<PaneNote>(note).text;

  /// The line and its buttons, as one to compare.
  String get shown => [line, ...buttons].join(' | ');

  List<String> get buttons => [
    for (final text
        in find
            .descendant(
              of: find.descendant(of: note, matching: find.byType(TextButton)),
              matching: find.byType(Text),
            )
            .evaluate())
      (text.widget as Text).data!,
  ];

  Future<void> tap(String label) async {
    await tester.tap(find.widgetWithText(TextButton, label));
    await settle();
  }
}

void main() {
  setUpAll(loadRealFonts);

  testWidgets('a limit with a switch: its line, Switch and Not now', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
    expect(pane.buttons, ['Switch to Work', 'Not now']);
    await pane.tap('Switch to Work');
    expect(pane.computer.switches, [
      {'agentId': 'a1', 'stop': 'stop-1', 'action': 'switch', 'to': 'work'},
    ]);
    // Until the agent says what came of it nothing more can be tapped.
    await pane.tap('Not now');
    expect(pane.computer.switches, hasLength(1));
    await pane.frame({'show': 'moving', 'stop': 'stop-1', 'from': 'default'});
    expect(pane.shown, 'Switching to Work…');
    // Once it went through its computer says no more of it, and an older one's word for that is none either (#5852).
    await pane.frame(null);
    expect(pane.line, isNull);
    await pane.frame({
      'show': 'moved',
      'stop': 'stop-1',
      'from': 'default',
      'to': 'work',
    });
    expect(pane.line, isNull);
  });

  testWidgets('the line and its buttons are in the interface\'s font', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    final texts = tester.widgetList<RichText>(
      find.descendant(
        of: find.descendant(of: pane.note, matching: find.byType(Text)),
        matching: find.byType(RichText),
      ),
    );
    expect(texts, hasLength(3));
    expect(
      {for (final text in texts) text.text.style!.fontFamily},
      {AppType.sansFamily},
    );
    expect(tester.getSize(pane.note).height, kPaneNoteHeight);
  });

  testWidgets('no switch is offered before it says to which account', (
    tester,
  ) async {
    final pane = _Pane(tester);
    final reading = pane.computer.reading = Completer();
    await pane.open(_choice());
    expect(pane.line, 'This account hit its limit (resets 3:45 pm)');
    expect(pane.buttons, ['Not now']);
    reading.complete();
    await pane.settle();
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
    expect(pane.buttons, ['Switch to Work', 'Not now']);
  });

  testWidgets(
    'one that its computer names by an email alone is offered without a name',
    (tester) async {
      final pane = _Pane(tester);
      pane.computer.name = 'ada@example.invalid';
      await pane.open(_choice(to: 'not-listed'));
      expect(pane.buttons, ['Switch', 'Not now']);
      expect(find.textContaining('@'), findsNothing);
      await pane.tap('Switch');
      expect(pane.computer.switches, hasLength(1));
    },
  );

  testWidgets(
    'Not now leaves the limit as it is, and the line goes with the frame',
    (tester) async {
      final pane = _Pane(tester);
      await pane.open(_choice());
      await pane.tap('Not now');
      expect(pane.computer.switches.single['action'], 'dismiss');
      expect(pane.line, isNotNull);
      await pane.frame(null);
      expect(pane.line, isNull);
    },
  );

  testWidgets(
    "with Claude Code's own menu open it is Wait, and its answer names that menu's rows",
    (tester) async {
      for (final (state, before) in [
        (_choice(), ['Switch to Work']),
        (_choice(to: null), <String>[]),
        (_choice(why: 'signed_out'), ['Sign in']),
        ({..._choice(), 'show': 'none'}, <String>[]),
        (_refused('draft', stop: 'stop-1'), ['Switch to Work']),
        (_refused('no_room', stop: 'stop-1'), <String>[]),
        (_refused('other_copy', stop: 'stop-1'), <String>[]),
        (_refused('history_apart', stop: 'stop-1'), <String>[]),
      ]) {
        final pane = _Pane(tester);
        pane.app.openAccounts = (_, {signInTo}) {};
        await pane.open(state);
        expect(pane.buttons, [...before, 'Not now']);
        final line = tester.getRect(find.text(pane.line!));
        await pane.asks(_menu);
        expect(pane.buttons, [...before, 'Wait']);
        expect(tester.getRect(find.text(pane.line!)).topLeft, line.topLeft);
        await pane.closes();
        expect(pane.buttons, [...before, 'Not now']);
        await pane.asks(_menu);
        await pane.tap('Wait');
        expect(pane.computer.switches, [
          {'agentId': 'a1', 'stop': 'stop-1', 'action': 'wait', 'menu': _menu},
        ]);
      }
    },
  );

  // #6018: Claude Code 2.1.357 ends its menu in another row, or draws two or four. It is known by its question and its
  // first two rows, and Wait names every row as it was read; no row after the first two is ever offered here.
  testWidgets(
    "with Claude Code's menu of usage credits open it is Wait, and its answer names that menu's rows",
    (tester) async {
      for (final rows in [
        [..._menu.take(2), 'Switch to usage credits'],
        [..._menu.take(2), 'Add funds to continue with usage credits'],
        [..._menu.take(2)],
        [..._menu.take(2), 'Switch to usage credits', 'Upgrade your plan'],
      ]) {
        final pane = _Pane(tester);
        await pane.open(_choice());
        await pane.asks(rows);
        expect(pane.buttons, ['Switch to Work', 'Wait'], reason: '$rows');
        await pane.tap('Wait');
        expect(pane.computer.switches, [
          {'agentId': 'a1', 'stop': 'stop-1', 'action': 'wait', 'menu': rows},
        ]);
      }
    },
  );

  testWidgets('with any other question open it is Not now', (tester) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    for (final (q, rows) in [
      (_menuAsks, ['Run the tests', _menu[1], 'Stop here']),
      (_menuAsks, [_menu[0], 'Buy more', _menu[2]]),
      (_menuAsks, [_menu[0], _menu[2]]),
      ('Which one?', _menu),
      // An agent's own question that only looks like it (#6018).
      (
        _menuAsks,
        [
          'Stop and wait for the build to finish',
          'Wait here, then continue automatically once it passes',
          'Switch to usage credits',
        ],
      ),
      (_menuAsks, [_menu[1], _menu[0], 'Switch to usage credits']),
      (_menuAsks, [_menu[0]]),
    ]) {
      await pane.asks(rows, q: q);
      expect(pane.buttons, ['Switch to Work', 'Not now'], reason: '$rows');
    }
    // What has no stop to leave is only read.
    await pane.asks(_menu);
    for (final state in [
      _refused('busy'),
      _refused('unsure', stop: 'stop-1'),
    ]) {
      await pane.frame(state);
      expect(pane.buttons.last, 'Not now');
    }
  });

  testWidgets('a Codex limit is never waited at in its pane', (tester) async {
    final pane = _Pane(tester)..computer.engine = 'codex';
    await pane.open(_choice(to: null));
    await pane.asks(_menu);
    expect(pane.buttons, ['Not now']);
  });

  for (final (engine, name) in [
    ('claude', 'Claude Code'),
    ('codex', 'Codex'),
  ]) {
    testWidgets(
      'a $name limit with no other account: its line and Not now alone',
      (tester) async {
        final pane = _Pane(tester)..computer.engine = engine;
        // What its accounts are called is nothing to wait for.
        pane.computer.reading = Completer();
        pane.app.openAgentPicker = (_, _) {};
        await pane.open(_choice(to: null));
        final line = '$name hit its limit (resets 3:45 pm)';
        expect(pane.shown, '$line | Not now');
        pane.computer.reading!.complete();
        await pane.settle();
        expect(pane.shown, '$line | Not now');
        await pane.tap('Not now');
        expect(pane.computer.switches, [
          {'agentId': 'a1', 'stop': 'stop-1', 'action': 'dismiss'},
        ]);
        await pane.frame(null);
        expect(pane.line, isNull);
      },
    );
  }

  testWidgets(
    'every account at its limit: Not now, and Codex where it has room',
    (tester) async {
      final pane = _Pane(tester)..computer.codex = true;
      final changed = <(String, String)>[];
      pane.app.openAgentPicker = (machine, agent) =>
          changed.add((machine, agent));
      await pane.open({..._choice(), 'show': 'none'});
      expect(
        pane.line,
        'Every Claude account hit its limit · Work resets 3:45 pm',
      );
      expect(pane.buttons, ['Use Codex', 'Not now']);
      await pane.tap('Use Codex');
      // Today's change of agent, on this one.
      expect(changed, [('studio', 'a1')]);
      expect(pane.computer.switches, isEmpty);
    },
  );

  testWidgets('with no room on Codex there is Not now alone', (tester) async {
    final pane = _Pane(tester);
    pane.app.openAgentPicker = (_, _) {};
    await pane.open({..._choice(), 'show': 'none'});
    expect(pane.buttons, ['Not now']);
  });

  testWidgets('background commands are named before a tap may end them', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice(commands: 2));
    expect(
      pane.line,
      'System default hit its limit (resets 3:45 pm) · 2 background commands will stop',
    );
    await pane.tap('Switch to Work');
    expect(pane.computer.switches.single['mayEnd'], 2);
  });

  testWidgets(
    'where more run by then, the line asks again and keeps the limit',
    (tester) async {
      final pane = _Pane(tester);
      await pane.open(_choice());
      await pane.tap('Switch to Work');
      // Neither has to say where to.
      await pane.frame({'show': 'moving', 'stop': 'stop-1', 'from': 'default'});
      await pane.frame({
        ..._refused('commands', stop: 'stop-1', commands: 1)..remove('to'),
        'resetsAt': _resetsAt(),
      });
      expect(
        pane.shown,
        'System default hit its limit (resets 3:45 pm) · 1 background command will stop | Switch to Work | Not now',
      );
      await pane.tap('Switch to Work');
      expect(pane.computer.switches.last, {
        'agentId': 'a1',
        'stop': 'stop-1',
        'action': 'switch',
        'to': 'work',
        'mayEnd': 1,
      });
    },
  );

  testWidgets(
    'the account it named as it was pressed is sent, not one offered by the release',
    (tester) async {
      final pane = _Pane(tester);
      // Neither can be named, so the button reads the same.
      pane.computer.name = 'ada@example.invalid';
      await pane.open(_choice(to: 'not-listed'));
      final press = await tester.startGesture(
        tester.getCenter(find.text('Switch')),
      );
      await pane.frame(_choice(to: 'not-listed-either'));
      pane.computer.answer = const {'error': 'STALE_OFFER'};
      await press.up();
      await pane.settle();
      expect(pane.computer.switches.single['to'], 'not-listed');
      expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
      await pane.tap('Switch');
      expect(pane.computer.switches.last['to'], 'not-listed-either');
    },
  );

  testWidgets('one that was not made is offered again only with where to', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_refused('draft', stop: 'stop-1')..remove('to'));
    expect(pane.shown, 'Send or clear your text first | Not now');
  });

  testWidgets('a press on Not now is for the limit it was made at', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_refused('busy'));
    final press = await tester.startGesture(
      tester.getCenter(find.text('Not now')),
    );
    await pane.frame(_choice());
    await press.up();
    await pane.settle();
    expect(pane.buttons, ['Switch to Work', 'Not now']);
    expect(pane.computer.switches, isEmpty);
  });

  testWidgets(
    'one that waits for the turn is made now: its turn stops, and the agent rests (#5869)',
    (tester) async {
      final pane = _Pane(tester);
      await pane.open({'show': 'waiting', 'from': 'default', 'to': 'work'});
      await pane.turn('turn_started');
      expect(pane.working, isTrue);
      expect(pane.shown, 'Switches to Work when this turn ends | Now | Cancel');
      // The press is the consent: nothing asks again.
      await pane.tap('Now');
      expect(find.byType(Dialog), findsNothing);
      expect(pane.computer.switches, [
        {'agentId': 'a1', 'action': 'now', 'mayEnd': 0},
      ]);
      await pane.frame({'show': 'moving', 'from': 'default', 'to': 'work'});
      expect(pane.shown, 'Switching to Work…');
      await pane.turn('turn_ended');
      await pane.frame({
        'show': 'moved',
        'from': 'default',
        'to': 'work',
        'stoppedTurn': true,
      });
      // Also as an older computer still sends it: there is nothing to say of it (#6380).
      expect(pane.line, isNull);
      expect(pane.working, isFalse);
      // Harness types nothing for the person after a Now.
      expect(pane.typed, isEmpty);
      expect(pane.computer.switches, hasLength(1));
    },
  );

  testWidgets(
    'Now names the background commands it stops, sends that many, and says what outlived it',
    (tester) async {
      final pane = _Pane(tester);
      await pane.open({
        'show': 'waiting',
        'from': 'default',
        'to': 'work',
        'commands': 1,
      });
      expect(pane.buttons, ['Now · stops 1 command', 'Cancel']);
      await pane.frame({
        'show': 'waiting',
        'from': 'default',
        'to': 'work',
        'commands': 2,
      });
      expect(pane.buttons, ['Now · stops 2 commands', 'Cancel']);
      await pane.tap('Now · stops 2 commands');
      expect(pane.computer.switches.single, {
        'agentId': 'a1',
        'action': 'now',
        'mayEnd': 2,
      });
      await pane.frame({
        'show': 'moved',
        'from': 'default',
        'to': 'work',
        'stoppedTurn': true,
        'commands': 2,
        'survivors': 1,
      });
      expect(pane.shown, "On Work · 1 command didn't stop | Dismiss");
      await pane.tap('Dismiss');
      expect(pane.computer.switches.last, {
        'agentId': 'a1',
        'action': 'dismissLeft',
      });
      await pane.frame(null);
      expect(pane.line, isNull);
    },
  );

  testWidgets(
    "the line of a command that didn't stop goes where an older computer keeps its row, and a pick refused takes no line away",
    (tester) async {
      final pane = _Pane(tester);
      const moved = {
        'show': 'moved',
        'from': 'default',
        'to': 'work',
        'stoppedTurn': true,
        'commands': 1,
        'survivors': 1,
      };
      await pane.open();
      await pane.frame(moved);
      // A Harness from before #6380 knows no dismissLeft. An account picked that is gone by then is no Dismiss.
      pane.computer.answer = const {'error': 'NOT_FOUND'};
      await pane.app.accounts.switchAgent(
        'studio',
        'a1',
        to: const EngineAccount(
          id: 'work',
          engine: AccountEngine.claude,
          isDefault: false,
        ),
      );
      await pane.settle();
      expect(pane.line, "On Work · 1 command didn't stop");
      pane.computer.answer = const {'error': 'INVALID_REQUEST'};
      await pane.tap('Dismiss');
      expect(pane.line, isNull);
      // The same row said again brings nothing back; the next switch has its own.
      await pane.frame(moved);
      expect(pane.line, isNull);
      await pane.frame({'show': 'waiting', 'from': 'work', 'to': 'default'});
      expect(pane.buttons, ['Now', 'Cancel']);
    },
  );

  testWidgets(
    "Now where its commands can't be counted says it stops them, and sends none",
    (tester) async {
      final pane = _Pane(tester);
      await pane.open({
        'show': 'waiting',
        'from': 'default',
        'to': 'work',
        'uncounted': true,
      });
      expect(pane.buttons, ['Now · stops its commands', 'Cancel']);
      await pane.tap('Now · stops its commands');
      expect(pane.computer.switches.single, {
        'agentId': 'a1',
        'action': 'now',
        'mayEnd': 0,
      });
    },
  );

  testWidgets('a Now whose switch is gone says nothing; one refused says so', (
    tester,
  ) async {
    final pane = _Pane(tester);
    const waiting = {'show': 'waiting', 'from': 'default', 'to': 'work'};
    await pane.open(waiting);
    pane.computer.answer = const {'error': 'NOT_FOUND'};
    await pane.tap('Now');
    expect(pane.line, 'Switches to Work when this turn ends');
    // Its computer says what came of it.
    await pane.frame(null);
    expect(pane.line, isNull);
    await pane.frame({...waiting, 'commands': 0});
    pane.computer.answer = const {'error': 'INTERNAL'};
    await pane.tap('Now');
    expect(
      pane.shown,
      "Couldn't switch the account. Try again. | Now | Cancel",
    );
  });

  // Refused for no work, it says what to do: try again, or restart the agent (#5993), which Restart does (#6005).
  testWidgets(
    'a switch refused for no work says what to do, Switch tries again, and Restart restarts the agent',
    (tester) async {
      final pane = _Pane(tester);
      await pane.open(_choice());
      await pane.tap('Switch to Work');
      await pane.frame(_refused('not_ready', stop: 'stop-1'));
      expect(
        pane.shown,
        "Couldn't switch just now. Try again. | Switch to Work | Not now",
      );
      await pane.tap('Switch to Work');
      expect(pane.computer.switches, hasLength(2));
      await pane.frame(_refused('home_unknown', stop: 'stop-1'));
      expect(
        pane.shown,
        "Can't tell which account it's on. Restart the agent. | Restart | Not now",
      );
      // The pane's own restart, and the line goes as Not now's does.
      await pane.tap('Restart');
      expect(pane.computer.others, contains('agent_restart'));
      expect(pane.computer.switches.last['action'], 'dismiss');
    },
  );

  // Refused at no limit, a tap's own switch: Restart cancels it as Not now does (#6005).
  testWidgets('Restart at no limit restarts the agent and cancels its switch', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_refused('home_unknown'));
    await pane.tap('Restart');
    expect(pane.computer.others, contains('agent_restart'));
    expect(pane.computer.switches.single['action'], 'cancel');
  });

  testWidgets('one that waits for the turn can be cancelled', (tester) async {
    final pane = _Pane(tester);
    await pane.open({'show': 'waiting', 'from': 'default', 'to': 'work'});
    expect(pane.line, 'Switches to Work when this turn ends');
    expect(pane.buttons, ['Now', 'Cancel']);
    await pane.tap('Cancel');
    expect(pane.computer.switches, [
      {'agentId': 'a1', 'action': 'cancel'},
    ]);
  });

  // It waits on the person, not on the turn, for as long as the question is open (#6023): the pane's own question says so.
  group('a switch that waits while the agent asks', () {
    const waiting = {'show': 'waiting', 'from': 'default', 'to': 'work'};
    const onTurn = 'Switches to Work when this turn ends | Now | Cancel';
    const onChoice = 'Switches to Work once you answer | Now | Cancel';

    testWidgets('says so as a menu opens, and no more once it is answered', (
      tester,
    ) async {
      final pane = _Pane(tester);
      await pane.open(waiting);
      expect(pane.shown, onTurn);
      await pane.asks(const [
        'Stop and wait for limit to reset',
        "Don't continue automatically",
        'Switch to usage credits',
      ]);
      expect(pane.shown, onChoice);
      await pane.closes();
      expect(pane.shown, onTurn);
      await pane.asks(const ['Yes', 'No']);
      expect(pane.shown, onChoice);
    });

    testWidgets('says so of a permission and of a dialog, open before it', (
      tester,
    ) async {
      final pane = _Pane(tester);
      await pane.asked({
        'requestId': 'q',
        'permission': true,
        'questions': [
          {
            'key': 'Do you want to proceed?',
            'q': 'Do you want to proceed?',
            'options': ['Yes', 'No'],
          },
        ],
      });
      await pane.open(waiting);
      expect(pane.shown, onChoice);
      await pane.closes();
      expect(pane.shown, onTurn);
      await pane.asked(const {
        'requestId': 'q',
        'questions': <Object>[],
        'dialog': 'trust',
        'line': 'Do you trust this folder?',
      });
      expect(pane.shown, onChoice);
    });
  });

  // Trying again never helped an agent that waits on the person (#6023).
  testWidgets('a switch refused as the agent asks says to answer it first', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    await pane.tap('Switch to Work');
    await pane.frame(_refused('asks', stop: 'stop-1'));
    expect(
      pane.shown,
      'The agent is asking you something. Answer it first. | Switch to Work | Not now',
    );
    await pane.tap('Switch to Work');
    expect(pane.computer.switches, hasLength(2));
    // Refused again: until its computer says so, the buttons wait.
    await pane.frame(_refused('asks', stop: 'stop-1'));
    await pane.tap('Not now');
    expect(pane.computer.switches.last['action'], 'dismiss');
  });

  testWidgets('why it was not switched, with what can be done', (tester) async {
    final pane = _Pane(tester);
    pane.app.openAccounts = (_, {signInTo}) {};
    await pane.open();
    for (final (state, line, buttons) in <(_Json, String?, List<String>)>[
      (
        _refused('draft', stop: 'stop-1'),
        'Send or clear your text first',
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('commands', stop: 'stop-1', commands: 1),
        'System default hit its limit · 1 background command will stop',
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('commands', commands: 1),
        '1 background command will stop',
        ['Switch to Work', 'Not now'],
      ),
      // A tap would only be refused again.
      (
        _refused('other_copy'),
        'Work already has another copy of this conversation',
        ['Not now'],
      ),
      (
        _refused('other_copy', stop: 'stop-1'),
        'Work already has another copy of this conversation',
        ['Not now'],
      ),
      (
        _refused('history_apart'),
        'Work keeps its history on another disk. Still on System default.',
        ['Not now'],
      ),
      (
        _refused('two_panes'),
        'This conversation is open somewhere else. Close it first.',
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('busy'),
        "The agent is still working. Try when it's done.",
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('not_ready'),
        "Couldn't switch just now. Try again.",
        ['Switch to Work', 'Not now'],
      ),
      // Another try won't tell which account it is on.
      (
        _refused('home_unknown'),
        "Can't tell which account it's on. Restart the agent.",
        ['Restart', 'Not now'],
      ),
      (
        _refused('disk'),
        'Not enough disk space to switch',
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('went_back', stop: 'stop-1'),
        'Work did not start. Still on System default.',
        ['Switch to Work', 'Not now'],
      ),
      (
        _refused('no_room', stop: 'stop-1'),
        'Work hit its limit · Still on System default',
        ['Not now'],
      ),
      (
        _refused('no_room'),
        'Work hit its limit · Still on System default',
        ['Not now'],
      ),
      (_refused('paused', stop: 'stop-1'), 'Work is paused', ['Not now']),
      (
        _refused('lab_refused', stop: 'stop-1'),
        "Claude Code can't continue this conversation on Work",
        ['Go back to System default'],
      ),
      // Back where it was already: nothing to go back to (#5900).
      (
        {..._refused('lab_refused', stop: 'stop-1'), 'back': true},
        "Claude Code can't continue this conversation on Work. Still on System default.",
        ['Not now'],
      ),
      (
        _refused('signed_out', stop: 'stop-1'),
        'Sign in to Work on Mac Studio',
        ['Sign in', 'Not now'],
      ),
      // Its login there no longer works (#6030): as one signed out.
      (
        _refused('login_expired', stop: 'stop-1'),
        'Sign in to Work on Mac Studio',
        ['Sign in', 'Not now'],
      ),
      (
        _refused('unsure'),
        "Couldn't switch to Work. Check the agent.",
        ['Not now'],
      ),
      (
        _refused('unsure', stop: 'stop-1'),
        "Couldn't switch to Work. Check the agent.",
        ['Not now'],
      ),
      (
        {..._refused('unsure'), 'show': 'moved'},
        'Switched to Work. Check that it went on.',
        [],
      ),
      // The pane says itself that an agent is stopped.
      (_refused('stopped'), null, []),
      ({'show': 'postponed'}, null, []),
      // A reason only a newer Harness has is still said (#5993).
      (
        _refused('full_moon'),
        "Couldn't switch. Try again.",
        ['Switch to Work', 'Not now'],
      ),
    ]) {
      await pane.frame(state);
      expect(pane.shown, [line, ...buttons].join(' | '), reason: '$state');
    }
    // The line is read: of one at no limit, and of a stop.
    for (final (state, sent) in [
      (_refused('busy'), {'agentId': 'a1', 'action': 'cancel'}),
      (
        _refused('unsure', stop: 'stop-1'),
        {'agentId': 'a1', 'stop': 'stop-1', 'action': 'dismiss'},
      ),
    ]) {
      await pane.frame(state);
      await pane.tap('Not now');
      expect(pane.computer.switches.last, sent);
    }
  });

  testWidgets(
    'one that has to be signed in to opens its computer\'s accounts',
    (tester) async {
      final pane = _Pane(tester, on: 'book');
      final opened = <String>[];
      pane.app.openAccounts = (computer, {signInTo}) => opened.add(computer);
      await pane.open(_choice(why: 'signed_out', to: null));
      expect(
        pane.line,
        'System default hit its limit (resets 3:45 pm) · Sign in to Work on Ada’s MacBook',
      );
      expect(pane.buttons, ['Sign in', 'Not now']);
      await pane.tap('Sign in');
      expect(opened, ['book']);
    },
  );

  // Its first turn there was refused as that login could not be renewed (#6030): the daemon lists the account signed out.
  testWidgets(
    'one whose login there no longer works opens its computer\'s accounts to sign in',
    (tester) async {
      final pane = _Pane(tester, on: 'book');
      final opened = <String>[];
      pane.app.openAccounts = (computer, {signInTo}) => opened.add(computer);
      await pane.open(_refused('login_expired', stop: 'stop-1'));
      expect(pane.line, 'Sign in to Work on Ada’s MacBook');
      expect(pane.buttons, ['Sign in', 'Not now']);
      await pane.tap('Sign in');
      expect(opened, ['book']);
      expect(pane.computer.switches, isEmpty);
    },
  );

  testWidgets('a tap that was refused says so in place, with its buttons', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    pane.computer.answer = const {'error': 'INTERNAL'};
    await pane.tap('Switch to Work');
    expect(pane.line, "Couldn't switch the account. Try again.");
    expect(pane.buttons, ['Switch to Work', 'Not now']);
    pane.computer.answer = const {'ok': true};
    await pane.tap('Switch to Work');
    expect(pane.computer.switches, hasLength(2));
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
  });

  testWidgets('its pane is told of another height, also when no frame came', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.frame(_choice());
    var resized = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              AccountNote(
                notifier: pane.app,
                machine: pane.app.stateOf('studio')!,
                agent: pane.app.stateOf('studio')!.agents.single,
                onResized: () => resized++,
              ),
            ],
          ),
        ),
      ),
    );
    await pane.settle();
    expect(resized, 0);
    pane.computer.answer = const {'error': 'STALE_STOP'};
    await pane.tap('Not now');
    expect((pane.line, resized), (null, 1));
  });

  testWidgets('a limit that is over elsewhere leaves no line behind', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    pane.computer.answer = const {'error': 'STALE_STOP'};
    await pane.tap('Not now');
    expect(pane.line, isNull);
  });

  testWidgets('an agent on another computer has the same, and asks that one', (
    tester,
  ) async {
    final pane = _Pane(tester, on: 'book');
    await pane.open(_choice());
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
    await pane.tap('Switch to Work');
    expect(pane.computer.switches, hasLength(1));
    pane.app.connectionStatusForTest('book', ConnectionStatus.disconnected);
    await pane.frame({..._choice(), 'stop': 'stop-2'});
    await pane.tap('Not now');
    expect(pane.line, "Ada’s MacBook is offline.");
    expect(pane.computer.switches, hasLength(1));
    // The drop outlasts the hold: the computer is called offline, and the line stays.
    await tester.pump(AppNotifier.reachHold);
    expect(pane.app.machineStates['book']!.nodeOnline, isFalse);
    expect(pane.line, "Ada’s MacBook is offline.");
  });

  testWidgets(
    'a Codex agent at its limit switches to the next account as Claude Code\'s does, here and elsewhere',
    (tester) async {
      const limit = 'System default hit its limit (resets 3:45 pm)';
      for (final on in ['studio', 'book']) {
        for (final (engine, name, short) in [
          ('codex', 'Codex', 'Codex'),
          ('claude', 'Claude Code', 'Claude'),
        ]) {
          final pane = _Pane(tester, on: on)..computer.engine = engine;
          await pane.open(_choice());
          expect(pane.shown, '$limit | Switch to Work | Not now');
          await pane.tap('Switch to Work');
          expect(pane.computer.switches, [
            {
              'agentId': 'a1',
              'stop': 'stop-1',
              'action': 'switch',
              'to': 'work',
            },
          ], reason: engine);
          for (final (state, shown) in [
            (
              _choice(commands: 2),
              '$limit · 2 background commands will stop | Switch to Work | Not now',
            ),
            (
              {..._choice(), 'show': 'none'},
              'Every $short account hit its limit · Work resets 3:45 pm | Not now',
            ),
            (
              {'show': 'moving', 'from': 'default', 'to': 'work'},
              'Switching to Work…',
            ),
            (
              _refused('lab_refused'),
              "$name can't continue this conversation on Work | Go back to System default",
            ),
            (
              {'show': 'waiting', 'from': 'default', 'to': 'work'},
              'Switches to Work when this turn ends | Now | Cancel',
            ),
          ]) {
            await pane.frame(state);
            expect(pane.shown, shown, reason: engine);
          }
          await pane.tap('Now');
          expect(pane.computer.switches.last, {
            'agentId': 'a1',
            'action': 'now',
            'mayEnd': 0,
          }, reason: engine);
        }
      }
    },
  );

  // Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at and no way back
  // (#5982): a computer whose list doesn't say its agents switch is offered none, as before #5900.
  testWidgets(
    'a Codex agent on a Harness that doesn\'t say it switches is offered no switch, here and elsewhere',
    (tester) async {
      const limit = 'System default hit its limit (resets 3:45 pm)';
      for (final on in ['studio', 'book']) {
        for (final (engine, offered) in [('codex', false), ('claude', true)]) {
          final pane = _Pane(tester, on: on)
            ..computer.engine = engine
            ..computer.switchesAgents = false;
          pane.app.openAccounts = (_, {signInTo}) {};
          await pane.open(_choice());
          expect(pane.line, limit);
          expect(pane.buttons, [if (offered) 'Switch to Work', 'Not now']);
          if (offered) continue;
          for (final (state, shown) in [
            (_choice(commands: 2), '$limit | Not now'),
            (_choice(why: 'signed_out'), '$limit | Not now'),
            (
              {..._choice(), 'show': 'none'},
              'Every Codex account hit its limit · Work resets 3:45 pm | Not now',
            ),
            (
              {'show': 'waiting', 'from': 'default', 'to': 'work'},
              'Switches to Work when this turn ends | Cancel',
            ),
            (
              {'show': 'moving', 'from': 'default', 'to': 'work'},
              'Switching to Work…',
            ),
            (
              _refused('draft', stop: 'stop-1'),
              'Send or clear your text first | Not now',
            ),
            (
              _refused('signed_out'),
              'Sign in to Work on ${on == 'studio' ? 'Mac Studio' : 'Ada’s MacBook'} | Not now',
            ),
            (
              _refused('lab_refused'),
              "Codex can't continue this conversation on Work | Go back to System default",
            ),
          ]) {
            await pane.frame(state);
            expect(pane.shown, shown);
          }
          await pane.frame(_choice());
          await pane.tap('Not now');
          expect(pane.computer.switches.single['action'], 'dismiss');
        }
      }
    },
  );

  testWidgets('someone else\'s agent says nothing of its account', (
    tester,
  ) async {
    final pane = _Pane(
      tester,
      on: 'theirs',
      machine: const Machine(
        machineId: 'theirs',
        name: 'Box',
        authMode: MachineAuthMode.remote,
        status: 'online',
        machineShare: MachineShare(
          ownerName: 'Grace',
          ownerEmail: 'grace@example.invalid',
          via: 'email',
          added: true,
        ),
      ),
    );
    await pane.open();
    for (final (state, line) in [
      (_choice(), null),
      (_choice(to: null), null),
      ({..._choice(), 'show': 'none'}, null),
      ({'show': 'waiting', 'to': 'work'}, null),
      ({'show': 'moving', 'to': 'work'}, null),
      (_refused('draft'), null),
      (
        {'show': 'moved', 'stop': 'stop-1', 'from': 'default', 'to': 'work'},
        null,
      ),
      ({..._refused('unsure'), 'show': 'moved'}, null),
      (null, null),
    ]) {
      await pane.frame(state);
      expect(pane.shown, '$line', reason: '$state');
    }
    expect(pane.computer.asked, isEmpty);
  });

  testWidgets('VoiceOver reads the line once, and then each button by name', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final pane = _Pane(tester);
    await pane.open(_choice());
    const line = 'System default hit its limit (resets 3:45 pm)';
    final said = <String>[];
    void read(SemanticsNode node) {
      final data = node.getSemanticsData();
      said.addAll([data.label, data.tooltip].where((each) => each.isNotEmpty));
      node.visitChildren((child) {
        read(child);
        return true;
      });
    }

    read(tester.getSemantics(pane.note));
    expect(said, [line, 'Switch to Work', 'Not now']);
    for (final label in ['Switch to Work', 'Not now']) {
      expect(
        tester.getSemantics(find.widgetWithText(TextButton, label)),
        isSemantics(label: label, isButton: true, hasTapAction: true),
      );
    }
    semantics.dispose();
  });

  testWidgets('the keyboard reaches each button', (tester) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    for (final (label, key, action) in [
      ('Switch to Work', LogicalKeyboardKey.enter, 'switch'),
      ('Not now', LogicalKeyboardKey.space, 'dismiss'),
    ]) {
      Focus.of(tester.element(find.text(label))).requestFocus();
      await tester.pump();
      await tester.sendKeyEvent(key);
      await pane.settle();
      expect(pane.computer.switches.last['action'], action);
      await pane.frame(null);
      await pane.frame(_choice());
    }
  });

  testWidgets(
    'in a narrow pane, at the largest text, with long names, all of it is there',
    (tester) async {
      const long = 'The account of the whole engineering team in the north';
      for (final (width, scale) in const [(300.0, 1.0), (300.0, 1.5)]) {
        final pane = _Pane(tester, width: width, textScale: scale)
          ..computer.name = long
          ..computer.codex = true;
        pane.app.openAgentPicker = (_, _) {};
        await pane.open(_choice(commands: 2));
        final full = tester.getRect(pane.note);
        expect(full.width, lessThanOrEqualTo(width));
        for (final label in ['Switch to $long', 'Not now']) {
          final button = tester.getRect(find.widgetWithText(TextButton, label));
          expect(full.contains(button.topLeft), isTrue, reason: label);
          expect(full.bottom, greaterThanOrEqualTo(button.bottom));
          expect(full.right, greaterThanOrEqualTo(button.right));
        }
        // Its terminal has what the note leaves, and gets it back.
        final before = pane.rows.last;
        await pane.frame({..._choice(), 'show': 'none'});
        expect(pane.buttons, ['Use Codex', 'Not now']);
        await pane.frame(null);
        expect(pane.line, isNull);
        expect(pane.rows.last, greaterThan(before));
      }
      expect(tester.takeException(), isNull);
    },
  );
}
