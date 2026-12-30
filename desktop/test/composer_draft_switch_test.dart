/// What stands in a pane's message box while its agent moves to another account by Now (#6398): the line under Now says
/// that unsent text is lost, which is the text in the agent's terminal, never what is in the box.
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/settings/settings_body.dart';
import 'package:harness/settings/settings_section.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_screen_test.dart' show mount;
import 'swarm_state_test.dart' show createApp;

typedef _Json = Map<String, dynamic>;

const _draft = 'First line\nsecond line, still being typed\n\nlast line';

/// In the middle of the second line.
const _caret = 23;

const _oldHome = '/Users/ada/.claude', _newHome = '/Users/ada/.claude-work';

/// Another computer of the person's, with Own and Work, whose agent `a0` is on Own.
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

  final asked = <(String, _Json)>[];

  List<_Json> of(String type) => [
    for (final (asked, payload) in asked)
      if (asked == type) payload,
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
    asked.add((type, payload));
    return switch (type) {
      'accounts_choices' => {
        'choices': [
          {
            'agentId': 'a0',
            'state': {'show': 'waiting', 'from': 'default', 'to': 'work'},
            'from': 'Own',
            'to': 'Work',
            'codex': false,
          },
        ],
      },
      'accounts_switch' => {'ok': true},
      'accounts_list' || 'accounts_update' => {
        'engines': [
          {
            'engine': 'claude',
            'switchesAgents': true,
            'newAgents': 'default',
            'accounts': [
              {
                'id': 'default',
                'key': 'd',
                'name': 'Own',
                'state': 'in',
                'inUse': true,
                'agents': ['a0'],
              },
              {
                'id': 'work',
                'key': 'w',
                'number': 1,
                'name': 'Work',
                'state': 'in',
                'agents': <String>[],
              },
            ],
          },
        ],
      },
      _ => const {},
    };
  }
}

typedef _Step = (String, Future<void> Function(_Pane pane));

class _Pane {
  _Pane(this.tester);

  final WidgetTester tester;
  final _Computer computer = _Computer('m');
  late final AppNotifier app;
  final messages = <_Json>[];

  TerminalSession session() =>
      TerminalSession(
          machineId: 'm',
          agentId: 'a0',
          agentName: 'Builder',
          engineId: 'claude',
          send: (type, payload) async {
            if (type == 'message') messages.add(payload);
            return true;
          },
          sendBinary: (_) async => true,
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-1';

  Future<void> open() async {
    app = createApp(
      connected: true,
      agents: 1,
      connectionForTest: (_) => computer,
    );
    await row(null);
    app.adoptSessionForTest(session()).composerVisible = true;
    await mount(tester, app);
    await settle();
  }

  Future<void> settle() async {
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> hears(String type, _Json payload) async {
    await app.handleEventForTest('m', {
      'type': type,
      'agentId': 'a0',
      'payload': payload,
    });
    await settle();
  }

  /// The agent's row as its computer sends it, [show]ing where its switch is, with its launch and its account's home.
  Future<void> row(
    String? show, {
    String launch = 'ready',
    String home = _oldHome,
    _Json more = const {},
  }) => hears('agent_synced', {
    'agent': {
      'id': 'a0',
      'name': 'Builder',
      'engine': 'claude',
      'sessionId': 'session-a0',
      'status': 'active',
      'terminal': {'available': true},
      'launch': {'state': launch},
      'claudeHome': home,
      if (show != null)
        'accountState': {
          'show': show,
          'from': 'default',
          'to': 'work',
          ...more,
        },
    },
  });

  final _box = find.descendant(
    of: find.byType(TerminalComposer),
    matching: find.byType(EditableText),
  );

  TextEditingValue get value =>
      tester.widget<EditableText>(_box).controller.value;

  Future<void> type() async {
    await tester.showKeyboard(_box);
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: _draft,
        selection: TextSelection.collapsed(offset: _caret),
      ),
    );
    await settle();
  }

  Future<void> pressNow() async {
    await row('waiting');
    await tester.tap(find.text('Now'));
    await settle();
    expect(computer.of('accounts_switch'), hasLength(1));
  }

  /// In Settings, which opens over the tab.
  Future<void> moveAllNow() async {
    await hears('turn_started', const {});
    final navigator = tester.state<NavigatorState>(
      find.byType(Navigator).first,
    );
    navigator.push(
      MaterialPageRoute<void>(
        builder: (_) => grid.BrightnessScope(
          child: Scaffold(
            body: SettingsBody(
              section: SettingsSection.accounts,
              notifier: app,
            ),
          ),
        ),
      ),
    );
    await settle();
    await settle();
    await tester.tap(find.byTooltip('More for Work'));
    await settle();
    await tester.tap(find.text('Move all agents here'));
    await settle();
    await tester.tap(find.text('Now'));
    await settle();
    expect(
      computer.of('accounts_update').single,
      allOf(containsPair('action', 'move'), containsPair('now', true)),
    );
    navigator.popUntil((route) => route.isFirst);
    await settle();
    await settle();
  }

  void untouched(String at) {
    expect(_box, findsOneWidget, reason: at);
    expect(value.text, _draft, reason: at);
    expect(
      value.selection,
      const TextSelection.collapsed(offset: _caret),
      reason: at,
    );
    expect(messages, isEmpty, reason: at);
  }

  Future<void> sendsOnce() async {
    await tester.showKeyboard(_box);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle();
    expect([for (final each in messages) each['content']], [_draft]);
    expect(messages.single['agentId'], 'a0');
    expect(value.text, isEmpty);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }
}

final _Step _moving = ('moving', (pane) => pane.row('moving'));

/// A row sent while no engine runs says it: the core sends none of its own then, but any service may.
final _Step _starting = (
  'starting',
  (pane) => pane.row('moving', launch: 'starting'),
);

final _moved = <_Step>[
  (
    'another process, on the other account',
    (pane) => pane.row('moving', home: _newHome),
  ),
  (
    'moved',
    (pane) =>
        pane.row('moved', home: _newHome, more: const {'stoppedTurn': true}),
  ),
  (
    'working: it is told to go on',
    (pane) => pane.hears('turn_started', {'userMessage': 'Continue.'}),
  ),
  ('done', (pane) => pane.hears('turn_ended', const {})),
  ('settled', (pane) => pane.row(null, home: _newHome)),
];

final _ways = <String, List<_Step>>{
  'moved': [_moving, _starting, ..._moved],
  'moved, with no row between the two engines': [_moving, ..._moved],
  'back on the old account': [
    _moving,
    _starting,
    ('the old account, tried again', (pane) => pane.row('moving')),
    (
      'back on the old account',
      (pane) =>
          pane.row('refused', more: const {'why': 'failed', 'back': true}),
    ),
  ],
};

void main() {
  for (final MapEntry(key: name, value: steps) in _ways.entries) {
    testWidgets('Now, $name: the words and the cursor stay, and go once', (
      tester,
    ) async {
      final pane = _Pane(tester);
      await pane.open();
      await pane.type();
      await pane.pressNow();
      pane.untouched('Now');
      for (final (at, step) in steps) {
        await step(pane);
        pane.untouched(at);
      }
      await pane.sendsOnce();
      await pane.close();
    });

    testWidgets('Now, $name: another tab is opened at each step, and this one '
        'again', (tester) async {
      final pane = _Pane(tester);
      await pane.open();
      await pane.type();
      await pane.pressNow();
      final tab = pane.app.activeSwarmId;
      for (final (at, step) in steps) {
        pane.app.newSwarm();
        await pane.settle();
        expect(find.byType(TerminalComposer), findsNothing, reason: at);
        await step(pane);
        pane.app.selectSwarm(tab);
        await pane.settle();
        pane.untouched(at);
      }
      await pane.sendsOnce();
      await pane.close();
    });

    testWidgets('Move all · Now, $name: the words and the cursor stay, and go '
        'once', (tester) async {
      final pane = _Pane(tester);
      await pane.open();
      await pane.type();
      await pane.moveAllNow();
      for (final (at, step) in steps) {
        await step(pane);
        pane.untouched(at);
      }
      await pane.sendsOnce();
      await pane.close();
    });
  }
}
