/// What the pane of an agent at its usage limit says, and the person's answer there (#5661): its line and its buttons,
/// from the frames its computer sends.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_note.dart';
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
  _Json answer = const {'ok': true};
  bool codex = false;
  String name = 'Work';

  /// Holds what its accounts are called, when set.
  Completer<void>? reading;

  /// Whose accounts it has.
  String engine = 'claude';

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
    if (!type.startsWith('accounts_')) return const {};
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
              return true;
            },
            sendBinary: (_) async => true,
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

  testWidgets('a limit with a switch: its line, Switch and Wait', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
    expect(pane.buttons, ['Switch to Work', 'Wait']);
    await pane.tap('Switch to Work');
    expect(pane.computer.switches, [
      {'agentId': 'a1', 'stop': 'stop-1', 'action': 'switch'},
    ]);
    // Until the agent says what came of it nothing more can be tapped.
    await pane.tap('Wait');
    expect(pane.computer.switches, hasLength(1));
    await pane.frame({'show': 'moving', 'stop': 'stop-1', 'from': 'default'});
    expect(pane.shown, 'Switching to Work…');
    await pane.frame({
      'show': 'moved',
      'stop': 'stop-1',
      'from': 'default',
      'to': 'work',
    });
    expect(
      pane.line,
      'Switched from System default (limit) to Work · same conversation',
    );
    expect(pane.buttons, isEmpty);
    // The next turn: its computer says no more of it.
    await pane.frame(null);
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
    expect(pane.buttons, ['Wait']);
    reading.complete();
    await pane.settle();
    expect(pane.line, 'System default hit its limit (resets 3:45 pm)');
    expect(pane.buttons, ['Switch to Work', 'Wait']);
  });

  testWidgets(
    'one that its computer names by an email alone is offered without a name',
    (tester) async {
      final pane = _Pane(tester);
      pane.computer.name = 'ada@example.invalid';
      await pane.open(_choice(to: 'not-listed'));
      expect(pane.buttons, ['Switch', 'Wait']);
      expect(find.textContaining('@'), findsNothing);
      await pane.tap('Switch');
      expect(pane.computer.switches, hasLength(1));
    },
  );

  testWidgets('Wait is sent, and the line goes with the frame', (tester) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    await pane.tap('Wait');
    expect(pane.computer.switches.single['action'], 'wait');
    expect(pane.line, isNotNull);
    await pane.frame(null);
    expect(pane.line, isNull);
  });

  for (final (engine, name) in [
    ('claude', 'Claude Code'),
    ('codex', 'Codex'),
  ]) {
    testWidgets(
      'a $name limit with no other account: its line and Wait alone',
      (tester) async {
        final pane = _Pane(tester)..computer.engine = engine;
        // What its accounts are called is nothing to wait for.
        pane.computer.reading = Completer();
        pane.app.openAgentPicker = (_, _) {};
        await pane.open(_choice(to: null));
        final line = '$name hit its limit (resets 3:45 pm)';
        expect(pane.shown, '$line | Wait');
        pane.computer.reading!.complete();
        await pane.settle();
        expect(pane.shown, '$line | Wait');
        await pane.tap('Wait');
        expect(pane.computer.switches, [
          {'agentId': 'a1', 'stop': 'stop-1', 'action': 'wait'},
        ]);
        await pane.frame(null);
        expect(pane.line, isNull);
      },
    );
  }

  testWidgets('every account at its limit: Wait, and Codex where it has room', (
    tester,
  ) async {
    final pane = _Pane(tester)..computer.codex = true;
    final changed = <(String, String)>[];
    pane.app.openAgentPicker = (machine, agent) =>
        changed.add((machine, agent));
    await pane.open({..._choice(), 'show': 'none'});
    expect(
      pane.line,
      'Every Claude Code account is at its limit · first reset 3:45 pm (Work)',
    );
    expect(pane.buttons, ['Wait', 'Use Codex']);
    await pane.tap('Use Codex');
    // Today's change of agent, on this one.
    expect(changed, [('studio', 'a1')]);
    expect(pane.computer.switches, isEmpty);
  });

  testWidgets('with no room on Codex there is Wait alone', (tester) async {
    final pane = _Pane(tester);
    pane.app.openAgentPicker = (_, _) {};
    await pane.open({..._choice(), 'show': 'none'});
    expect(pane.buttons, ['Wait']);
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
    expect(pane.computer.switches.single['mayEnd'], true);
  });

  testWidgets('one that waits for the turn can be cancelled', (tester) async {
    final pane = _Pane(tester);
    await pane.open({'show': 'waiting', 'from': 'default', 'to': 'work'});
    expect(pane.line, 'Switches to Work when this turn ends');
    expect(pane.buttons, ['Cancel']);
    await pane.tap('Cancel');
    expect(pane.computer.switches, [
      {'agentId': 'a1', 'action': 'cancel'},
    ]);
  });

  testWidgets('why it was not switched, with what can be done', (tester) async {
    final pane = _Pane(tester);
    pane.app.openAccounts = (_, {signInTo}) {};
    await pane.open();
    for (final (state, line, buttons) in <(_Json, String?, List<String>)>[
      (
        _refused('draft', stop: 'stop-1'),
        'Send or clear your text first',
        ['Switch to Work', 'Wait'],
      ),
      (
        _refused('commands', stop: 'stop-1', commands: 1),
        '1 background command will stop',
        ['Switch to Work', 'Wait'],
      ),
      (
        _refused('other_copy'),
        'Work already has another copy of this conversation',
        ['Switch to Work', 'Dismiss'],
      ),
      (
        _refused('two_panes'),
        'This conversation is open in another pane. Close it first.',
        ['Switch to Work', 'Dismiss'],
      ),
      (
        _refused('busy'),
        'Still working. Try again.',
        ['Switch to Work', 'Dismiss'],
      ),
      (
        _refused('disk'),
        'Not enough disk space to switch',
        ['Switch to Work', 'Dismiss'],
      ),
      (
        _refused('went_back', stop: 'stop-1'),
        'Work did not start. Still on System default.',
        ['Switch to Work', 'Wait'],
      ),
      (_refused('no_room', stop: 'stop-1'), 'Work is at its limit', ['Wait']),
      (_refused('no_room'), 'Work is at its limit', ['Dismiss']),
      (
        _refused('lab_refused', stop: 'stop-1'),
        "Claude Code can't continue this conversation on Work",
        ['Go back to System default'],
      ),
      (
        _refused('signed_out', stop: 'stop-1'),
        'Sign in to Work on Mac Studio',
        ['Sign in', 'Wait'],
      ),
      (
        _refused('unsure'),
        "Couldn't switch to Work. Check the agent.",
        ['Dismiss'],
      ),
      (
        _refused('unsure', stop: 'stop-1'),
        "Couldn't switch to Work. Check the agent.",
        ['Dismiss'],
      ),
      (
        {..._refused('unsure'), 'show': 'moved'},
        'Switched to Work. Check that it went on.',
        [],
      ),
      // The pane says itself that an agent is stopped.
      (_refused('stopped'), null, []),
      ({'show': 'postponed'}, null, []),
      ({'show': 'refused', 'why': 'full_moon'}, null, []),
    ]) {
      await pane.frame(state);
      expect(pane.shown, [line, ...buttons].join(' | '), reason: '$state');
    }
    // The line is read: of one at no limit, and of a stop.
    for (final (state, sent) in [
      (_refused('busy'), {'agentId': 'a1', 'action': 'cancel'}),
      (
        _refused('unsure', stop: 'stop-1'),
        {'agentId': 'a1', 'stop': 'stop-1', 'action': 'wait'},
      ),
    ]) {
      await pane.frame(state);
      await pane.tap('Dismiss');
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
      expect(pane.buttons, ['Sign in', 'Wait']);
      await pane.tap('Sign in');
      expect(opened, ['book']);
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
    expect(pane.buttons, ['Switch to Work', 'Wait']);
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
    await pane.tap('Wait');
    expect((pane.line, resized), (null, 1));
  });

  testWidgets('a limit that is over elsewhere leaves no line behind', (
    tester,
  ) async {
    final pane = _Pane(tester);
    await pane.open(_choice());
    pane.computer.answer = const {'error': 'STALE_STOP'};
    await pane.tap('Wait');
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
    await pane.tap('Wait');
    expect(pane.line, "Ada’s MacBook isn't reachable.");
    expect(pane.computer.switches, hasLength(1));
  });

  testWidgets(
    'a Codex agent is offered no switch, here and elsewhere, and says the rest as it is',
    (tester) async {
      const limit = 'System default hit its limit (resets 3:45 pm)';
      for (final on in ['studio', 'book']) {
        for (final (engine, offered) in [('codex', false), ('claude', true)]) {
          final pane = _Pane(tester, on: on)..computer.engine = engine;
          pane.app.openAccounts = (_, {signInTo}) {};
          await pane.open(_choice());
          expect(pane.line, limit);
          expect(pane.buttons, [if (offered) 'Switch to Work', 'Wait']);
          if (offered) continue;
          for (final (state, shown) in [
            (_choice(commands: 2), '$limit | Wait'),
            (_choice(why: 'signed_out'), '$limit | Wait'),
            (
              {..._choice(), 'show': 'none'},
              'Every Codex account is at its limit · first reset 3:45 pm (Work) | Wait',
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
              {'show': 'moved', 'from': 'default', 'to': 'work'},
              'Switched from System default to Work · same conversation',
            ),
            (
              _refused('draft', stop: 'stop-1'),
              'Send or clear your text first | Wait',
            ),
            (
              _refused('signed_out'),
              'Sign in to Work on ${on == 'studio' ? 'Mac Studio' : 'Ada’s MacBook'} | Dismiss',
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
          await pane.tap('Wait');
          expect(pane.computer.switches.single['action'], 'wait');
        }
      }
    },
  );

  testWidgets('someone else\'s agent says that it was switched, and no more', (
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
        'Switched accounts',
      ),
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
    expect(said, [line, 'Switch to Work', 'Wait']);
    for (final label in ['Switch to Work', 'Wait']) {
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
      ('Wait', LogicalKeyboardKey.space, 'wait'),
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
        for (final label in ['Switch to $long', 'Wait']) {
          final button = tester.getRect(find.widgetWithText(TextButton, label));
          expect(full.contains(button.topLeft), isTrue, reason: label);
          expect(full.bottom, greaterThanOrEqualTo(button.bottom));
          expect(full.right, greaterThanOrEqualTo(button.right));
        }
        // Its terminal has what the note leaves, and gets it back.
        final before = pane.rows.last;
        await pane.frame({..._choice(), 'show': 'none'});
        expect(pane.buttons, ['Wait', 'Use Codex']);
        await pane.frame(null);
        expect(pane.line, isNull);
        expect(pane.rows.last, greaterThan(before));
      }
      expect(tester.takeException(), isNull);
    },
  );
}
