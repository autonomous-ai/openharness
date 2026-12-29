// Panes whose holder nobody here can name, clicked through as a person does.
//
// A watched pane a guest of a shared harness held, whose stream then ended
// (#5348). The ended stream says nothing about who holds the terminal now, so
// nothing a person does next — a click in another pane, a tab switch, the
// pane's Reconnect — may take it by force: the Reconnect asks politely, and the
// answer naming the guest leaves it hers.
//
// A pane whose polite open was refused with `CONTROL_LEASE_HELD`, which names
// no holder (#5358). The holder may be a guest, so a gesture not aimed at the
// pane — a click in another pane, a pick by keys, a tab switch back — asks
// again politely and never takes it; only Take control on it does.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart';

import 'swarm_state_test.dart' show createApp;

class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final opens = <Map<String, dynamic>>[];

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (type == 'terminal_open') opens.add(payload);
    return true;
  }
}

/// The chord [appShortcuts] binds on this platform for [action].
SingleActivator _bound(ShortcutAction action) => appShortcuts()
    .firstWhere((shortcut) => shortcut.action == action)
    .activator;

/// Presses [chord] with its modifiers held, as a person does.
Future<void> _press(WidgetTester tester, SingleActivator chord) async {
  final modifiers = [
    if (chord.meta) LogicalKeyboardKey.metaLeft,
    if (chord.control) LogicalKeyboardKey.controlLeft,
    if (chord.alt) LogicalKeyboardKey.altLeft,
    if (chord.shift) LogicalKeyboardKey.shiftLeft,
  ];
  for (final modifier in modifiers) {
    await tester.sendKeyDownEvent(modifier);
  }
  await tester.sendKeyEvent(chord.trigger);
  for (final modifier in modifiers.reversed) {
    await tester.sendKeyUpEvent(modifier);
  }
}

void main() {
  const dana = {'kind': 'guest', 'name': 'Dana'};
  // Every step's pump stays short, so the 1 s pane-retry sweep, which would
  // reopen the closed pane politely on its own, never fires before Reconnect.
  const step = Duration(milliseconds: 100);

  late _Conn conn;
  late AppNotifier app;
  late SwarmProjectStore projects;

  setUp(() {
    conn = _Conn();
    app = createApp(connectionForTest: (_) => conn);
    projects = SwarmProjectStore();
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true
      ..terminalNoTakeoverAvailable = true
      ..agents = [
        const Agent(id: 'a0', name: 'A0', terminalAvailable: true),
        const Agent(id: 'a1', name: 'A1', terminalAvailable: true),
      ];
  });

  Finder panelOf(String agentId) => find.byWidgetPredicate(
    (widget) => widget is TerminalPanel && widget.session.agentId == agentId,
  );

  Finder inPanel(String agentId, Finder matching) =>
      find.descendant(of: panelOf(agentId), matching: matching);

  TerminalSession sessionOf(String agentId) =>
      app.panes.firstWhere((pane) => pane.agentId == agentId).session!;

  Iterable<Map<String, dynamic>> opensOf(String agentId) =>
      conn.opens.where((open) => open['agentId'] == agentId);

  /// The daemon answers [agentId]'s latest open, then sends its first screen.
  Future<void> answer(
    WidgetTester tester,
    String agentId,
    String streamId, {
    Map<String, String>? heldBy,
  }) async {
    final session = sessionOf(agentId);
    await session.handleFrame('terminal_ready', {
      'requestId': opensOf(agentId).last['requestId'],
      'protocolVersion': 3,
      'streamId': streamId,
      'agentId': agentId,
      if (heldBy != null) 'readOnly': true,
      'heldBy': ?heldBy,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: streamId,
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('$agentId at work')),
        compressed: false,
        cols: 80,
        rows: 24,
      ),
    );
    await tester.pump(step);
  }

  /// The daemon refuses [agentId]'s latest open, a polite one: another client
  /// holds the terminal, and the refusal does not say who.
  Future<void> refuse(WidgetTester tester, String agentId) async {
    await sessionOf(agentId).handleFrame('terminal_error', {
      'requestId': opensOf(agentId).last['requestId'],
      'code': 'CONTROL_LEASE_HELD',
    });
    await tester.pump(step);
  }

  testWidgets(
    'a closed pane a guest held stays hers through a click, a tab switch and Reconnect',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      final work = app.activeSwarmId;
      app
        ..newSwarm(name: 'Build')
        ..selectSwarm(work);

      // 1. Two harnesses, opened here and controlled.
      unawaited(app.addAgentToSwarm('m', 'a0'));
      unawaited(app.addAgentToSwarm('m', 'a1'));
      await tester.pumpWidget(
        MaterialApp(
          home: SwarmScreen(
            notifier: app,
            nativeTabs: false,
            projectStore: projects,
          ),
        ),
      );
      await tester.pump(step);
      await answer(tester, 'a0', '00000000-0000-4000-8000-000000000a00');
      await answer(tester, 'a1', '00000000-0000-4000-8000-000000000a01');
      expect(sessionOf('a0').status, TerminalSessionStatus.controlling);
      expect(sessionOf('a1').status, TerminalSessionStatus.controlling);

      // 2. Dana, a guest of the shared harness, takes a0; the pane follows
      // her as a watcher.
      await sessionOf('a0').handleFrame('terminal_closed', {
        'streamId': '00000000-0000-4000-8000-000000000a00',
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': dana,
      });
      await tester.pump(step);
      const watched = '00000000-0000-4000-8000-0000000000d0';
      await answer(tester, 'a0', watched, heldBy: dana);
      expect(sessionOf('a0').heldByGuest, isTrue);
      expect(
        inPanel('a0', find.text('Dana took control of this terminal')),
        findsOneWidget,
      );

      // 3. The watched stream ends. Nobody can say who holds the terminal
      // now, so the pane shows a closed stream, not a band naming a holder.
      await sessionOf('a0').handleFrame('terminal_closed', {
        'streamId': watched,
        'reason': 'tmux pane/control client closed',
      });
      await tester.pump(step);
      expect(
        inPanel('a0', find.textContaining('took control of this terminal')),
        findsNothing,
        reason: 'an ended stream names no holder',
      );
      expect(inPanel('a0', find.text('Take control')), findsNothing);
      final reconnect = inPanel(
        'a0',
        find.widgetWithText(TextButton, 'Reconnect'),
      );
      expect(reconnect, findsOneWidget);

      // 4. A click in the other pane.
      conn.opens.clear();
      await tester.tap(inPanel('a1', find.byType(TerminalView)));
      await tester.pump(step);

      // 5. To the other tab and back, by its keys.
      await _press(tester, _bound(ShortcutAction.nextSwarm));
      await tester.pump(step);
      expect(app.activeSwarm.name, 'Build');
      await _press(tester, _bound(ShortcutAction.previousSwarm));
      await tester.pump(step);
      expect(app.activeSwarmId, work);
      expect(
        opensOf('a0'),
        isEmpty,
        reason: 'a click elsewhere and a tab switch are not aimed at a0',
      );

      // 6. Reconnect, on the closed pane's header.
      await tester.tap(reconnect);
      await tester.pump(step);
      final asked = opensOf('a0').toList();
      expect(asked, hasLength(1), reason: 'one open: $asked');
      expect(
        asked.single['takeover'],
        isFalse,
        reason: 'whoever holds the terminal now is asked, not overruled',
      );

      // 7. The answer: Dana still holds it, so it stays hers, and the band
      // offers it back to the person here.
      await answer(
        tester,
        'a0',
        '00000000-0000-4000-8000-0000000000d1',
        heldBy: dana,
      );
      expect(
        opensOf('a0').where((open) => open['takeover'] == true),
        isEmpty,
        reason: 'nothing took the terminal from Dana',
      );
      expect(
        inPanel('a0', find.text('Dana took control of this terminal')),
        findsOneWidget,
      );
      expect(inPanel('a0', find.text('Take control')), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
      app.dispose();
      projects.dispose();
      // The open watchdog and any debounced layout write fall due on a
      // torn-down tree rather than at teardown.
      await tester.pump(const Duration(seconds: 20));
    },
  );

  testWidgets(
    'a pane taken by nobody named is asked for, not taken, until Take control',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      final work = app.activeSwarmId;
      app
        ..newSwarm(name: 'Build')
        ..selectSwarm(work);
      final band = inPanel(
        'a0',
        find.text('Another app took control of this terminal'),
      );
      final takeControl = inPanel(
        'a0',
        find.widgetWithText(FilledButton, 'Take control'),
      );

      // 1. Two harnesses; a1's open is answered, and a1 controls.
      unawaited(app.addAgentToSwarm('m', 'a0'));
      unawaited(app.addAgentToSwarm('m', 'a1'));
      await tester.pumpWidget(
        MaterialApp(
          home: SwarmScreen(
            notifier: app,
            nativeTabs: false,
            projectStore: projects,
          ),
        ),
      );
      await tester.pump(step);
      await answer(tester, 'a1', '00000000-0000-4000-8000-000000000a01');
      expect(sessionOf('a1').status, TerminalSessionStatus.controlling);

      // 2. a0's polite open is refused: someone holds its terminal, and the
      // refusal does not say who.
      await refuse(tester, 'a0');
      expect(band, findsOneWidget);
      expect(takeControl, findsOneWidget);
      expect(sessionOf('a0').takenOverBy, isNull);
      conn.opens.clear();

      // 3. A click in the other pane asks for a0 politely, once.
      await tester.tap(inPanel('a1', find.byType(TerminalView)));
      await tester.pump(step);
      var asked = opensOf('a0').toList();
      expect(asked, hasLength(1), reason: 'one open: $asked');
      expect(
        asked.single['takeover'],
        isFalse,
        reason: 'a click in a1 is not aimed at a0, whose holder may be a guest',
      );
      await refuse(tester, 'a0');
      expect(band, findsOneWidget);
      expect(opensOf('a0'), hasLength(1), reason: 'a refusal asks no more');

      // 4. A pick of a0 by keys, from a1 on its right.
      expect(
        tester.getCenter(panelOf('a0')).dx,
        lessThan(tester.getCenter(panelOf('a1')).dx),
      );
      await _press(tester, _bound(ShortcutAction.focusPaneLeft));
      await tester.pump(step);
      expect(app.focusedPane?.agentId, 'a0');
      asked = opensOf('a0').toList();
      expect(asked, hasLength(2), reason: 'one more open: $asked');
      expect(
        asked.last['takeover'],
        isFalse,
        reason: 'a pick is not Take control',
      );
      await refuse(tester, 'a0');

      // 5. To the other tab and back, by its keys, with a0 focused.
      await _press(tester, _bound(ShortcutAction.nextSwarm));
      await tester.pump(step);
      expect(app.activeSwarm.name, 'Build');
      await _press(tester, _bound(ShortcutAction.previousSwarm));
      await tester.pump(step);
      expect(app.activeSwarmId, work);
      asked = opensOf('a0').toList();
      expect(asked, hasLength(3), reason: 'one more open: $asked');
      expect(
        asked.last['takeover'],
        isFalse,
        reason: 'a tab arrival is not Take control',
      );
      await refuse(tester, 'a0');
      expect(
        opensOf('a0').where((open) => open['takeover'] == true),
        isEmpty,
        reason: 'only Take control takes a0',
      );

      // 6. Take control, on a0's band.
      await tester.tap(takeControl);
      await tester.pump(step);
      asked = opensOf('a0').toList();
      expect(asked, hasLength(4), reason: 'one more open: $asked');
      expect(
        asked.last['takeover'],
        isTrue,
        reason: 'the person aimed at a0 and asked for it',
      );

      // 7. The daemon hands it over.
      await answer(tester, 'a0', '00000000-0000-4000-8000-000000000a00');
      expect(sessionOf('a0').status, TerminalSessionStatus.controlling);
      expect(inPanel('a0', find.text('Take control')), findsNothing);
      expect(opensOf('a1'), isEmpty, reason: 'a1 kept its stream throughout');

      await tester.pumpWidget(const SizedBox());
      app.dispose();
      projects.dispose();
      await tester.pump(const Duration(seconds: 20));
    },
  );
}
