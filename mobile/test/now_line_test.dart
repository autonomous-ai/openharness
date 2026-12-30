/// What Now costs, said under it (#6398): on the card of a switch that waits, and in Move all.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/now_line.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:xterm/xterm.dart';

import 'account_fixture.dart';
import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'support/real_fonts.dart';
import 'voice_fakes.dart';
import 'viewer_app_fixture.dart';

const _card = ValueKey('account-choice');

Future<void> _unmount(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 3));
  app.dispose();
  await tester.pump(const Duration(minutes: 1));
}

/// The [chat] of agent `b`, or its terminal, whose switch to Work is at [show], for as long as [see] looks at it.
Future<void> _page(
  WidgetTester tester,
  Future<void> Function() see, {
  String show = 'waiting',
  bool chat = true,
  Phone phone = commonPhone,
  double scale = 1,
  String engine = 'claude',
  String name = 'Work',
}) async {
  setPhone(tester, phone);
  final conn = EdgeConn(
    const {},
    (type, _) => switch (type) {
      'accounts_choices' => namedChoice(from: name, to: name),
      // Its computer says that its agents switch.
      'accounts_list' => {
        'engines': [
          {
            'engine': engine,
            'accounts': [
              accountJson('id-from', name: name),
              accountJson('id-to', number: 1, name: name),
            ],
            'newAgents': 'id-from',
            'switchesAgents': true,
          },
        ],
      },
      _ => null,
    },
  )..handshaken = true;
  final app = edgeApp(
    conn: conn,
    agents: [edgeAgent('b', engine: engine)],
  );
  await chatViewStore.setShowsChat('m', 'b', chat);
  final session = await liveTerminal(app, 'b');
  session.terminal.write([for (var i = 0; i < 80; i++) 'row $i'].join('\r\n'));
  await app.accountFrame(choiceState, engine: engine);
  await tester.pumpWidget(
    phoneApp(
      TerminalPage(
        notifier: app,
        machineId: 'm',
        agentId: 'b',
        voice: edgeVoice().voice,
      ),
      textScale: scale,
    ),
  );
  await frames(tester);
  await app.accountFrame({
    ...choiceState,
    'show': show,
    'commands': 7,
  }, engine: engine);
  await frames(tester);
  await see();
  await _unmount(tester, app);
}

/// Move all's question for [running] agents, [working] of them working, for as long as [see] looks at it.
Future<void> _moveAll(
  WidgetTester tester,
  Future<void> Function() see, {
  int running = 6,
  int working = 2,
  Phone phone = commonPhone,
  double scale = 1,
  String name = 'Work',
}) async {
  setPhone(tester, phone);
  final accounts = FakeAccounts({
    'claude': [
      {
        ...accountJson('system', name: 'Own'),
        'agents': [for (var i = 1; i <= running; i++) 'a$i'],
      },
      {...accountJson('work', number: 1, name: name), 'agents': <String>[]},
    ],
  });
  final rig = (await tester.runAsync(() async {
    final rig = viewerApp();
    rig.api.onMachines = () async => [remoteMachine('m', name: 'Mac Studio')];
    accounts.serve(rig.conn('m'));
    await rig.app.bootstrap();
    await settle();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await settle();
    return rig;
  }))!;
  rig.app.stateOf('m')!.processingAgentIds.addAll([
    for (var i = 1; i <= working; i++) 'a$i',
  ]);
  await tester.pumpWidget(
    phoneApp(
      Scaffold(body: SettingsPage(notifier: rig.app)),
      textScale: scale,
    ),
  );
  await frames(tester);
  await tapInView(tester, find.text('Accounts'));
  await frames(tester);
  await tapInView(tester, find.text(name));
  await frames(tester);
  await tapInView(tester, find.text(kMoveAllHere));
  await frames(tester);
  await see();
  await _unmount(tester, rig.app);
}

Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
);

/// What a finger can press of the card's [label].
Rect _target(WidgetTester tester, String label) => tester.getRect(
  find
      .ancestor(of: find.text(label), matching: find.byType(GestureDetector))
      .first,
);

/// Settings' sizes, 11 to 19 over 14: the common one and the largest; and one beyond them.
const _scales = [1.0, 19 / 14, 2.0];

/// As long as an account's name can be.
const _long =
    'The work account that the whole design team shares, 2 of 3 there';

String _at(Phone phone, double scale) =>
    '${phone.size.width.round()}x${phone.size.height.round()} '
    'x${scale.toStringAsFixed(2)}';

/// What is wrong with [now] and its line as they are drawn [at]: what didn't fit, and where the line can't be seen.
Future<List<String>> _unseen(WidgetTester tester, Finder now, String at) async {
  final error = tester.takeException();
  final unseen = await nowWithoutItsLine(
    tester,
    now: now,
    line: find.descendant(
      of: find.byType(NowLine),
      matching: find.byType(Text),
    ),
  );
  return [
    if (error != null) '$at: ${'$error'.split('\n').first}',
    if (unseen.isNotEmpty) '$at: ${unseen.first}',
  ];
}

void main() {
  setUpAll(() async {
    PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    );
    await loadRealFonts();
  });
  setUp(() {
    resetKeyboardSession();
    chatViewStore.storageForTest = MemoryKeyValueStore();
  });

  testWidgets('a waiting switch: the line under Now, on every phone at every '
      'text size', (tester) async {
    for (final phone in [smallPhone, commonPhone, largePhone]) {
      for (final scale in textScales) {
        final at = '${phone.size} $scale';
        await _page(tester, phone: phone, scale: scale, () async {
          expect(tester.takeException(), isNull, reason: at);
          final now = _target(tester, 'Now');
          final line = tester.getRect(find.byType(NowLine));
          expect(line.top, greaterThanOrEqualTo(now.bottom), reason: at);
          expect(now.height, greaterThanOrEqualTo(44), reason: at);
        });
      }
    }
  });

  // Its line and the one under Now wrap by the phone's width and the text's size.
  testWidgets("the card lies right under the terminal's last row, over none, "
      'whatever it says', (tester) async {
    final wrong = <String>[];
    for (final phone in [smallPhone, commonPhone, largePhone]) {
      for (final scale in textScales) {
        for (final show in ['choice', 'waiting', 'moving']) {
          await _page(
            tester,
            phone: phone,
            scale: scale,
            show: show,
            chat: false,
            () async {
              final shown = tester.state<TerminalViewState>(
                find.byType(TerminalView),
              );
              final view = shown.renderTerminal;
              final lines = shown.widget.terminal.buffer.lines.length;
              final scrolled = tester
                  .state<ScrollableState>(
                    find.descendant(
                      of: find.byType(TerminalView),
                      matching: find.byType(Scrollable),
                    ),
                  )
                  .position
                  .pixels;
              final foot = view
                  .localToGlobal(Offset(0, lines * view.lineHeight - scrolled))
                  .dy;
              final gap = tester.getRect(find.byKey(_card)).top - foot;
              if (gap < 0 || gap > 12) {
                wrong.add('${phone.size.width} x$scale $show: ${gap.round()}');
              }
            },
          );
        }
      }
    }
    expect(wrong, isEmpty);
  });

  // A press of it stops everything the agent runs: only where that is said (#6398).
  testWidgets('Now can be pressed only with the whole of its line in sight', (
    tester,
  ) async {
    final wrong = <String>[];
    for (final phone in [narrowPhone, commonPhone]) {
      for (final scale in _scales) {
        for (final engine in ['claude', 'codex']) {
          for (final where in ['page', 'keyboard', 'chat']) {
            final at = '${_at(phone, scale)} $engine $where';
            await _page(
              tester,
              phone: phone,
              scale: scale,
              engine: engine,
              name: _long,
              chat: where == 'chat',
              () async {
                if (where == 'keyboard') {
                  raiseKeyboard(tester);
                  await frames(tester);
                }
                final button = find
                    .ancestor(
                      of: find.text(kNow),
                      matching: find.byType(GestureDetector),
                    )
                    .first;
                wrong.addAll(await _unseen(tester, button, at));
                expect(find.textContaining(_long), findsOneWidget);
                lowerKeyboard(tester);
              },
            );
            resetKeyboardSession();
          }
        }
      }
    }
    expect(wrong, isEmpty);
  });

  testWidgets('no line where Now is not offered', (tester) async {
    for (final show in ['choice', 'moving']) {
      await _page(tester, show: show, () async {
        expect(find.byKey(_card), findsOneWidget);
        expect(find.byType(NowLine), findsNothing);
      });
    }
  });

  testWidgets('Move all: the line under Now, of one agent and of several', (
    tester,
  ) async {
    await _moveAll(tester, () async {
      final now = tester.getRect(_button('Now'));
      final line = tester.getRect(find.byType(NowLine));
      expect(line.top, greaterThanOrEqualTo(now.bottom));
      expect(line.right, now.right);
    });
    await _moveAll(tester, running: 1, working: 1, () async {
      expect(tester.widget<NowLine>(find.byType(NowLine)).agents, 1);
    });
    await _moveAll(tester, scale: 2, () async {
      expect(tester.takeException(), isNull);
      expect(find.byType(NowLine), findsOneWidget);
    });
    await _moveAll(tester, working: 0, () async {
      expect(_button('Move'), findsOneWidget);
      expect(find.byType(NowLine), findsNothing);
    });
  });

  testWidgets('Move all: Now can be pressed only with the whole of its line in '
      'sight', (tester) async {
    final wrong = <String>[];
    for (final phone in [narrowPhone, commonPhone]) {
      for (final scale in _scales) {
        final at = _at(phone, scale);
        await _moveAll(
          tester,
          phone: phone,
          scale: scale,
          running: 12,
          working: 11,
          name: _long,
          () async {
            wrong.addAll(await _unseen(tester, _button(kNow), at));
          },
        );
      }
    }
    expect(wrong, isEmpty);
  });
}
