import 'dart:async';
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
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../app_lifecycle_fixture.dart' show lifecycleTo;
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_fixture.dart' show ChatGlass, answer, chatEvent, chatRows;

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

Finder _mark(IconData icon) => find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byIcon(icon),
);
final _check = _mark(LucideIcons.check), _dot = _mark(LucideIcons.dot);

final _asked = chatEvent('user_message', {'content': 'Fix the header'});
Map<String, dynamic> _toolStart(String id) => chatEvent('tool_start', {
  'id': id,
  'tool': 'Bash',
  'input': {'command': '$id make'},
});
Map<String, dynamic> _toolEnd(String id) => chatEvent('tool_end', {'id': id});

/// A turn as its page has it, with each tool's end.
List<Map<String, dynamic>> _turn(Iterable<String> tools) => [
  _asked,
  for (final id in tools) ...[_toolStart(id), _toolEnd(id)],
  answer('Done.'),
];

/// Agent `a`'s chat on its own page, and the frames its computer sends as cli/src/core/turns sends them.
class _Phone {
  _Phone(this.tester, {this.sessionId = 'session-a'}) {
    conn = EdgeConn(
      {
        'agents_list': {
          'agents': [agentJson('a', sessionId: sessionId)],
        },
      },
      (type, payload) => type != 'session_get'
          ? null
          : readable
          ? {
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
    )..syncClock = tester.binding.clock.now;
  }

  final WidgetTester tester;
  final String? sessionId;
  late final EdgeConn conn;
  late final AppNotifier app;
  late final TerminalSession _session;
  late final _voice = edgeVoice().voice;

  /// The chat's newest page as `session_get` answers it next, whether an older one is before it, and whether it can.
  List<Map<String, dynamic>> page = [_asked];
  bool hasMore = false;
  bool readable = true;
  int get pagesRead =>
      conn.requests.where((type) => type == 'session_get').length;

  /// Each page before the newest, one more always there; null where none can be asked for.
  List<Map<String, dynamic>>? older;

  /// What went to the agent's terminal as keys.
  final List<String> keys = [];

  Future<void> open({bool isActive = true}) async {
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
    await show(isActive: isActive);
  }

  /// The agent's page, on the screen or beside the one that is.
  Future<void> show({bool isActive = true}) async {
    await tester.pumpWidget(
      phoneApp(
        TickerMode(
          enabled: isActive,
          child: TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            voice: _voice,
            isActive: isActive,
          ),
        ),
      ),
    );
    await frames(tester);
  }

  Future<void> _told(String type, Map<String, dynamic> payload) =>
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
    await _told(type, payload);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// Commands the agent runs, one after another. The computer keeps their ends to itself while no terminal app is open
  /// (`TUI_ONLY_EVENTS`, cli/src/gateway/gateway.ts).
  Future<void> runsTools(Iterable<String> ids) async {
    for (final id in ids) {
      final start = _toolStart(id);
      await _told('tool_start', start['payload'] as Map<String, dynamic>);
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

  // #6163: the end the computer kept back is in the page of the conversation.
  group('a command seen live has its mark once the turn is over:', () {
    // The chat's first page is one read of every count here.
    void marked(_Phone phone, {int marks = 1, required int reads}) {
      expect(_check, findsNWidgets(marks));
      expect(_dot, findsNothing);
      expect(phone.pagesRead, reads);
    }

    /// Opens the newest run of [count] tools: their marks are in its lines. The list builds its newest row first.
    Future<void> opensRun(WidgetTester tester, int count) async {
      await tester.tap(find.text('Ran $count commands').first);
      await frames(tester);
    }

    testWidgets('its check mark', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.runsTools(['t']);
      phone.page = _turn(['t']);
      await phone.beats();
      expect(_check, findsNothing);
      expect(phone.pagesRead, 1, reason: 'not while the turn runs');

      await phone.ends();
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets('after a cancel, told by the word idle alone', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.runsTools(['t']);
      phone.page = _turn(['t']);
      await phone.reads('idle');
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets('after a turn that ended out of reach', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.runsTools(['t']);
      phone.page = _turn(['t']);
      await phone.drops();
      expect(phone.pagesRead, 1);

      await phone.returns();
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets(
      'back in reach in the middle of a turn: one read at once, and one at its end',
      (tester) async {
        final phone = _Phone(tester);
        await phone.open();
        await phone.starts();
        await phone.runsTools(['t']);
        phone.page = [_asked, _toolStart('t')];
        await phone.drops();
        await phone.returns();
        expect(phone.pagesRead, 2);

        await phone.beats(2);
        expect(phone.pagesRead, 2);
        phone.page = _turn(['t']);
        await phone.ends();
        marked(phone, reads: 3);
        await phone.close();
      },
    );

    testWidgets('an end told twice, and idle after it: one read', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.runsTools(['t']);
      phone.page = _turn(['t']);
      // Both before the page is there.
      await phone._told('turn_ended', {});
      await phone._told('turn_ended', {});
      await phone.ends();
      await phone.reads('idle');
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets(
      'two turns while the chat was not shown: none, then one as it is',
      (tester) async {
        final phone = _Phone(tester);
        await phone.open();
        await chatViewStore.setShowsChat('m', 'a', false);
        await frames(tester);
        await phone.turn(['t']);
        await phone.turn(['u']);
        phone.page = [
          ..._turn(['t']),
          ..._turn(['u']),
        ];
        expect(phone.pagesRead, 1);

        await chatViewStore.setShowsChat('m', 'a', true);
        await frames(tester);
        marked(phone, marks: 2, reads: 2);
        await phone.close();
      },
    );

    testWidgets('beside the page on the screen: none, then one', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.show(isActive: false);
      await phone.turn(['t']);
      phone.page = _turn(['t']);
      expect(phone.pagesRead, 1);

      await phone.show();
      marked(phone, reads: 2);
      await phone.close();
    });

    // Shorter than the screen, it asks for the pages before it too.
    testWidgets('beside the page on the screen, and short: as it comes there, '
        'the newest page, and only then those before it', (tester) async {
      final phone = _Phone(tester)
        ..hasMore = true
        ..older = _turn(['older']);
      await phone.open(isActive: false);
      await phone.turn(['t']);
      phone.page = _turn(['t']);
      expect(phone.pagesRead, 1);

      await phone.show();
      await frames(tester, count: 12);
      final asked = [
        for (final read in phone.conn.payloads['session_get']!) read['before'],
      ];
      expect(asked.take(2), [null, null]);
      expect(asked.skip(2), isNot(contains(null)));
      expect(asked.length, greaterThan(2));
      await phone.close();
    });

    testWidgets('under another page: none, then one as that one closes', (
      tester,
    ) async {
      final phone = _Phone(tester);
      await phone.open();
      final navigator = tester.state<NavigatorState>(find.byType(Navigator));
      unawaited(
        navigator.push(
          MaterialPageRoute<void>(builder: (_) => const Scaffold()),
        ),
      );
      await frames(tester);
      await phone.turn(['t']);
      phone.page = _turn(['t']);
      expect(phone.pagesRead, 1);

      navigator.pop();
      await frames(tester);
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets('in the background: none, then one', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.starts();
      await phone.runsTools(['t']);
      phone.page = _turn(['t']);
      lifecycleTo(AppLifecycleState.paused);
      await phone.ends();
      expect(phone.pagesRead, 1);

      lifecycleTo(AppLifecycleState.resumed);
      await frames(tester);
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets(
      "a read that fails changes nothing, and the next turn's end asks again",
      (tester) async {
        final phone = _Phone(tester);
        await phone.open();
        phone.readable = false;
        await phone.turn(['t']);
        await phone.reads('idle');
        expect(find.text('t make'), findsOneWidget);
        expect(_dot, findsOneWidget);
        expect(find.text('Retry'), findsNothing);
        expect(phone.pagesRead, 2);

        phone
          ..readable = true
          ..page = [
            ..._turn(['t']),
            ..._turn([]),
          ];
        await phone.turn([]);
        marked(phone, reads: 3);
        await phone.close();
      },
    );

    testWidgets(
      "a tool the page ends on is asked for once more, at the next turn's end",
      (tester) async {
        final phone = _Phone(tester);
        await phone.open();
        phone.page = [_asked, _toolStart('t'), _toolStart('u')];
        await phone.turn(['t', 'u']);
        await phone.reads('idle');
        await opensRun(tester, 2);
        expect(_dot, findsNWidgets(2));
        expect(phone.pagesRead, 2);

        // The end of `t` never comes: the conversation went on past it.
        phone.page = [...phone.page, _toolEnd('u'), ..._turn([])];
        for (var turn = 0; turn < 2; turn++) {
          await phone.turn([]);
          expect(_dot, findsOneWidget);
          expect(_check, findsOneWidget);
          expect(phone.pagesRead, 3);
        }
        await phone.close();
      },
    );

    // A sub-agent's: it is told live, and is in no page of the conversation.
    testWidgets(
      'a tool no page holds goes with the read, and asks for no other; whoever reads further up stays there',
      (tester) async {
        final phone = _Phone(tester)..page = chatRows(40);
        await phone.open();
        await phone.starts();
        await phone.runsTools(['t', 'sub']);
        final glass = ChatGlass(tester);
        await glass.up(400);
        final was = glass.lines;
        phone.page = [
          ...chatRows(40),
          ..._turn(['t']),
        ];
        await phone.ends();
        glass.still(was);
        await frames(tester);
        glass.still(was);
        expect(phone.pagesRead, 2);

        await glass.down();
        expect(find.text('sub make'), findsNothing);
        expect(_check, findsOneWidget);
        await phone.turn([]);
        expect(phone.pagesRead, 2);
        await phone.close();
      },
    );

    List<String> tools(int count) => [for (var i = 0; i < count; i++) 't$i'];

    testWidgets('a turn of 100 tools: one read', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.page = _turn(tools(100));
      await phone.turn(tools(100));
      await opensRun(tester, 100);
      expect(_check, findsWidgets);
      expect(_dot, findsNothing);
      expect(phone.pagesRead, 2);
      await phone.close();
    });

    testWidgets('a turn of 101 tools: no read', (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.turn(tools(101));
      await opensRun(tester, 101);
      expect(_check, findsNothing);
      expect(_dot, findsWidgets);
      expect(phone.pagesRead, 1);
      await phone.close();
    });

    // A page is 80 records and on to the start of that turn: after a short one it has the long one too.
    testWidgets(
      'after a turn of 101 tools: no read for a short one, one for a turn that fills the page',
      (tester) async {
        final phone = _Phone(tester);
        await phone.open();
        await phone.turn(tools(101));
        await phone.turn(['t']);
        expect(phone.pagesRead, 1);

        final fills = [for (var i = 0; i < 40; i++) 'u$i'];
        phone.page = _turn(fills);
        await phone.turn(fills);
        await opensRun(tester, 40);
        expect(_check, findsWidgets);
        expect(phone.pagesRead, 2);
        await phone.close();
      },
    );

    // Claude Code's page doesn't begin at a message given in the middle of a turn (`claudePageLine`,
    // cli/src/engines/claude/normalize.ts).
    testWidgets(
      'after a turn of 101 tools with a message in the middle of it: no read for a short one, one for a turn that fills the page',
      (tester) async {
        final all = tools(101);
        final phone = _Phone(tester)
          ..page = [
            ..._turn(all.take(61)),
            chatEvent('user_message', {'content': 'And the footer'}),
            ..._turn(all.skip(61)).skip(1),
          ]
          ..hasMore = true;
        await phone.open();
        await phone.turn(['t']);
        expect(phone.pagesRead, 1);
        expect(_dot, findsOneWidget);

        final fills = [for (var i = 0; i < 40; i++) 'u$i'];
        phone.page = _turn(fills);
        await phone.turn(fills);
        await opensRun(tester, 40);
        expect(_check, findsWidgets);
        expect(phone.pagesRead, 2);
        await phone.close();
      },
    );

    // Near the end the message is still one a page may begin at; the page read then goes on past it.
    testWidgets(
      'a message in the middle of a long turn that the page read again went on past: no read for the next short turn',
      (tester) async {
        final all = tools(100), more = [for (var i = 0; i < 10; i++) 'u$i'];
        final phone = _Phone(tester)
          ..page = [
            ..._turn(all.take(70)),
            chatEvent('user_message', {'content': 'And the footer'}),
            ..._turn(all.skip(70)).skip(1),
          ]
          ..hasMore = true;
        await phone.open();
        phone.page = [...phone.page, ..._turn(more)];
        await phone.turn(more);
        expect(phone.pagesRead, 2);

        await phone.turn(['t']);
        expect(phone.pagesRead, 2);
        expect(_dot, findsOneWidget);
        await phone.close();
      },
    );

    // A turn, and more after it than a page holds.
    List<Map<String, dynamic>> farBack(Iterable<String> tools) => [
      ..._turn(tools),
      for (var i = 0; i < 45; i++) ..._turn([]),
    ];

    // Some computers have no pages of a conversation, and answer with all of it each time (`wholeHistoryPage`,
    // cli/src/engines/others/transcripts.ts).
    testWidgets(
      'a chat that comes whole, 101 tools far back in it: no read after a short turn',
      (tester) async {
        final phone = _Phone(tester)..page = farBack(tools(101));
        await phone.open();
        phone.page = [
          ...phone.page,
          ..._turn(['t']),
        ];
        await phone.turn(['t']);
        expect(phone.pagesRead, 1);
        expect(_dot, findsOneWidget);
        await phone.close();
      },
    );

    testWidgets('one as long, from a computer that pages: one read', (
      tester,
    ) async {
      final phone = _Phone(tester)
        ..page = farBack(tools(101))
        ..hasMore = true;
      await phone.open();
      phone.page = [
        ...phone.page,
        ..._turn(['t']),
      ];
      await phone.turn(['t']);
      marked(phone, reads: 2);
      await phone.close();
    });

    testWidgets('one that comes whole with few tools: one read', (
      tester,
    ) async {
      final phone = _Phone(tester)..page = farBack(tools(2));
      await phone.open();
      phone.page = [
        ...phone.page,
        ..._turn(['t']),
      ];
      await phone.turn(['t']);
      marked(phone, reads: 2);
      await phone.close();
    });
  });
}
