import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show debugOnProfilePaint;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/workspace_bar_style.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pending_question.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_theme.dart';
import 'package:harness/widgets/desktop_workspace_tab.dart';
import 'package:harness/widgets/harness_activity_mark.dart';
import 'package:harness/widgets/terminal_panel.dart';

import 'swarm_state_test.dart' show createApp;
import 'swarm_screen_test.dart' show terminal;

PendingQuestion activityQuestion(String id) => PendingQuestion(
  machineId: 'm',
  agentId: id,
  requestId: 'question-$id',
  answerKey: 'Continue?',
  prompt: 'Continue?',
  options: const ['Yes', 'No'],
  multi: false,
  since: DateTime(2026, 9, 28),
);

/// An agent as its frame reads, with [background] when the frame has one.
Agent agentFrame(
  String id, {
  Object? background,
  Map<String, dynamic> more = const {},
}) => Agent.fromJson({
  'id': id,
  'name': id,
  'engine': 'claude',
  'background': ?background,
  ...more,
});

void main() {
  test('a blocked turn outranks working; a new turn hides an old result', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    app.agentUnread.mark('m', 'a0', AlertKind.done);
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.done);
    machine.processingAgentIds.add('a0');
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.working);
    machine.blockedAgents['a0'] = activityQuestion('a0');
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.needsInput);
    app.markAgentSeen('m', 'a0');
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.needsInput);
    machine.blockedAgents.clear();
    machine.processingAgentIds.clear();
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.idle);
  });

  test('a dialog makes its agent need you, as a question does (#5479)', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    machine.blockedAgents['a0'] = PendingQuestion.fromPayload(
      machineId: 'm',
      agentId: 'a0',
      payload: {
        'requestId': 'd_1',
        'questions': <dynamic>[],
        'dialog': 'account',
      },
      now: DateTime(2026, 12, 15),
    )!;
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.needsInput);
  });

  test('disconnect and pause do not masquerade as work or failure', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    machine.processingAgentIds.add('a0');
    machine.failedTurnAgents.add('a0');
    machine.connectionStatus = ConnectionStatus.reconnecting;
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.offline);
    machine.connectionStatus = ConnectionStatus.connected;
    machine.agents = const [
      Agent(id: 'a0', name: 'Paused', engine: 'codex', status: 'stopped'),
    ];
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.paused);
    expect(HarnessActivity.paused.mark, '■');
    expect(nativeActivityPayload(HarnessActivity.paused)['mark'], '■');
    machine.agents = const [
      Agent(
        id: 'a0',
        name: 'Starting',
        engine: 'codex',
        launchState: 'starting',
      ),
    ];
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.starting);
    machine.agents = const [
      Agent(id: 'a0', name: 'Failed', engine: 'codex', launchState: 'failed'),
    ];
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
    machine.agents = const [
      Agent(
        id: 'a0',
        name: 'Unconfirmed',
        engine: 'codex',
        launchState: 'failed',
        launchError: 'RESUME_UNCONFIRMED',
      ),
    ];
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.needsInput);
  });

  test('tab urgency ignores focus, shells, and duplicate viewers', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    final tab = Swarm(id: 'activity');
    for (var i = 0; i < 4; i++) {
      tab.panes.add(TerminalPane(id: i, machineId: 'm', agentId: 'a$i'));
    }
    tab.panes.add(
      TerminalPane(
        id: 10,
        machineId: 'm',
        kind: PaneKind.web,
        ownerAgentId: 'a3',
      ),
    );
    machine.processingAgentIds.add('a0');
    app.agentUnread.mark('m', 'a1', AlertKind.done);
    machine.failedTurnAgents.add('a2');
    machine.blockedAgents['a3'] = activityQuestion('a3');
    expect(tabActivity(app, tab), HarnessActivity.needsInput);
    machine.blockedAgents.clear();
    expect(tabActivity(app, tab), HarnessActivity.failed);
    machine.failedTurnAgents.clear();
    expect(tabActivity(app, tab), HarnessActivity.done);
    app.markAgentSeen('m', 'a1');
    expect(tabActivity(app, tab), HarnessActivity.working);
    machine.processingAgentIds.clear();
    expect(tabActivity(app, tab), HarnessActivity.idle);
    tab.kind = 'store';
    expect(tabActivity(app, tab), isNull);
    tab.kind = 'harness';
    machine.agents = const [Agent(id: 'a0', name: 'Shell', engine: 'terminal')];
    expect(tabActivity(app, tab), isNull);
    expect(tabActivity(app, Swarm(id: 'store', kind: 'store')), isNull);
  });

  test('a tab\'s people and Tab Activity say a failed turn is failed, until '
      'its next (#6228)', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    String said() => tabMemberActivity(app, 'm', 'a0').name;
    machine.agents = [agentFrame('a0')];
    expect(said(), 'idle');
    machine.failedTurnAgents.add('a0');
    expect(said(), 'failed');
    for (final waits in [false, true]) {
      machine.agents = [
        agentFrame('a0', background: {'count': 1, 'waits': waits}),
      ];
      expect(said(), 'failed', reason: 'waits: $waits');
    }
    machine.processingAgentIds.add('a0');
    expect(said(), 'failed', reason: 'held open for its commands alone');
    machine.agents = [
      agentFrame('a0', background: {'count': 1}),
    ];
    expect(said(), 'working');
    machine.blockedAgents['a0'] = activityQuestion('a0');
    expect(said(), 'working', reason: 'a question in its turn, as before');
    machine.blockedAgents.clear();
    machine.processingAgentIds.clear();
    machine.failedTurnAgents.clear();
    machine.agents = [
      agentFrame(
        'a0',
        more: {
          'launch': {'state': 'failed', 'error': 'ENGINE_EXITED'},
        },
      ),
    ];
    expect(said(), 'failed', reason: 'its start failed');
  });

  group('Background (#6127)', () {
    late AppNotifier app;
    late MachineState machine;

    setUp(() {
      app = createApp(connected: true);
      addTearDown(app.dispose);
      machine = app.stateOf('m')!;
    });

    void show(Object? background, {Map<String, dynamic> more = const {}}) =>
        machine.agents = [agentFrame('a0', background: background, more: more)];
    String? label() => harnessActivity(app, 'm', 'a0')?.label;

    test('a count makes an idle agent Background, and Idle once it goes', () {
      show({'count': 1});
      expect(label(), 'Background');
      show(null);
      expect(label(), 'Idle');
    });

    test('working with a count is Working, and Background only with waits', () {
      machine.processingAgentIds.add('a0');
      show({'count': 1, 'waits': true});
      expect(label(), 'Background');
      show({'count': 1});
      expect(label(), 'Working');
      show({'count': 1, 'waits': 'true'});
      expect(label(), 'Working');
    });

    test('Done until read, then Background', () {
      app.agentUnread.mark('m', 'a0', AlertKind.done);
      show({'count': 1});
      expect(label(), 'Done · unread');
      machine.processingAgentIds.add('a0');
      show({'count': 1, 'waits': true});
      expect(label(), 'Done · unread');
      app.markAgentSeen('m', 'a0');
      expect(label(), 'Background');
    });

    test('every state that says more comes before Background', () {
      const count = {'count': 1, 'waits': true};
      show(count);
      expect(label(), 'Background');
      machine.unknownActivityAgentIds.add('a0');
      expect(label(), 'Status unavailable');
      machine.failedTurnAgents.add('a0');
      expect(label(), 'Failed');
      machine.blockedAgents['a0'] = activityQuestion('a0');
      expect(label(), 'Needs you');
      show(
        count,
        more: {
          'launch': {'state': 'starting'},
        },
      );
      expect(label(), 'Starting');
      show(count, more: {'status': 'stopped'});
      expect(label(), 'Stopped');
      machine.connectionStatus = ConnectionStatus.reconnecting;
      expect(label(), 'Offline');
    });

    test('a tab: Working, then Background, then Idle', () {
      final tab = Swarm(id: 'background');
      for (var i = 0; i < 3; i++) {
        tab.panes.add(TerminalPane(id: i, machineId: 'm', agentId: 'a$i'));
      }
      machine.agents = [
        agentFrame('a0'),
        agentFrame('a1', background: {'count': 2}),
        agentFrame('a2'),
      ];
      machine.processingAgentIds.add('a2');
      expect(tabActivity(app, tab)?.label, 'Working');
      machine.processingAgentIds.clear();
      expect(tabActivity(app, tab)?.label, 'Background');
      machine.agents = [for (var i = 0; i < 3; i++) agentFrame('a$i')];
      expect(tabActivity(app, tab)?.label, 'Idle');
    });

    test('a count that is no count is none', () {
      show({'count': 1});
      expect(label(), 'Background');
      for (final bad in <Object>[
        {'count': 0},
        {'count': -1},
        {'count': '2'},
        {'count': 1.5},
        <Object>[],
        <String, Object>{},
        2,
      ]) {
        show(bad);
        expect(label(), 'Idle', reason: '$bad');
      }
    });

    test('agentsEqual sees a changed count and a changed waits', () {
      bool equal(Object? a, Object? b) => AppNotifier.agentsEqual(
        [agentFrame('a0', background: a)],
        [agentFrame('a0', background: b)],
      );
      expect(equal({'count': 1}, {'count': 1}), isTrue);
      expect(equal({'count': 1}, null), isFalse);
      expect(equal({'count': 1}, {'count': 2}), isFalse);
      expect(equal({'count': 1}, {'count': 1, 'waits': true}), isFalse);
    });

    test('a copy of the agent keeps its count', () {
      show({'count': 1});
      machine.agents = [machine.agents.single.copyWith(name: 'Renamed')];
      expect(label(), 'Background');
    });

    test('Background has the look of Idle: its colour and no mark', () {
      show({'count': 1});
      final state = harnessActivity(app, 'm', 'a0')!;
      expect(nativeActivityPayload(state), {
        'mark': '',
        'label': 'Background',
        'working': false,
      });
      expect(
        activityColor(state, darkTerminalTheme),
        activityColor(HarnessActivity.idle, darkTerminalTheme),
      );
    });
  });

  test(
    'failed turns remain failures when no terminal view is attached',
    () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      app.watchedAgents = () => [];
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a0',
        'payload': {'error': true},
      });
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
      app.markAgentSeen('m', 'a0');
      expect(
        harnessActivity(app, 'm', 'a0'),
        HarnessActivity.failed,
        reason: 'viewing a failed turn does not make it successful',
      );
      await app.handleEventForTest('m', {
        'type': 'turn_started',
        'agentId': 'a0',
      });
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.working);
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a0',
      });
      await app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': 'a0',
        'payload': {
          'notification': {'id': 'result-a0', 'kind': 'done'},
        },
      });
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.done);
      app.markAgentSeen('m', 'a0');
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.idle);
    },
  );

  test(
    'a pane hidden by zoom stays unread until it is actually revealed',
    () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      app.lifecycle = () => AppLifecycleState.resumed;
      final first = app.adoptSessionForTest(terminal('a0', []));
      final second = app.adoptSessionForTest(terminal('a1', []));
      app.zoomedPaneId = first.id;
      expect(app.visibleOnTabForTest().map((p) => p.agentId), ['a0']);
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a1',
      });
      await app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': {
          'notification': {'id': 'result-a1', 'kind': 'done'},
        },
      });
      expect(harnessActivity(app, 'm', 'a1'), HarnessActivity.done);
      app.seeWatchedAgents();
      expect(harnessActivity(app, 'm', 'a1'), HarnessActivity.done);
      app.zoomedPaneId = second.id;
      app.seeWatchedAgents();
      expect(harnessActivity(app, 'm', 'a1'), HarnessActivity.idle);
    },
  );

  testWidgets('a Working tick paints just the glyph on a line and in a tab', (
    tester,
  ) async {
    final clock = ActivityClock(now: tester.binding.clock.now);
    addTearDown(clock.dispose);
    ActivityMark mark({bool tab = false}) => ActivityMark(
      activity: HarnessActivity.working,
      color: Colors.cyan,
      tooltip: !tab,
      emphasized: tab,
      clock: clock,
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Column(
          children: [
            Row(children: [const Text('Pane'), mark()]),
            SizedBox(
              width: 240,
              height: 36,
              child: DesktopWorkspaceTab(
                id: 'work',
                label: 'Work',
                selected: true,
                showShortcuts: const AlwaysStoppedAnimation(false),
                onSelect: null,
                onClose: null,
                activity: mark(tab: true),
              ),
            ),
          ],
        ),
      ),
    );
    await tester.pump();
    final glyphs = find.descendant(
      of: find.byType(ActivityMark),
      matching: find.byType(RichText),
    );
    final pane = find.text('Pane');
    final tab = find.text('Work');
    final targets = [glyphs.first, glyphs.last, pane, tab];
    final rects = targets.map(tester.getRect).toList();
    for (final glyph in [glyphs.first, glyphs.last]) {
      expect(
        tester.getSize(glyph),
        workspaceBarCellSizeOf(tester.element(glyph)),
      );
    }
    final painted = tester.renderObjectList(glyphs).toSet();
    final neighbors = {tester.renderObject(pane), tester.renderObject(tab)};
    var glyphPaints = 0;
    var neighborPaints = 0;
    final previous = debugOnProfilePaint;
    debugOnProfilePaint = (object) {
      if (painted.contains(object)) glyphPaints++;
      if (neighbors.contains(object)) neighborPaints++;
    };
    try {
      for (var i = 0; i < 10; i++) {
        await tester.pump(activityFrameInterval);
        expect(targets.map(tester.getRect), rects);
      }
    } finally {
      debugOnProfilePaint = previous;
    }
    expect(glyphPaints, 20);
    expect(neighborPaints, 0);
  });

  testWidgets(
    'one synchronized clock stops for hidden, reduced-motion, and inactive marks',
    (tester) async {
      final clock = ActivityClock(now: tester.binding.clock.now);
      addTearDown(clock.dispose);
      Future<void> show({
        bool visible = true,
        bool reduce = false,
        bool ticking = true,
      }) async {
        await tester.pumpWidget(
          MaterialApp(
            home: MediaQuery(
              data: MediaQueryData(disableAnimations: reduce),
              child: TickerMode(
                enabled: ticking,
                child: Row(
                  children: [
                    for (var i = 0; i < 2; i++)
                      ActivityMark(
                        activity: HarnessActivity.working,
                        color: Colors.cyan,
                        visible: visible,
                        clock: clock,
                      ),
                  ],
                ),
              ),
            ),
          ),
        );
      }

      await show();
      expect(clock.running, isTrue);
      final size = tester.getSize(find.byType(ActivityMark).first);
      for (var i = 0; i < 10; i++) {
        expect(find.text(activitySpinnerFrames[clock.frame]), findsNWidgets(2));
        expect(
          tester.getSize(find.byType(ActivityMark).first).width,
          size.width,
        );
        await tester.pump(activityFrameInterval);
      }
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      expect(clock.running, isFalse);
      await tester.pump(const Duration(seconds: 2));
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(clock.running, isTrue);
      await show(visible: false);
      expect(clock.running, isFalse);
      await show(reduce: true);
      expect(clock.running, isFalse);
      expect(find.text('⠋'), findsNWidgets(2));
      await show(ticking: false);
      expect(clock.running, isFalse);
      await show();
      expect(clock.running, isTrue);
      await tester.pumpWidget(const SizedBox());
      expect(clock.running, isFalse);
    },
  );

  testWidgets(
    'cached pane headers update without recreating the terminal or shifting its title',
    (tester) async {
      final app = createApp(connected: true);
      final session = terminal('a0', []);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalPanel(
              notifier: app,
              session: session,
              focused: true,
              compactHeader: true,
            ),
          ),
        ),
      );
      await tester.pump();
      final panel = tester.state(find.byType(TerminalPanel));
      final titleRect = tester.getRect(
        find.byKey(const ValueKey('terminal-pane-title')),
      );
      expect(find.text('·'), findsNothing);
      expect(
        tester.getRect(find.byType(ActivityMark)).left,
        greaterThan(titleRect.right),
      );
      await app.handleEventForTest('m', {
        'type': 'turn_started',
        'agentId': 'a0',
      });
      await tester.pump();
      expect(
        tester.widget<ActivityMark>(find.byType(ActivityMark)).activity,
        HarnessActivity.working,
      );
      await tester.pump(const Duration(milliseconds: 300));
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a0',
        'payload': {'error': true},
      });
      await tester.pump();
      // A failed turn is the triangle, never an X beside the pane's close.
      expect(find.byIcon(AppIcons.triangleAlert), findsOneWidget);
      expect(find.text('✗'), findsNothing);
      expect(
        tester.getRect(find.byKey(const ValueKey('terminal-pane-title'))),
        titleRect,
      );
      expect(tester.state(find.byType(TerminalPanel)), same(panel));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      session.dispose();
    },
  );
}
