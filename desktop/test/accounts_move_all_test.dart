/// Settings ▸ Agents ▸ Accounts: `Use` for the running agents too, New only or Move all (#5820), clicked through as a person
/// does, over a computer that answers as the accounts service does (cli/src/services/accounts.ts: each row's `agents`, the
/// engine's `moving`, `accounts_update {action: 'use', move, moveId}` and `{action: 'stop'}`).
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/settings_body.dart';
import 'package:harness/settings/settings_section.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Json = Map<String, dynamic>;

const _here = 'Mac Studio', _there = 'MacBook Pro';
const _line =
    "3 agents are running on other accounts. Moving them keeps their conversations, but uses some of Work's quota.";

/// One computer's accounts service: System default, with [running] agents on it, and Work, with none.
class _Daemon extends WsConn {
  _Daemon(
    String id, {
    this.counts = true,
    this.running = 3,
    this.limited,
    this.spent = false,
    this.engine = 'claude',
    this.switches = true,
  }) : super(
         wsBaseUrl: 'ws://fixture.invalid',
         autonomousEnv: 'test',
         machineId: id,
         accessTokenProvider: (_, _) async => '',
         onAuthFailure: (_) {},
         onEvent: (_) {},
         onStatus: (_) {},
       );

  /// Whether it names the agents on each account: an older Harness doesn't.
  final bool counts;

  /// The engine whose accounts these are: the other has none.
  final String engine;

  /// Whether its list says its agents switch (#5982): a Harness from before Codex's switch, as 0.7.85, doesn't.
  final bool switches;
  final int running;

  /// Until when Work is at its limit.
  final DateTime? limited;

  /// Whether that is its 5-hour window spent, which no agent has stopped at yet, rather than its computer's record of one
  /// that did (#6267).
  final bool spent;
  String inUse = 'default';

  /// Its Move all, as `moving` says it.
  _Json? moving;
  final updates = <_Json>[];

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
    if (type == 'accounts_update') {
      updates.add(payload);
      switch (payload['action']) {
        case 'stop':
          this.moving = {...?this.moving, 'left': 0};
        case 'use':
          inUse = payload['id'] as String;
        case 'move':
          this.moving = {
            'moveId': payload['moveId'],
            'to': payload['id'],
            'left': running,
            'moved': <String>[],
            'stayed': <Object?>[],
          };
      }
    }
    final moving = this.moving;
    if (type == 'accounts_list' && payload['left'] == true) {
      return {
        'engines': [
          {'engine': engine, 'left': moving?['left'] ?? 0, 'moving': ?moving},
          {'engine': engine == 'claude' ? 'codex' : 'claude', 'left': 0},
        ],
      };
    }
    return {
      'engines': [
        {
          'engine': engine,
          if (switches) 'switchesAgents': true,
          'newAgents': inUse,
          'left': moving?['left'] ?? 0,
          'moving': ?moving,
          'accounts': [
            for (final (id, name, number) in const [
              ('default', null, null),
              ('work', 'Work', 1),
            ])
              {
                'id': id,
                'key': id,
                'name': name,
                'number': number,
                'email': '$id@example.invalid',
                'state': 'in',
                'inUse': id == inUse,
                'usage': [
                  if (id == 'work' && spent && limited != null)
                    {
                      'window': 'five_hour',
                      'usedPercent': 100,
                      'resetsAt': limited!.millisecondsSinceEpoch,
                      'at': DateTime.now().millisecondsSinceEpoch,
                    },
                ],
                if (id == 'work' && !spent && limited != null)
                  'limitedUntil': limited!.millisecondsSinceEpoch,
                if (counts)
                  'agents': [
                    if (id == 'default')
                      for (var i = 1; i <= running; i++) 'a$i',
                  ],
              },
          ],
        },
      ],
    };
  }
}

class _Fixture {
  _Fixture(
    this.tester, {
    bool here = true,
    bool counts = true,
    int running = 3,
    DateTime? limited,
    bool spent = false,
    this.engine = 'claude',
    bool switches = true,
  }) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => _daemon ??= _Daemon(
        id,
        counts: counts,
        running: running,
        limited: limited,
        spent: spent,
        engine: engine,
        switches: switches,
      ),
    );
    addTearDown(app.dispose);
    final machine = Machine(
      machineId: 'm',
      name: here ? _here : _there,
      authMode: MachineAuthMode.remote,
      status: 'online',
    );
    app.machines.add(machine);
    state = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = here
      ..connectionStatus = ConnectionStatus.connected
      ..agents = [
        Agent(id: 'a1', name: 'Fix the login', engine: engine),
        Agent(id: 'a2', name: 'Write the docs', engine: engine),
        Agent(id: 'a3', name: 'Tidy the tests', engine: engine),
      ];
    app.machineStates['m'] = state;
  }

  late final MachineState state;
  final WidgetTester tester;

  /// Whose accounts and agents these are.
  final String engine;
  late final AppNotifier app;
  _Daemon? _daemon;

  /// The one computer's daemon, however many times it is connected to.
  _Daemon get daemon => _daemon!;

  Future<void> show() async {
    app.currentUser = const CurrentUserProfile(
      id: 'u1',
      email: 'ada@example.invalid',
    );
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1100, 900);
    addTearDown(tester.view.reset);
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        builder: (context, child) => grid.BrightnessScope(child: child!),
        home: Scaffold(
          body: SettingsBody(section: SettingsSection.accounts, notifier: app),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  /// Work's ⋯, then [item].
  Future<void> menu(String item) async {
    await tester.tap(find.byTooltip('More for Work'));
    await tester.pumpAndSettle();
    await tester.tap(find.text(item));
    await tester.pumpAndSettle();
  }

  Future<void> use() => menu('Use');

  Future<void> press(String button) async {
    await tester.tap(_button(button));
    await tester.pumpAndSettle();
  }

  /// The agents' accounts changed there, as a frame says: the windows ask how the move goes.
  Future<void> moved(_Json moving) async {
    daemon.moving = {...daemon.moving!, ...moving};
    await app.handleEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': 'a1',
          'name': 'Fix the login',
          'engine': engine,
          'terminal': {'available': true},
          'accountState': {'show': 'moving', 'from': 'default', 'to': 'work'},
        },
      },
    });
    await tester.pumpAndSettle();
  }

  /// What was asked of the computer, without the move's id, which is new each time.
  List<_Json> get asked => [
    for (final each in daemon.updates) {...each}..remove('moveId'),
  ];
}

/// The button that says [label], of whichever kind.
Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
);

const _use = {'engine': 'claude', 'action': 'use', 'id': 'work'};
const _move = {'engine': 'claude', 'action': 'move', 'id': 'work'};

void main() {
  for (final here in [true, false]) {
    final computer = here ? _here : _there;
    group(here ? 'this computer' : 'another computer', () {
      testWidgets(
        'Use asks first, naming the account, the computer and the count',
        (tester) async {
          final f = _Fixture(tester, here: here);
          await f.show();
          await f.use();
          expect(find.text('Use Work on $computer'), findsOneWidget);
          expect(find.text(_line), findsOneWidget);
          for (final button in ['Cancel', 'New only', 'Move all']) {
            expect(_button(button), findsOneWidget);
          }
          expect(f.asked, isEmpty);
        },
      );

      testWidgets('Cancel, Esc: nothing changes', (tester) async {
        final f = _Fixture(tester, here: here);
        await f.show();
        await f.use();
        await f.press('Cancel');
        await f.use();
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        expect(find.text('Use Work on $computer'), findsNothing);
        expect(f.asked, isEmpty);
      });

      testWidgets('New only: Use as before', (tester) async {
        final f = _Fixture(tester, here: here);
        await f.show();
        await f.use();
        await f.press('New only');
        expect(f.asked, [_use]);
        expect(find.textContaining('left'), findsNothing);
      });

      testWidgets('Return is New only: a move is not taken back for free', (
        tester,
      ) async {
        final f = _Fixture(tester, here: here);
        await f.show();
        await f.use();
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pumpAndSettle();
        expect(f.asked, [_use]);
      });

      testWidgets(
        'Move all: Use, then the move; Moving · 3 left with Stop under the account, then what it came to',
        (tester) async {
          final f = _Fixture(tester, here: here);
          await f.show();
          await f.use();
          await f.press('Move all');
          expect(f.asked, [_use, _move]);
          expect(
            f.daemon.updates.last['moveId'],
            isA<String>().having(
              (id) => id.length,
              'length',
              inInclusiveRange(1, 64),
            ),
          );
          expect(find.text('Moving · 3 left'), findsOneWidget);
          expect(_button('Stop'), findsOneWidget);
          await f.moved({
            'left': 0,
            'moved': ['a2', 'a3'],
            'stayed': [
              {'agentId': 'a1', 'why': 'draft'},
            ],
          });
          expect(find.text('Moving · 3 left'), findsNothing);
          expect(find.text('2 moved · 1 stayed'), findsOneWidget);
          expect(find.byTooltip('Fix the login: Unsent text'), findsOneWidget);
        },
      );

      // Codex agents move as Claude Code's, to a Codex account (#5900): the same words, and each that stayed as its line says it.
      testWidgets(
        'a Codex Move all: the same count, and each Codex agent that stayed in Codex\'s words',
        (tester) async {
          final f = _Fixture(tester, here: here, engine: 'codex');
          await f.show();
          await f.use();
          expect(find.text(_line), findsOneWidget);
          await f.press('Move all');
          expect(f.asked, [
            {..._use, 'engine': 'codex'},
            {..._move, 'engine': 'codex'},
          ]);
          await f.moved({
            'left': 0,
            'moved': <String>[],
            'stayed': [
              {'agentId': 'a1', 'why': 'lab_refused', 'from': 'default'},
              {'agentId': 'a2', 'why': 'lab_refused'},
              {'agentId': 'a3', 'why': 'two_panes'},
            ],
          });
          expect(find.text('0 moved · 3 stayed'), findsOneWidget);
          expect(
            find.byTooltip(
              "Fix the login: Codex can't continue this conversation on Work. Still on System default.\n"
              "Write the docs: Codex can't continue this conversation on Work\n"
              'Tidy the tests: Open in two places',
            ),
            findsOneWidget,
          );
        },
      );

      // Harness 0.7.85 names no Codex agent on an account, and its Move all moves none; one that named them would still
      // copy their conversations (#5982). Its Codex Use asks nothing, as before #5900.
      testWidgets(
        'a Codex Move all on a Harness that doesn\'t say its agents switch: Use as before, and no Move all',
        (tester) async {
          final f = _Fixture(
            tester,
            here: here,
            engine: 'codex',
            switches: false,
          );
          await f.show();
          await tester.tap(find.byTooltip('More for Work'));
          await tester.pumpAndSettle();
          expect(find.text('Move all agents here'), findsNothing);
          await tester.tap(find.text('Use'));
          await tester.pumpAndSettle();
          expect(find.text(_line), findsNothing);
          expect(f.asked, [
            {..._use, 'engine': 'codex'},
          ]);
        },
      );

      testWidgets('Stop: what has not begun stays', (tester) async {
        final f = _Fixture(tester, here: here);
        await f.show();
        await f.use();
        await f.press('Move all');
        await f.press('Stop');
        expect(f.asked.last, {'engine': 'claude', 'action': 'stop'});
        await f.moved({
          'left': 0,
          'moved': ['a1'],
        });
        expect(find.text('1 moved · 0 stayed'), findsOneWidget);
      });

      testWidgets(
        'the account at its limit midway: the rest stay, and say so',
        (tester) async {
          final f = _Fixture(tester, here: here);
          await f.show();
          await f.use();
          await f.press('Move all');
          await f.moved({
            'left': 0,
            'moved': ['a1'],
            'stayed': [
              {'agentId': 'a2', 'why': 'no_room'},
              {'agentId': 'a3', 'why': 'some_newer_reason'},
            ],
          });
          expect(find.text('1 moved · 2 stayed'), findsOneWidget);
          expect(
            find.byTooltip(
              "Write the docs: Work hit its limit\nTidy the tests: Couldn't switch",
            ),
            findsOneWidget,
          );
        },
      );

      testWidgets('Move all agents here, with some working: When idle or Now', (
        tester,
      ) async {
        final f = _Fixture(tester, here: here);
        f.state.processingAgentIds.addAll(['a1', 'a3']);
        await f.show();
        await f.menu('Move all agents here');
        expect(find.text('Move 3 agents to Work?'), findsOneWidget);
        expect(
          find.text(
            '2 are working. Background commands stop; each agent is told to start them again.',
          ),
          findsOneWidget,
        );
        for (final button in ['Cancel', 'When idle', 'Now']) {
          expect(_button(button), findsOneWidget);
        }
        await f.press('Now');
        expect(f.asked, [
          {..._move, 'now': true, 'stopsWork': true},
        ]);
        expect(find.text('Moving · 3 left'), findsOneWidget);
        await f.menu('Move all agents here');
        await f.press('When idle');
        expect(f.asked.last, _move);
      });

      testWidgets(
        'Move all agents here, with none working: Move; Return cancels',
        (tester) async {
          final f = _Fixture(tester, here: here);
          await f.show();
          await f.menu('Move all agents here');
          expect(
            find.text(
              'Background commands stop; each agent is told to start them again.',
            ),
            findsOneWidget,
          );
          expect(_button('Now'), findsNothing);
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await tester.pumpAndSettle();
          expect(f.asked, isEmpty);
          await f.menu('Move all agents here');
          await f.press('Move');
          expect(f.asked, [_move]);
          // New agents start where they did.
          expect(f.daemon.inUse, 'default');
        },
      );
    });
  }

  // At its limit by an agent that stopped there, or by its 5-hour window spent before any did (#6267). Both say Limited;
  // only the stop dims Move all: a reading is no refusal, and one who pays for more goes on past it.
  for (final (why, spent) in [
    ('an agent stopped', false),
    ('its 5-hour window spent', true),
  ]) {
    testWidgets(
      'with that account at its limit ($why), Move all agents here says its reset, and ${spent ? 'still moves them' : 'is dimmed'}',
      (tester) async {
        final f = _Fixture(
          tester,
          limited: DateTime.now().add(const Duration(hours: 3, minutes: 30)),
          spent: spent,
        );
        await f.show();
        await tester.tap(find.byTooltip('More for Work'));
        await tester.pumpAndSettle();
        // On the row, and in the menu.
        expect(find.textContaining('Limited · resets in 3h'), findsNWidgets(2));
        await tester.tap(find.text('Move all agents here'));
        await tester.pumpAndSettle();
        expect(
          find.text('Move 3 agents to Work?'),
          spent ? findsOneWidget : findsNothing,
        );
      },
    );
  }

  testWidgets(
    'with none to move, Use asks nothing, and there is nothing to move here',
    (tester) async {
      final f = _Fixture(tester, running: 0);
      await f.show();
      await tester.tap(find.byTooltip('More for Work'));
      await tester.pumpAndSettle();
      expect(find.text('Move all agents here'), findsNothing);
      await tester.tap(find.text('Use'));
      await tester.pumpAndSettle();
      expect(find.text('Use Work on $_here'), findsNothing);
      expect(f.asked, [_use]);
    },
  );

  testWidgets(
    'a computer with an older Harness, which names none: Use as before, and no Move all',
    (tester) async {
      final f = _Fixture(tester, counts: false);
      await f.show();
      await tester.tap(find.byTooltip('More for Work'));
      await tester.pumpAndSettle();
      expect(find.text('Move all agents here'), findsNothing);
      await tester.tap(find.text('Use'));
      await tester.pumpAndSettle();
      expect(find.text('Use Work on $_here'), findsNothing);
      expect(f.asked, [_use]);
    },
  );
}
