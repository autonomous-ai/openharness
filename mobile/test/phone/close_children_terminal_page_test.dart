import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';

/// The terminal page's other closes of a harness that started harnesses warn first, as Stop does:
/// Stop after it finishes, Change agent, and the restart under another permission mode. Keep running
/// closes nothing, so it asks nothing.
void main() {
  setUp(resetKeyboardSession);

  /// Builder08, on its machine's page: a Claude Code harness its machine can save and stop.
  Agent builder({
    String engine = 'claude',
    String? closePlanState,
    String? permissionMode,
    bool stopped = false,
  }) => Agent(
    id: 'a',
    name: 'Builder08',
    engine: engine,
    sessionId: 'session-a',
    project: const AgentProject(name: 'web', cwd: '/code/web'),
    createdAt: DateTime.utc(2026, 12, 18, 1),
    closeSupported: true,
    closePlanState: closePlanState,
    permissionMode: permissionMode,
    status: stopped ? 'stopped' : 'active',
    terminalAvailable: !stopped,
  );

  /// A machine with Claude Code and Codex signed in, where Builder08 started 2 harnesses.
  EdgeConn machine() => EdgeConn(
    const {
      'engines_probe': {
        'engines': [
          {'engine': 'claude', 'installed': true, 'signedIn': true},
          {'engine': 'codex', 'installed': true, 'signedIn': true},
        ],
      },
    },
    (type, payload) => switch (type) {
      'agent_messages' when payload['action'] == 'children' => {
        'here': 2,
        'away': <Object>[],
        'notAsked': <Object>[],
      },
      'agent_messages' => {'notKept': <Object>[]},
      'agent_close' => switch (payload['mode']) {
        'after_task' => {'deferred': true},
        'cancel' => {'cancelled': true},
        _ => {'closed': true},
      },
      'agent_session_migrate' => {
        'engine': 'codex',
        'sessionId': 'moved',
        'cwd': '/code/web',
      },
      'agent_purge' => {'reviewId': 'review-1', 'deleted': true},
      _ => startsAgents(type, payload),
    },
  )..handshaken = true;

  /// [agent]'s page, and the agents the shell was asked to open.
  Future<(AppNotifier, List<(String, String)>)> open(
    WidgetTester tester,
    EdgeConn conn,
    Agent agent,
  ) async {
    setPhone(tester, largePhone);
    final app = edgeApp(conn: conn, agents: [agent]);
    await liveTerminal(app, 'a');
    final voice = edgeVoice();
    final opened = <(String, String)>[];
    await tester.pumpWidget(
      PhoneShellScope(
        onMachineLinked: (_) {},
        onOpenAgent: (machineId, agentId) => opened.add((machineId, agentId)),
        child: phoneApp(
          TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            voice: voice.voice,
          ),
        ),
      ),
    );
    await frames(tester);
    return (app, opened);
  }

  Future<void> close(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }

  Future<void> menu(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
  }

  /// The closes and the asks about its harnesses, in the order the machine got them.
  List<String> closeSteps(EdgeConn conn) {
    final steps = <String>[];
    final asks = [...?conn.payloads['agent_messages']];
    final closes = [...?conn.payloads['agent_close']];
    for (final type in conn.requests) {
      if (type == 'agent_messages') {
        final ask = asks.removeAt(0);
        steps.add(switch (ask) {
          {'action': 'keep_children', 'keep': false} => 'drop keep',
          {'action': 'keep_children'} => 'keep',
          _ => 'children',
        });
      } else if (type == 'agent_close') {
        steps.add('agent_close ${closes.removeAt(0)['mode']}');
      } else if (const {
        'agent_session_migrate',
        'agent_resume',
      }.contains(type)) {
        steps.add(type);
      }
    }
    return steps;
  }

  testWidgets('Stop after it finishes: the warning first; Only keeps before '
      'agent_close after_task', (tester) async {
    final conn = machine();
    final (app, _) = await open(tester, conn, builder());
    app.stateOf('m')!.processingAgentIds.add('a');
    await menu(tester);

    await tapInView(tester, find.text('Stop after it finishes'));
    await frames(tester);
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(find.text('It started 2 harnesses on studio.'), findsOneWidget);
    expect(closeSteps(conn), ['children']);

    await tester.tap(find.text('Only Builder08'));
    await frames(tester);
    expect(closeSteps(conn), ['children', 'keep', 'agent_close after_task']);
    expect(find.text('Stops after it finishes.'), findsOneWidget);
    await close(tester, app);
  });

  testWidgets('Change agent: the warning first; Cancel leaves it on its '
      'agent', (tester) async {
    var conn = machine();
    var (app, opened) = await open(tester, conn, builder());
    await menu(tester);
    await tester.tap(find.text('Change agent'));
    await frames(tester);
    await tester.tap(find.text('Codex', findRichText: true).last);
    await frames(tester);
    expect(find.text('Close Builder08?'), findsOneWidget);

    await tester.tap(find.text('Cancel'));
    await frames(tester);
    expect(closeSteps(conn), ['children']);
    expect(find.text('Switching to Codex…'), findsNothing);
    expect(opened, isEmpty);
    await close(tester, app);

    // Close all: the switch goes on, any keep dropped first.
    conn = machine();
    (app, opened) = await open(tester, conn, builder());
    await menu(tester);
    await tester.tap(find.text('Change agent'));
    await frames(tester);
    await tester.tap(find.text('Codex', findRichText: true).last);
    await frames(tester);
    await tester.tap(find.text('Close all'));
    for (var i = 0; i < 120 && opened.isEmpty; i++) {
      await tester.pump(const Duration(milliseconds: 250));
    }
    expect(closeSteps(conn), [
      'children',
      'drop keep',
      'agent_session_migrate',
      'agent_close now',
    ]);
    expect(opened, [('m', 'new-agent')]);
    await close(tester, app);
  });

  testWidgets('Change agent on a stopped harness asks nothing', (
    tester,
  ) async {
    final conn = machine();
    final (app, _) = await open(tester, conn, builder(stopped: true));
    await menu(tester);
    await tester.tap(find.text('Change agent'));
    await frames(tester);
    await tester.tap(find.text('Codex', findRichText: true).last);
    await frames(tester);

    expect(find.text('Close Builder08?'), findsNothing);
    expect(closeSteps(conn), isNot(contains('children')));
    await close(tester, app);
  });

  testWidgets('restart under another permission mode: the warning first; '
      'Close all, then agent_close and agent_resume', (tester) async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
    addTearDown(() => chatViewStore.setChatByDefault(false));
    final conn = machine();
    final (app, _) = await open(
      tester,
      conn,
      builder(engine: 'opencode', permissionMode: 'auto'),
    );

    await tester.tap(find.text('OpenCode').last);
    await frames(tester);
    // The Model sheet's own list, over the page's.
    await tester.scrollUntilVisible(
      find.text('Ask first'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.ensureVisible(find.text('Ask first'));
    await tester.pump();
    await tester.tap(find.text('Ask first'));
    await frames(tester);
    await tester.tap(find.text('Restart'));
    await frames(tester);
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(closeSteps(conn), ['children']);

    await tester.tap(find.text('Close all'));
    await frames(tester);
    expect(closeSteps(conn), [
      'children',
      'drop keep',
      'agent_close now',
      'agent_resume',
    ]);
    expect(conn.payloads['agent_resume']!.single['permissionMode'], 'ask');
    await close(tester, app);
  });

  testWidgets('Keep running asks nothing', (tester) async {
    final conn = machine();
    final (app, _) = await open(
      tester,
      conn,
      builder(closePlanState: 'waiting'),
    );
    await menu(tester);

    await tapInView(tester, find.text('Stops after finishing · Keep running'));
    await frames(tester);
    expect(find.text('Close Builder08?'), findsNothing);
    expect(closeSteps(conn), ['agent_close cancel']);
    expect(find.text('Keeps running.'), findsOneWidget);
    await close(tester, app);
  });
}
