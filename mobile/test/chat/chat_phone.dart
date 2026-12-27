import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import 'chat_fixture.dart' show chatEvent;
import 'watch_computer.dart';

/// How often a computer says an agent works (`TURN_HEARTBEAT_MS`, cli/src/core/turns/heartbeats.ts).
const beat = Duration(seconds: 5);

final stopButton = find.byTooltip('Stop');
final timedWork = find.textContaining(RegExp(r'^Working… \d+s$'));

final asked = chatEvent('user_message', {'content': 'Fix the header'});
Map<String, dynamic> toolStart(String id) => chatEvent('tool_start', {
  'id': id,
  'tool': 'Bash',
  'input': {'command': '$id make'},
});
Map<String, dynamic> toolEnd(String id) => chatEvent('tool_end', {'id': id});

/// Agent `a`'s chat on its own page, and the frames its computer sends as cli/src/core/turns sends them.
class ChatPhone {
  ChatPhone(
    this.tester, {
    this.sessionId = 'session-a',
    EdgeConn Function(
          Map<String, Map<String, dynamic>> answers,
          Map<String, dynamic>? Function(String, Map<String, dynamic>) respond,
        )
        line =
        EdgeConn.new,
    LocalKeyValueStore? storage,
  }) {
    conn = line(
      {
        'agents_list': {
          'agents': [agentJson('a', sessionId: sessionId)],
        },
      },
      (type, payload) => type != 'session_get'
          ? null
          : readable
          ? pages?.call(payload) ??
                {
                  'events': payload['before'] == null ? page : older,
                  'hasMore': hasMore,
                  if (older != null) 'oldestCursor': '$pagesRead',
                }
          : {'error': 'timeout'},
    )..handshaken = true;
    app = edgeApp(
      agents: [
        Agent(
          id: 'a',
          name: 'a',
          engine: 'claude',
          sessionId: sessionId,
          status: 'active',
          project: const AgentProject(name: 'web', cwd: '/code/web'),
          terminalAvailable: true,
        ),
      ],
      conn: conn,
      storage: storage,
    )..syncClock = tester.binding.clock.now;
  }

  final WidgetTester tester;
  final String? sessionId;
  late final EdgeConn conn;
  late final AppNotifier app;
  late final TerminalSession session;
  late final _voice = edgeVoice().voice;

  /// The chat's newest page as `session_get` answers it next, whether an older one is before it, and whether it can.
  List<Map<String, dynamic>> page = [asked];
  bool hasMore = false;
  bool readable = true;
  int get pagesRead =>
      conn.requests.where((type) => type == 'session_get').length;

  /// Each page before the newest, one more always there; null where none can be asked for.
  List<Map<String, dynamic>>? older;

  /// Where set, answers each `session_get` in place of these.
  Map<String, dynamic> Function(Map<String, dynamic> asked)? pages;

  /// What went to the agent's terminal as keys.
  final List<String> keys = [];

  /// The phone's look and its text size, as [show] next draws the page.
  Brightness brightness = Brightness.dark;
  double textScale = 1;

  Future<void> open({bool isActive = true}) async {
    setPhone(tester, largePhone);
    await chatViewStore.setChatByDefault(true);
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'claude',
      send: conn.sendTerminalFrame,
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.add(utf8.decode(frame.bytes));
        }
        return true;
      },
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await show(isActive: isActive);
  }

  /// The computer, a [WatchComputer], read as the app reads it: its terminal's capabilities and its agents. Chat UI on.
  Future<WatchComputer> readsComputer() async {
    setPhone(tester, largePhone);
    await chatViewStore.setChatByDefault(true);
    final computer = (conn as WatchComputer)..app = app;
    unawaited(app.reloadMachineData('m'));
    await frames(tester);
    return computer;
  }

  /// The chat as the app opens it itself, on a [WatchComputer]: the computer read, then a person arriving on agent `a`
  /// ([AppNotifier.selectAgent]) with no session adopted. [session] is the pane's.
  Future<void> openWatched() async {
    await readsComputer();
    await show();
    unawaited(app.selectAgent('m', 'a'));
    await tester.pump();
    session = app.paneOfAgent('m', 'a')!.session!;
    // The open waits for the panel's measure, and falls back when the chat shows none.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
  }

  /// The page of [agentId], on the screen or beside the one that is.
  Future<void> show({String agentId = 'a', bool isActive = true}) async {
    await tester.pumpWidget(
      phoneApp(
        brightness: brightness,
        textScale: textScale,
        TickerMode(
          enabled: isActive,
          child: TerminalPage(
            key: ValueKey(agentId),
            notifier: app,
            machineId: 'm',
            agentId: agentId,
            voice: _voice,
            isActive: isActive,
          ),
        ),
      ),
    );
    await frames(tester);
  }

  /// The computer says it, and no frame is drawn yet.
  Future<void> told(String type, Map<String, dynamic> payload) =>
      app.handleMachineEventForTest('m', {
        'type': type,
        'agentId': 'a',
        'dbSessionId': ?sessionId,
        if (payload['replay'] == true) 'replay': true,
        'payload': {...payload, 'agentId': 'a', 'sessionId': ?sessionId},
      });

  Future<void> hear(
    String type, [
    Map<String, dynamic> payload = const {},
  ]) async {
    await told(type, payload);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// Commands the agent runs, one after another. The computer keeps their ends to itself while no terminal app is open
  /// (`TUI_ONLY_EVENTS`, cli/src/gateway/gateway.ts).
  Future<void> runsTools(Iterable<String> ids) async {
    for (final id in ids) {
      final start = toolStart(id);
      await told('tool_start', start['payload'] as Map<String, dynamic>);
    }
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// A turn that runs [tools], from its start to its end.
  Future<void> turn(Iterable<String> tools) async {
    await starts();
    await runsTools(tools);
    await ends();
  }

  Future<void> starts({bool replay = false}) => hear('turn_started', {
    'userMessage': 'Fix the header',
    if (replay) 'replay': true,
  });

  Future<void> beats([int times = 1]) async {
    for (var i = 0; i < times; i++) {
      if (i > 0) await tester.pump(beat);
      await hear('turn_heartbeat', activity('working'));
    }
  }

  Future<void> ends({bool aborted = false}) =>
      hear('turn_ended', {if (aborted) 'aborted': true});

  static Map<String, dynamic> activity(String state) => {
    'activity': {
      'state': state,
      'epoch': 'e',
      'revision': 1,
      'validForMs': state == 'working' ? 30000 : 0,
    },
  };

  /// The agent reads as [state] with no turn's heartbeat to say it.
  Future<void> reads(String state) => hear('agent_activity', activity(state));

  /// The agent's frame, with [background] on it: the commands its computer counts, or none.
  Future<void> runs(Map<String, dynamic>? background) => hear('agent_synced', {
    'agent': agentJson(
      'a',
      sessionId: sessionId,
      extra: {'background': ?background},
    ),
  });

  Future<void> drops() async {
    app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    await frames(tester);
  }

  Future<void> returns() async {
    app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await frames(tester);
  }

  /// At work: the words ([timed], or none of the turn's time), the dots and Stop, all three or none. The lists say so too
  /// when [listed].
  void works({required bool timed, bool listed = true}) {
    expect(find.text('Working…'), timed ? findsNothing : findsOneWidget);
    expect(timedWork, timed ? findsOneWidget : findsNothing);
    expect(find.byType(TypingDots), findsOneWidget);
    expect(stopButton, findsOneWidget);
    expect(app.agentIsProcessing('m', 'a'), listed, reason: 'the lists');
  }

  void rests() {
    expect(find.textContaining('Working…'), findsNothing);
    expect(find.byType(TypingDots), findsNothing);
    expect(stopButton, findsNothing);
    expect(app.agentIsProcessing('m', 'a'), isFalse, reason: 'the lists');
  }

  /// The line is lost in the middle of a turn heard from its start: its look stays as it stood (#6179), and Stop with it
  /// while the lists say so too ([listed]).
  void holds({bool listed = true}) {
    expect(timedWork, findsOneWidget);
    expect(find.byType(TypingDots), findsOneWidget);
    expect(stopButton, listed ? findsOneWidget : findsNothing);
    expect(app.agentIsProcessing('m', 'a'), listed, reason: 'the lists');
  }

  /// The turn held open for its commands alone: the look of [rests], and Stop.
  void waits() {
    expect(find.textContaining('Working…'), findsNothing);
    expect(find.byType(TypingDots), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(find.textContaining('Background'), findsNothing);
    expect(stopButton, findsOneWidget);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}
