import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';

/// How often a computer says an agent works (`TURN_HEARTBEAT_MS`, cli/src/core/turns/heartbeats.ts).
const _beat = Duration(seconds: 5);

/// Past the app's own watchdog (`turnActivityTimeout`), after which its lists no longer say an agent nothing is heard of
/// works.
const _pastWatchdog = Duration(seconds: 13);

final _stop = find.byTooltip('Stop');
final _timed = find.textContaining(RegExp(r'^Working… \d+s$'));
final _toolRuns = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byType(CircularProgressIndicator),
);
final _worked = find.textContaining(RegExp('^(Worked for|Stopped after) '));

/// Agent `a`'s chat on its own page, and the frames its computer sends as cli/src/core/turns sends them.
class _Phone {
  _Phone(this.tester, {this.sessionId = 'session-a'}) {
    conn = EdgeConn({
      'agents_list': {
        'agents': [agentJson('a', sessionId: sessionId)],
      },
      'session_get': {
        'events': [
          {
            'type': 'user_message',
            'payload': {'content': 'Fix the header'},
          },
        ],
        'hasMore': false,
      },
    })..handshaken = true;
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
    )..syncClock = tester.binding.clock.now;
  }

  final WidgetTester tester;
  final String? sessionId;
  late final EdgeConn conn;
  late final AppNotifier app;
  late final TerminalSession _session;

  /// What went to the agent's terminal as keys.
  final List<String> keys = [];

  Future<void> open() async {
    setPhone(tester, largePhone);
    await chatViewStore.setChatByDefault(true);
    _session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'claude',
      send: (_, _) async => true,
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.add(utf8.decode(frame.bytes));
        }
        return true;
      },
    );
    app.adoptSessionForTest(_session);
    await goLive(_session);
    _session.status = TerminalSessionStatus.controlling;
    final voice = edgeVoice().voice;
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(notifier: app, machineId: 'm', agentId: 'a', voice: voice),
      ),
    );
    await frames(tester);
  }

  Future<void> hear(
    String type, [
    Map<String, dynamic> payload = const {},
  ]) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'dbSessionId': ?sessionId,
      if (payload['replay'] == true) 'replay': true,
      'payload': {...payload, 'agentId': 'a', 'sessionId': ?sessionId},
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  Future<void> starts({bool replay = false}) => hear('turn_started', {
    'userMessage': 'Fix the header',
    if (replay) 'replay': true,
  });

  Future<void> beats([int times = 1]) async {
    for (var i = 0; i < times; i++) {
      if (i > 0) await tester.pump(_beat);
      await hear('turn_heartbeat', _activity('working'));
    }
  }

  Future<void> ends({bool aborted = false}) =>
      hear('turn_ended', {if (aborted) 'aborted': true});

  static Map<String, dynamic> _activity(String state) => {
    'activity': {
      'state': state,
      'epoch': 'e',
      'revision': 1,
      'validForMs': state == 'working' ? 30000 : 0,
    },
  };

  /// The agent reads as [state] with no turn's heartbeat to say it.
  Future<void> reads(String state) => hear('agent_activity', _activity(state));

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
    await goLive(_session);
    _session.status = TerminalSessionStatus.controlling;
    await frames(tester);
  }

  /// At work: the words ([timed], or none of the turn's time), the dots and Stop, all three or none. The lists say so too
  /// when [listed].
  void works({required bool timed, bool listed = true}) {
    expect(find.text('Working…'), timed ? findsNothing : findsOneWidget);
    expect(_timed, timed ? findsOneWidget : findsNothing);
    expect(find.byType(TypingDots), findsOneWidget);
    expect(_stop, findsOneWidget);
    expect(app.agentIsProcessing('m', 'a'), listed, reason: 'the lists');
  }

  void rests() {
    expect(find.textContaining('Working…'), findsNothing);
    expect(find.byType(TypingDots), findsNothing);
    expect(_stop, findsNothing);
    expect(app.agentIsProcessing('m', 'a'), isFalse, reason: 'the lists');
  }

  /// The turn held open for its commands alone: the look of [rests], and Stop.
  void waits() {
    expect(find.textContaining('Working…'), findsNothing);
    expect(find.byType(TypingDots), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(find.textContaining('Background'), findsNothing);
    expect(_stop, findsOneWidget);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

/// The chat says the agent works from the start of a turn it heard to its end, and else while the app does (#6134).
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  testWidgets(
    'opened in the middle of a turn: Working… with no time, and a Stop that stops, until the end',
    (tester) async {
      final phone = _Phone(tester);
      // The app is in Find as the turn goes on, and the chat is opened then.
      await phone.beats();
      await phone.open();
      phone.works(timed: false);

      await tester.tap(_stop);
      await tester.pump();
      expect(phone.keys, ['\x1b']);

      await phone.ends(aborted: true);
      phone.rests();
      expect(_worked, findsNothing, reason: 'its beginning was not heard');
      await phone.close();
    },
  );

  testWidgets(
    'the first heartbeat after the chat opened brings it, and those after redraw nothing',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.rests();
      final chat = phone.app.chatConversations.open('m', 'a', 'session-a');
      var redraws = 0;
      chat.addListener(() => redraws++);

      await phone.beats();
      phone.works(timed: false);
      expect(redraws, 1);
      await tester.pump(_beat);
      await phone.beats(6);
      phone.works(timed: false);
      expect(redraws, 1);
      await phone.close();
    },
  );

  testWidgets('a turn heard from its start counts, and says how long it took', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts();
    phone.works(timed: true);
    await phone.beats(4);
    phone.works(timed: true);

    await phone.ends();
    phone.rests();
    expect(_worked, findsOneWidget);
    await phone.close();
  });

  testWidgets('a turn picked back up by the computer has no time', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts(replay: true);
    phone.works(timed: false);

    await phone.ends();
    phone.rests();
    expect(_worked, findsNothing);
    await phone.close();
  });

  testWidgets('a turn that ended while the phone was away', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts();
    await tester.pump(_pastWatchdog);
    phone.works(timed: true, listed: false);

    await phone.drops();
    phone.rests();
    await phone.returns();
    await tester.pump(_beat);
    phone.rests();
    expect(_worked, findsNothing);
    await phone.close();
  });

  testWidgets(
    'lost and back in the middle of a turn: gone, then there with the next heartbeat, with no time',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.ends();
      expect(_worked, findsOneWidget);
      await phone.starts();
      phone.works(timed: true);

      await phone.drops();
      phone.rests();
      expect(_worked, findsNothing, reason: 'that was the turn before');
      await phone.returns();
      phone.rests();
      // This turn, or one after it: the heartbeat does not say.
      await phone.beats();
      phone.works(timed: false);

      await phone.ends();
      phone.rests();
      expect(_worked, findsNothing);
      await phone.close();
    },
  );

  for (final (name, away) in <(String, Future<void> Function(_Phone))>[
    (
      // Back from the background the app dials again and says only that it connects (`WsConn.forceReconnect`).
      'the app dialled again',
      (phone) async {
        phone.app.connectionStatusForTest('m', ConnectionStatus.connecting);
        await phone.returns();
      },
    ),
    (
      'the computer went off and came back, on a line that stayed',
      (phone) async {
        for (final online in [false, true]) {
          await phone.app.handleMachineEventForTest('m', {
            'type': 'node_status',
            'payload': {'online': online},
          });
        }
        await frames(phone.tester);
      },
    ),
  ]) {
    testWidgets('$name in the middle of a turn: what works then has no time', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await tester.pump(_pastWatchdog);
      phone.works(timed: true, listed: false);

      await away(phone);
      phone.rests();
      await phone.beats();
      phone.works(timed: false);
      await phone.ends();
      phone.rests();
      expect(_worked, findsNothing);
      await phone.close();
    });
  }

  testWidgets(
    "a heartbeat after the turn's end is gone with the app's own watchdog",
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.ends();
      await phone.beats();
      phone.works(timed: false);

      await tester.pump(_pastWatchdog);
      phone.rests();
      await phone.close();
    },
  );

  testWidgets(
    "the turn over and a subagent at work: at work as long as the computer says so, though no turn's end comes",
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      // An Esc ends the turn; a subagent in the background runs on (cli turnHooks.spec.ts, `subagents at work with no
      // turn open`): its heartbeats go on, and its end is told by the activity alone.
      await phone.ends(aborted: true);
      phone.rests();
      await phone.beats(6);
      phone.works(timed: false);

      await tester.tap(_stop);
      await tester.pump();
      expect(phone.keys, ['\x1b']);
      phone.works(timed: false);

      await phone.reads('idle');
      phone.rests();
      expect(_worked, findsNothing);
      await phone.close();
    },
  );

  testWidgets(
    'a question that waits past the watchdog: its turn goes on, with its time and Stop',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      // Working is withheld while the person is asked (cli turnHooks.ts `withheld`): no heartbeat.
      await phone.reads('unknown');
      await phone.hear('commander_question', {
        'requestId': 'q1',
        'questions': [
          {
            'key': 'k',
            'q': 'Which changelog?',
            'options': ['The app', 'The CLI'],
          },
        ],
      });
      await tester.pump(_pastWatchdog);
      phone.works(timed: true, listed: false);

      await phone.hear('commander_question_close', {'requestId': 'q1'});
      phone.works(timed: true, listed: false);
      await phone.beats();
      phone.works(timed: true);
      await phone.ends();
      phone.rests();
      expect(_worked, findsOneWidget);
      await phone.close();
    },
  );

  testWidgets(
    'a turn heard begin, then no heartbeat for longer than the watchdog: at work to its end',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      // A long quiet tool of an engine whose screen can't say it works (OpenCode, Cursor): the heartbeats stop once the
      // last evidence is 30 s old (`WORK_EVIDENCE_MS`, cli/src/lib/turnActivity.ts).
      await phone.beats(6);
      await phone.reads('unknown');
      await tester.pump(const Duration(minutes: 5));
      phone.works(timed: true, listed: false);

      await phone.ends();
      phone.rests();
      expect(_worked, findsOneWidget);
      await phone.close();
    },
  );

  testWidgets(
    "cancelled from another app: gone with the computer's word that it is idle, though no turn's end comes",
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.beats();
      await phone.hear('tool_start', {
        'id': 't',
        'tool': 'Bash',
        'input': 'make',
      });
      expect(_toolRuns, findsOneWidget);
      var ended = 0;
      phone.app.onTurnEnded = (_) => ended++;
      // Such a cancel tells every window the activity alone (cli/src/core/turns/cancel.ts).
      await phone.reads('idle');
      expect(_toolRuns, findsNothing);
      expect(ended, 0, reason: 'no turn is announced as finished');
      phone.rests();
      expect(_worked, findsNothing);

      await phone.starts();
      phone.works(timed: true);
      // Told idle a moment before its end: the time is still said.
      await phone.reads('idle');
      await phone.ends();
      phone.rests();
      expect(_worked, findsOneWidget);
      await phone.close();
    },
  );

  testWidgets("idle said after a turn's end redraws nothing", (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts();
    await phone.hear('tool_start', {'id': 't', 'tool': 'Bash'});
    await phone.ends();
    var redraws = 0;
    phone.app.addListener(() => redraws++);
    phone.app.chatConversations
        .open('m', 'a', 'session-a')
        .addListener(() => redraws++);

    await phone.reads('idle');
    expect(redraws, 0);
    phone.rests();
    expect(_worked, findsOneWidget);
    await phone.close();
  });

  // Codex's own server can say a turn that is open, and has said nothing for 30 s, rests (cli/src/lib/turnActivity.ts
  // `check`): what it does next is told by a heartbeat, as no turn starts.
  testWidgets(
    'idle said of a turn that goes on: at work again with its next heartbeat',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.beats();
      await phone.reads('idle');
      phone.rests();

      await phone.beats();
      phone.works(timed: true);
      await phone.ends();
      phone.rests();
      expect(_worked, findsOneWidget);
      await phone.close();
    },
  );

  testWidgets("idle leaves an engine's own dialog, which outlives its turn", (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts();
    await phone.hear('commander_question', {
      'requestId': 'd1',
      'questions': <Object>[],
      'dialog': 'signin',
      'line': 'Sign in to go on',
    });

    await phone.reads('idle');
    phone.rests();
    expect(phone.app.questionFor('m', 'a')?.requestId, 'd1');
    await phone.close();
  });

  // Esc twice within a second opens Claude Code's rewind, and the chat shows nothing of it.
  testWidgets(
    'Stop again within a second, there or in the sheet, sends no second Esc',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await tester.tap(_stop);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.tap(_stop);
      await tester.pump(const Duration(milliseconds: 100));
      expect(phone.keys, ['\x1b']);
      await tester.tap(find.byKey(const ValueKey('terminal-title')));
      await frames(tester);
      await tester.tap(find.text('Interrupt'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys, ['\x1b']);

      await frames(tester);
      await tester.tap(_stop);
      await tester.pump();
      expect(phone.keys, ['\x1b', '\x1b']);
      await phone.close();
    },
  );

  testWidgets('Stop again while the terminal is taken back sends one Esc', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.starts();
    phone._session.status = TerminalSessionStatus.takenOver;
    await tester.tap(_stop);
    await tester.pump(const Duration(milliseconds: 1500));
    await tester.tap(_stop);
    await tester.pump(const Duration(milliseconds: 1500));
    expect(phone.keys, isEmpty);

    await goLive(phone._session);
    phone._session.status = TerminalSessionStatus.controlling;
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));
    expect(phone.keys, ['\x1b']);
    await phone.close();
  });

  // Background (#6127). Antigravity holds its turn open while only its commands run, and its heartbeats go on.
  testWidgets(
    'a turn held open for its commands alone: the look of idle and a Stop that stops, and Working… once the count goes',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      // The count stands on the machine's list.
      await phone.app.syncAgentsForTest('m');
      await phone.starts();
      await phone.beats();
      phone.works(timed: true);

      await phone.runs({'count': 1, 'waits': true});
      phone.waits();
      await phone.beats(3);
      phone.waits();
      await tester.tap(_stop);
      await tester.pump();
      expect(phone.keys, ['\x1b']);

      await phone.runs(null);
      phone.works(timed: true);
      await phone.runs({'count': 1, 'waits': true});
      phone.waits();
      // The wait is over, and the command runs along with the turn.
      await phone.runs({'count': 1});
      phone.works(timed: true);

      await phone.ends();
      phone.rests();
      expect(_worked, findsOneWidget);
      await phone.close();
    },
  );

  testWidgets(
    'a held turn the chat did not hear begin: Stop comes with its heartbeat and goes with its end',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.app.syncAgentsForTest('m');
      await phone.runs({'count': 1, 'waits': true});
      phone.rests();

      final chat = phone.app.chatConversations.open('m', 'a', 'session-a');
      var redraws = 0;
      chat.addListener(() => redraws++);
      await phone.beats();
      phone.waits();
      expect(redraws, 1);

      // No turn's end comes: the app's own watchdog ends it.
      await tester.pump(_pastWatchdog);
      phone.rests();
      expect(redraws, 2);
      await phone.close();
    },
  );

  testWidgets('a count beside a turn at work stays Working…', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.app.syncAgentsForTest('m');
    // Left by the turn before, and still on the frame as the next begins.
    await phone.runs({'count': 1});
    phone.rests();
    await phone.starts();
    phone.works(timed: true);
    await phone.runs({'count': 2});
    await phone.beats(2);
    phone.works(timed: true);
    // Heard begin, and nothing proves it meanwhile.
    await tester.pump(_pastWatchdog);
    phone.works(timed: true, listed: false);

    await phone.ends();
    phone.rests();
    await phone.close();
  });

  testWidgets('an agent with no session yet', (tester) async {
    final phone = _Phone(tester, sessionId: null);
    await phone.open();
    phone.rests();
    await phone.starts();
    phone.works(timed: true);
    await phone.beats(4);
    phone.works(timed: true);
    await phone.ends();
    phone.rests();
    expect(
      phone.app.chatConversations.open('m', 'a', null).load,
      ChatLoad.loaded,
    );
    await phone.close();
  });
}
