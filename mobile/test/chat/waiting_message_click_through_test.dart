import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_place.dart' show ChatRows;
import 'package:harness_mobile/chat/chat_transcript.dart'
    show ChatConversations;
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/waiting_messages_store.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestTimeout;
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import '../agent_pager_fixture.dart' show goLive;
import '../app_lifecycle_fixture.dart' show lifecycleTo;
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart'
    show
        ScriptedConn,
        ViewerRig,
        agentJson,
        capabilities,
        remoteMachine,
        viewerApp;
import '../voice_fakes.dart';
import 'chat_fixture.dart' show ChatGlass, chatRows;

const _text = 'also update the changelog';

/// Harness's own reason, as the core says it (cli/src/lib/messageHolds.ts).
const _reason =
    'Claude Code asked for permission just as your message was typed. Answer it, and your message is '
    'sent.';
const _mayNotBeSent = 'This may not have been sent. Check the agent first.';
const _waitingToSend = 'Waiting to send';
const _inPrompt =
    "Your message still waits in Codex's prompt. Press Enter in its terminal to send it, or clear it there.";

const _stopped = <String, dynamic>{
  'status': 'stopped',
  'terminal': {'available': false},
};
const _starting = <String, dynamic>{
  'launch': {'state': 'starting'},
};

final _box = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(TextField),
);
final _waiting = find.text('Waiting');
final _check = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byIcon(LucideIcons.check),
);

/// The reads of a conversation: its end, with dates, where what waits is looked for; and the chat's newest page.
const _end = 'session_tail', _page = 'session_get';

/// The words as the chat shows them, not those in the message box.
Finder _bubble(String text) => find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.text(text),
);

/// The computer `m` with its agent `a`, whichever app looks at it.
class _Computer {
  _Computer({this.engine = 'claude', this.outcomes = true});

  final String engine;

  /// Whether it says what became of a message.
  final bool outcomes;

  bool onAccount = true, hasAgent = true;

  /// What it says of its agent beside the usual.
  Map<String, dynamic> says = const {};

  /// What the agent's screen shows it at, and whether something is being typed into it.
  String pane = 'idle';
  bool typedInto = false;
  int panesAsked = 0, endsRead = 0;

  /// While set, the chat's page is still being read; and whether it can be.
  Completer<void>? reading;
  bool readable = true;

  /// The conversation is longer than its newest page, and the page before that is on its way until this completes.
  Completer<void>? older;

  /// How long an answer about the conversation, as it was when asked, is on its way; and whether its end is told at all.
  Duration lag = Duration.zero;
  bool endReadable = true;

  Future<void> _onItsWay() async {
    if (lag > Duration.zero) await Future<void>.delayed(lag);
  }

  List<Map<String, dynamic>> events = [
    _line('Fix the header'),
    {
      'type': 'text_delta',
      'payload': {'content': 'Fixed.'},
    },
  ];
  final List<({String ask, DateTime at})> _asks = [];

  static Map<String, dynamic> _line(String text) => {
    'type': 'user_message',
    'payload': {'content': text},
  };

  /// [text] is in the agent's conversation, from [at] on.
  void has(String text, DateTime at) {
    events.add(_line(text));
    _asks.add((ask: text, at: at));
  }

  Map<String, dynamic> get agent => agentJson(
    'a',
    engine: engine,
    sessionId: 'session-a',
    extra: {
      'createdAt': '2026-12-24T09:00:00.000Z',
      'closeSupported': true,
      ...says,
    },
  );

  void answer(ScriptedConn conn, DateTime Function() now) {
    conn.answers.addAll({
      'agents_list': (_) => {
        'agents': [if (hasAgent) agent, agentJson('b')],
      },
      'terminal_capabilities': (_) {
        final said = capabilities();
        (said['features'] as Map)['messageOutcome'] = outcomes;
        return said;
      },
      'session_get': (asked) async {
        if (asked['before'] != null) {
          await older?.future;
          return {
            'events': [_line('Add a page')],
            'hasMore': false,
          };
        }
        await reading?.future;
        final had = [...events];
        await _onItsWay();
        return readable
            ? {
                'events': had,
                'hasMore': older != null,
                if (older != null) 'oldestCursor': 'first',
              }
            : {'error': 'timeout'};
      },
      'session_tail': (_) async {
        endsRead++;
        if (!endReadable) {
          await Future<void>.delayed(const Duration(seconds: 4));
          throw const WsRequestTimeout('session_tail');
        }
        final had = [..._asks];
        await _onItsWay();
        return {
          'rows': [
            for (final (turn, row) in had.indexed)
              {
                'turn': turn,
                'at': row.at.millisecondsSinceEpoch,
                'ask': row.ask,
                'answer': '',
                'tools': '',
              },
          ],
          'hasMore': false,
          'total': had.length,
          'now': now().millisecondsSinceEpoch,
        };
      },
      'agent_close': (payload) {
        if (payload['mode'] != 'inspect') return {'closed': true};
        panesAsked++;
        return {'activity': pane, if (typedInto) 'inputUnderWay': true};
      },
      'agent_restart': (_) => {'agent': agent, 'resumed': true},
    });
  }
}

/// The app on the phone, from its launch: the agent `a` of [computer], open as chat.
class _Phone {
  _Phone(this.tester, this.computer, [MemorySnapshotStore? file])
    : file = file ?? MemorySnapshotStore();

  final WidgetTester tester;
  final _Computer computer;

  /// The file the messages that wait are in, on the phone's disk.
  final MemorySnapshotStore file;

  late final ViewerRig rig = viewerApp(
    waitingMessages: WaitingMessagesStore(file),
  );
  late final _voice = edgeVoice();

  /// While set, a terminal that closes is still on its way out.
  Completer<bool>? closing;

  AppNotifier get app => rig.app;
  ScriptedConn get conn => rig.conn('m');
  TerminalSession get session => app.paneOfAgent('m', 'a')!.session!;
  String get boxText => tester.widget<TextField>(_box).controller!.text;
  DateTime get now => tester.binding.clock.now();

  List<Object?> get kept => [
    if (file.contents case final contents?)
      for (final message in (jsonDecode(contents) as Map)['messages'] as List)
        (message as Map)['text'],
  ];

  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload,
  ];

  /// The app opens, signed in, and its computer answers.
  Future<void> launch() async {
    app
      ..syncClock = tester.binding.clock.now
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    computer.answer(conn, () => now);
    rig.api.onMachines = () async => [
      if (computer.onAccount) remoteMachine('m'),
    ];
    unawaited(app.bootstrap());
    await tester.pump();
    await tester.pump();
    if (computer.onAccount) {
      app.connectionStatusForTest('m', ConnectionStatus.connected);
    }
    await tester.pump();
    await tester.pump();
  }

  Future<void> show() async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: computer.engine,
      send: (type, payload) async {
        if (type == 'terminal_close') await closing?.future;
        return conn.sendTerminalFrame(type, payload);
      },
      sendBinary: (_) async => true,
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await tester.pumpWidget(page());
    await frames(tester);
  }

  Widget page() => phoneApp(
    TerminalPage(
      notifier: app,
      machineId: 'm',
      agentId: 'a',
      voice: _voice.voice,
    ),
  );

  Future<void> hide() => tester.pumpWidget(const SizedBox());

  /// The app closes. What ran in it ends.
  Future<void> close() async {
    await hide();
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }

  Future<void> send(String text) async {
    final before = messages.length;
    await tester.enterText(_box, text);
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump();
    expect(messages, hasLength(before + 1), reason: 'the message left');
    expect(messages.last['content'], text);
  }

  Future<void> inMenu(String label) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
    await tester.tap(find.text(label));
    await frames(tester);
  }

  /// The keyboard comes up over the terminal, its Return is pressed, and it goes down.
  Future<void> enterInTerminal() async {
    await tester.tapAt(
      tester.getTopLeft(find.byType(TerminalView)) + const Offset(40, 60),
    );
    await frames(tester);
    raiseKeyboard(tester);
    await frames(tester);
    await tester.testTextInput.receiveAction(TextInputAction.newline);
    await tester.pump(const Duration(milliseconds: 50));
    expect(app.sentMessages.line('m', 'a'), isNull, reason: 'Enter was heard');
    await tester.tap(find.text('▾'));
    lowerKeyboard(tester);
    await frames(tester);
  }

  /// [text] goes into the agent's own queue.
  Future<void> queue(String text) async {
    await send(text);
    await outcome('sent');
  }

  /// What the computer says became of the last message.
  Future<void> outcome(String state, [String? words]) =>
      event('message_outcome', {
        'messageId': messages.last['messageId'],
        'state': state,
        'message': ?words,
      });

  Future<void> event(
    String type,
    Map<String, dynamic> payload, {
    bool replay = false,
  }) async {
    await told(type, payload, replay: replay);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// The computer says it, and no frame is drawn yet.
  Future<void> told(
    String type,
    Map<String, dynamic> payload, {
    bool replay = false,
  }) => app.handleMachineEventForTest('m', {
    'type': type,
    if (replay) 'replay': true,
    'agentId': 'a',
    'dbSessionId': 'session-a',
    'payload': {...payload, if (replay) 'replay': true},
  });

  /// The agent runs [command] to its end, which its computer keeps to itself while no terminal app is open
  /// (`TUI_ONLY_EVENTS`, cli/src/gateway/gateway.ts).
  Future<void> runs(String command) {
    final start = {
      'id': command,
      'tool': 'Bash',
      'input': {'command': command},
    };
    computer.events.addAll([
      {'type': 'tool_start', 'payload': start},
      {
        'type': 'tool_end',
        'payload': {'id': command},
      },
    ]);
    return told('tool_start', start);
  }

  Future<void> answers(String text) {
    final said = {'content': text};
    computer.events.add({'type': 'text_delta', 'payload': said});
    return told('text_delta', said);
  }

  /// What was read of the agent's conversation since [conn]'s requests were cleared, in that order.
  List<String> get reads => [
    for (final (type, payload) in conn.requests)
      if ({_end, _page}.contains(type) && payload['sessionId'] == 'session-a')
        type,
  ];

  /// Looks at every frame of the next [time]: each of [sent] is in it once, in its place or waiting, as soon as the chat
  /// has lines at all.
  Future<void> everyFrameHas(
    List<String> sent, {
    Duration time = const Duration(seconds: 1),
  }) async {
    const frame = Duration(milliseconds: 10);
    var drawn = 0, more = 0, fewer = 0;
    for (var gone = Duration.zero; gone < time; gone += frame) {
      await tester.pump(frame);
      if (find.byType(ChatRows).evaluate().isEmpty) continue;
      drawn++;
      final over = [
        for (final text in {...sent})
          _bubble(text).evaluate().length -
              sent.where((one) => one == text).length,
      ];
      if (over.any((count) => count > 0)) more++;
      if (over.any((count) => count < 0)) fewer++;
    }
    expect(drawn, greaterThan(0), reason: 'the chat has lines');
    expect(
      (twice: more, missing: fewer),
      (twice: 0, missing: 0),
      reason: 'of $drawn frames',
    );
  }

  /// A turn begins with [text].
  Future<void> turnStarts(String text) {
    computer.has(text, now);
    return event('turn_started', {'userMessage': text});
  }

  /// The agent reads [text] in the middle of its turn.
  Future<void> takesIn(String text) {
    computer.has(text, now);
    return event('user_message', {'content': text});
  }

  Future<void> turnEnds({bool stopped = false}) =>
      event('turn_ended', {if (stopped) 'aborted': true});

  Future<void> isSeen(String state) => event('agent_activity', {
    'activity': {'state': state},
  });

  /// The computer says its agent anew, [says] with it.
  Future<void> isNow(Map<String, dynamic> says) {
    computer.says = says;
    return event('agent_synced', {'agent': computer.agent});
  }

  /// The phone's line to the computer goes, and comes back with its terminal.
  Future<void> dropAndReconnect() async {
    app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    await tester.pump(const Duration(milliseconds: 100));
    app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await frames(tester);
  }

  /// [text] is in the chat once and says it waits, and nowhere else.
  void waits([String text = _text]) {
    expect(_bubble(text), findsOneWidget);
    expect(_waiting, findsOneWidget);
    expect(find.text(_waitingToSend), findsNothing);
    expect(boxText, isEmpty);
    expect(find.text(_mayNotBeSent), findsNothing);
  }

  /// The chat has no lines to show it in: over the message box is that it waits.
  void waitsOverBox([String text = _text]) {
    expect(_bubble(text), findsNothing);
    expect(_waiting, findsNothing);
    expect(find.text(_waitingToSend), findsOneWidget);
    expect(boxText, isEmpty);
  }

  /// [text] is a line of the conversation as any other.
  void isRead([String text = _text]) {
    expect(_bubble(text), findsOneWidget);
    expect(_waiting, findsNothing);
    expect(boxText, isEmpty);
    expect(find.text(_mayNotBeSent), findsNothing);
  }

  /// [texts] are in the agent's own prompt, and the line says so: each is in the chat once, with no wait.
  void isLeft(List<String> texts) {
    for (final text in texts) {
      expect(_bubble(text), findsOneWidget);
    }
    expect(_waiting, findsNothing);
    expect(boxText, isEmpty);
    expect(find.text(_mayNotBeSent), findsNothing);
    expect(find.text(_inPrompt), findsOneWidget);
    expect(find.textContaining('Stopped after'), findsNothing);
  }

  /// [text] is the person's again, with the line that says why.
  void isBack([String text = _text]) {
    expect(_bubble(text), findsNothing);
    expect(_waiting, findsNothing);
    expect(boxText, text);
    expect(find.text(_mayNotBeSent), findsOneWidget);
  }
}

/// A message the agent has not read yet: what the person sees of it, from Send on (#6149).
void main() {
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
  });
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(
    WidgetTester tester, [
    _Computer? computer,
    MemorySnapshotStore? file,
  ]) async {
    setPhone(tester, largePhone);
    final phone = _Phone(tester, computer ?? _Computer(), file);
    await phone.launch();
    await phone.show();
    return phone;
  }

  /// One more, sent while the agent works, in the agent's own queue.
  Future<_Phone> openWithOneQueued(
    WidgetTester tester, [
    _Computer? computer,
  ]) async {
    final phone = await open(tester, computer);
    await phone.turnStarts('Fix the page');
    await phone.queue(_text);
    phone.waits();
    return phone;
  }

  group('sent while the agent works, it waits in the chat until it is read', () {
    testWidgets('as the next turn', (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('Fix the page');
      await phone.send(_text);
      phone.waits();
      await phone.outcome('sent');
      await tester.pump(const Duration(seconds: 3));
      phone.waits();
      await phone.turnEnds();
      phone.waits();
      await phone.turnStarts(_text);
      phone.isRead();
      expect(phone.kept, isEmpty);
      await phone.close();
    });

    testWidgets('in the middle of the turn', (tester) async {
      final phone = await openWithOneQueued(tester);
      await phone.takesIn(_text);
      phone.isRead();
      await phone.close();
    });

    testWidgets('after Stop, with no "Stopped after" over it', (tester) async {
      final phone = await openWithOneQueued(tester);
      await phone.turnEnds(stopped: true);
      phone.waits();
      expect(find.textContaining('Stopped after'), findsNothing);
      await phone.turnStarts(_text);
      phone.isRead();
      await phone.close();
    });

    testWidgets('after Stop, as Claude Code tells it: no end of the turn', (
      tester,
    ) async {
      final phone = await openWithOneQueued(tester);
      await phone.isSeen('idle');
      await phone.event('tool_end', {'id': 'one'});
      phone.waits();
      await phone.turnStarts(_text);
      phone.isRead();
      await phone.turnEnds();
      await tester.pump(const Duration(minutes: 5));
      phone.isRead();
      expect(find.textContaining('Stopped after'), findsNothing);
      expect(phone.computer.panesAsked, 0);
      await phone.close();
    });

    testWidgets('each by its own line, two the same', (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('Fix the page');
      await phone.queue('go on');
      await phone.queue('go on');
      expect(_bubble('go on'), findsNWidgets(2));
      expect(_waiting, findsNWidgets(2));
      await phone.takesIn('go on');
      expect(_bubble('go on'), findsNWidgets(2));
      expect(_waiting, findsOneWidget);
      await phone.takesIn('go on');
      expect(_bubble('go on'), findsNWidgets(2));
      expect(_waiting, findsNothing);
      await phone.close();
    });

    testWidgets('not by a start said again, in the same words', (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('go on');
      await phone.queue('go on');
      await phone.event('turn_started', {'userMessage': 'go on'}, replay: true);
      expect(_bubble('go on'), findsNWidgets(2));
      expect(_waiting, findsOneWidget);
      await phone.close();
    });

    testWidgets('right after its turn began in the same words', (tester) async {
      final phone = await open(tester, _Computer(engine: 'openclaw'));
      await phone.turnStarts('go on');
      await phone.queue('go on');
      await tester.pump(const Duration(seconds: 3));
      expect(_waiting, findsOneWidget);
      await phone.takesIn('go on');
      expect(_bubble('go on'), findsNWidgets(2));
      expect(_waiting, findsNothing);
      await phone.close();
    });

    for (final engine in ['agy', 'copilot']) {
      testWidgets('not by its start said again by $engine', (tester) async {
        final phone = await open(tester, _Computer(engine: engine));
        await phone.send('go on');
        await phone.turnStarts('go on');
        await phone.event('user_message', {'content': 'go on'});
        phone.isRead('go on');
        await phone.queue('go on');
        await tester.pump(const Duration(seconds: 3));
        expect(_bubble('go on'), findsNWidgets(2));
        expect(_waiting, findsOneWidget);
        await phone.close();
      });
    }

    testWidgets('its turn long silent', (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('Fix the page');
      // Longer than a turn no heartbeat speaks for is drawn at work elsewhere.
      await tester.pump(const Duration(seconds: 20));
      await phone.send(_text);
      phone.waits();
      await phone.close();
    });
  });

  // Claude Code takes it into the turn under way. Its computer leaves that out live, and has it in the conversation
  // (`queuedHumanPrompt`, cli/src/engines/claude/normalize.ts).
  group(
    'read in the middle of the turn, and never told: once in every frame',
    () {
      /// One waits and a command ran in the turn. From here on each answer takes its time, and the reads are counted.
      Future<_Phone> openAtWork(
        WidgetTester tester, [
        _Computer? computer,
      ]) async {
        final phone = await openWithOneQueued(tester, computer);
        await phone.runs('make');
        phone.computer.lag = const Duration(milliseconds: 100);
        phone.conn.requests.clear();
        return phone;
      }

      /// The same, and the agent has read it.
      Future<_Phone> openWithOneTaken(WidgetTester tester) async {
        final phone = await openAtWork(tester);
        phone.computer.has(_text, phone.now);
        await phone.answers('Both done.');
        await tester.pump(const Duration(seconds: 10));
        phone.waits();
        expect(phone.reads, isEmpty);
        return phone;
      }

      testWidgets(
        "its turn ends: it leaves Waiting with that, by one read of the conversation's end and one of the page",
        (tester) async {
          final phone = await openWithOneTaken(tester);
          await phone.told('turn_ended', {});
          await phone.everyFrameHas([_text]);
          phone.isRead();
          expect(
            tester.getTopLeft(_bubble(_text)).dy,
            lessThan(tester.getTopLeft(_bubble('Both done.')).dy),
          );
          expect(_check, findsOneWidget);
          expect(phone.kept, isEmpty);
          await tester.pump(const Duration(minutes: 5));
          expect(phone.reads, [_end, _page]);
          expect(phone.computer.panesAsked, 0);
          await phone.close();
        },
      );

      testWidgets('a new turn begins right behind that end', (tester) async {
        final phone = await openWithOneTaken(tester);
        await phone.told('turn_ended', {});
        phone.computer.has('And the header', phone.now);
        await phone.told('turn_started', {'userMessage': 'And the header'});
        await phone.everyFrameHas([_text]);
        phone.isRead();
        phone.isRead('And the header');
        expect(_check, findsOneWidget);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      testWidgets('no command ran, so the page is read for it alone', (
        tester,
      ) async {
        final phone = await openWithOneQueued(tester);
        phone.computer
          ..has(_text, phone.now)
          ..lag = const Duration(milliseconds: 100);
        phone.conn.requests.clear();
        await phone.told('turn_ended', {});
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      testWidgets('its turn ends with the app in the background', (
        tester,
      ) async {
        final phone = await openWithOneTaken(tester);
        lifecycleTo(AppLifecycleState.paused);
        await phone.told('turn_ended', {});
        await tester.pump(const Duration(seconds: 1));
        lifecycleTo(AppLifecycleState.resumed);
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(_check, findsOneWidget);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      testWidgets('its turn ends while its computer is out of reach', (
        tester,
      ) async {
        final phone = await openAtWork(tester);
        phone.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        await tester.pump(const Duration(milliseconds: 100));
        phone.computer.has(_text, phone.now);
        await tester.pump(const Duration(seconds: 5));
        phone.app.connectionStatusForTest('m', ConnectionStatus.connected);
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(_check, findsOneWidget);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      /// The chat is let go of for the others opened since, as the agent's page is left.
      Future<void> leave(_Phone phone) async {
        await phone.hide();
        for (var i = 0; i < ChatConversations.maxOpen; i++) {
          phone.app.chatConversations.open('m', 'other$i', 'session-$i');
        }
        await phone.tester.pump(const Duration(seconds: 1));
        phone.conn.requests.clear();
      }

      testWidgets('its chat opened anew, in the middle of that turn', (
        tester,
      ) async {
        final phone = await openWithOneTaken(tester);
        await leave(phone);
        await tester.pumpWidget(phone.page());
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(phone.reads, [_end, _page]);
        await phone.turnEnds();
        await tester.pump(const Duration(minutes: 5));
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      testWidgets('its turn ends as the chat opened anew is still looked for', (
        tester,
      ) async {
        final phone = await openAtWork(tester);
        await leave(phone);
        await tester.pumpWidget(phone.page());
        await tester.pump(const Duration(milliseconds: 50));
        phone.computer.has(_text, phone.now);
        await phone.told('turn_ended', {});
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(phone.reads.where((read) => read == _page), hasLength(1));
        await phone.close();
      });

      testWidgets('the second of two, its chat opened anew as the page for the '
          'first is still on its way', (tester) async {
        final phone = await openAtWork(tester);
        await phone.queue('And the header');
        final reading = phone.computer.reading = Completer<void>();
        phone.computer.has(_text, phone.now);
        await phone.told('turn_ended', {});
        await tester.pump(const Duration(milliseconds: 500));
        await leave(phone);
        phone.computer.has('Then the readme', phone.now);
        await phone.told('turn_started', {'userMessage': 'Then the readme'});
        phone.computer.has('And the header', phone.now);
        await tester.pumpWidget(phone.page());
        await tester.pump(const Duration(milliseconds: 50));
        reading.complete();
        await phone.everyFrameHas([_text, 'And the header']);
        expect(_waiting, findsNothing);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      testWidgets('its chat read by Retry', (tester) async {
        final phone = await open(tester, _Computer()..readable = false);
        await phone.turnStarts('Fix the page');
        await phone.queue(_text);
        phone.computer
          ..has(_text, phone.now)
          ..readable = true
          ..lag = const Duration(milliseconds: 100);
        phone.conn.requests.clear();
        await tester.tap(find.text('Retry'));
        await phone.everyFrameHas([_text]);
        phone.isRead();
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });

      // An answer from before the second end doesn't have the second message, and the page read after it does.
      for (final (what, after, reads) in [
        ("the first one's look is on its way", 50, [_end, _end, _page]),
        ('the page is, for the first one', 150, [_end, _page, _end, _page]),
        ('both are there', 1000, [_end, _page, _end, _page]),
      ]) {
        testWidgets(
          'two turns end, each with one of two, the second as $what',
          (tester) async {
            final phone = await openAtWork(tester);
            await phone.queue('And the header');
            phone.conn.requests.clear();
            phone.computer.has(_text, phone.now);
            await phone.told('turn_ended', {});
            final both = [_text, 'And the header'];
            await phone.everyFrameHas(
              both,
              time: Duration(milliseconds: after),
            );
            phone.computer.has('Then the readme', phone.now);
            await phone.told('turn_started', {
              'userMessage': 'Then the readme',
            });
            await phone.runs('test');
            phone.computer.has('And the header', phone.now);
            await phone.told('turn_ended', {});
            await phone.everyFrameHas(both);
            expect(_waiting, findsNothing);
            expect(_check, findsNWidgets(2));
            expect(phone.reads, reads);
            await phone.close();
          },
        );
      }

      // Sent as the phone is just back, before a heartbeat says that the agent works.
      for (final (what, runs) in [('', true), (', no command run', false)]) {
        testWidgets('sent less than 2 s before that end, its row still to '
            'come$what', (tester) async {
          final phone = await open(tester);
          await phone.queue(_text);
          expect(_waiting, findsNothing);
          await phone.told('turn_heartbeat', {});
          if (runs) await phone.runs('make');
          phone.computer
            ..has(_text, phone.now)
            ..lag = const Duration(milliseconds: 100);
          phone.conn.requests.clear();
          await phone.told('turn_ended', {});
          await tester.pump(const Duration(milliseconds: 250));
          await phone.everyFrameHas([_text], time: const Duration(seconds: 5));
          phone.isRead();
          expect(phone.kept, isEmpty);
          expect(phone.reads, [_end, _page]);
          await phone.close();
        });
      }

      testWidgets('the second of two, as an older page is on its way since '
          'before the end that the first was looked for at', (tester) async {
        final older = Completer<void>();
        final phone = await openAtWork(tester, _Computer()..older = older);
        await phone.queue('And the header');
        // As a finger at the top asks for it.
        final chat = phone.app.chatConversations.open('m', 'a', 'session-a');
        unawaited(chat.loadOlder());
        expect(chat.loadingOlder, isTrue);
        phone.conn.requests.clear();
        phone.computer.has(_text, phone.now);
        await phone.told('turn_ended', {});
        final both = [_text, 'And the header'];
        await phone.everyFrameHas(both);
        phone.computer.has('Then the readme', phone.now);
        await phone.told('turn_started', {'userMessage': 'Then the readme'});
        phone.computer.has('And the header', phone.now);
        await phone.everyFrameHas(both);
        expect(_waiting, findsNWidgets(2));
        expect(phone.reads, [_end]);
        older.complete();
        await phone.everyFrameHas(both);
        expect(_waiting, findsNothing);
        expect(phone.reads, [_end, _end, _page]);
        await phone.close();
      });

      testWidgets('two alike, one of them read: one waits on', (tester) async {
        final phone = await open(tester);
        await phone.turnStarts('Fix the page');
        await phone.runs('make');
        await phone.queue('go on');
        await phone.queue('go on');
        phone.computer.has('go on', phone.now);
        await phone.answers('Both done.');
        phone.computer.lag = const Duration(milliseconds: 100);
        phone.conn.requests.clear();
        await phone.told('turn_ended', {});
        await phone.everyFrameHas(['go on', 'go on']);
        expect(_waiting, findsOneWidget);
        expect(phone.kept, ['go on']);
        expect(phone.reads, [_end, _page]);
        // The other's own turn takes it.
        await phone.turnStarts('go on');
        expect(_bubble('go on'), findsNWidgets(2));
        expect(_waiting, findsNothing);
        await phone.close();
      });

      testWidgets('two alike, both read: neither waits', (tester) async {
        final phone = await open(tester);
        await phone.turnStarts('Fix the page');
        await phone.runs('make');
        await phone.queue('go on');
        await phone.queue('go on');
        phone.computer
          ..has('go on', phone.now)
          ..has('go on', phone.now)
          ..lag = const Duration(milliseconds: 100);
        phone.conn.requests.clear();
        await phone.told('turn_ended', {});
        await phone.everyFrameHas(['go on', 'go on']);
        expect(_waiting, findsNothing);
        expect(phone.kept, isEmpty);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });
    },
  );

  group("not read by its turn's end, it waits on", () {
    /// One waits and a command ran in the turn, which the agent ends without it.
    Future<_Phone> openAtEnd(WidgetTester tester, [String text = _text]) async {
      final phone = await open(tester);
      await phone.turnStarts('Fix the page');
      await phone.runs('make');
      await phone.queue(text);
      phone.computer.lag = const Duration(milliseconds: 100);
      phone.conn.requests.clear();
      await phone.told('turn_ended', {});
      return phone;
    }

    testWidgets('until its own turn begins; the command has its mark', (
      tester,
    ) async {
      final phone = await openAtEnd(tester);
      await phone.everyFrameHas([_text]);
      phone.waits();
      expect(_check, findsOneWidget);
      expect(phone.reads, [_end, _page]);
      phone.computer.has(_text, phone.now);
      await phone.told('turn_started', {'userMessage': _text});
      await phone.everyFrameHas([_text]);
      phone.isRead();
      expect(phone.reads, [_end, _page]);
      await phone.close();
    });

    testWidgets('its own turn begins as it is looked for', (tester) async {
      final phone = await openAtEnd(tester);
      await tester.pump(const Duration(milliseconds: 50));
      phone.computer.has(_text, phone.now);
      await phone.told('turn_started', {'userMessage': _text});
      await phone.everyFrameHas([_text]);
      phone.isRead();
      expect(_check, findsOneWidget);
      expect(phone.reads, [_end, _page]);
      await phone.close();
    });

    testWidgets('and is back 30 s after that end, no sooner', (tester) async {
      final phone = await openAtEnd(tester);
      await tester.pump(const Duration(seconds: 29));
      phone.waits();
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);
      phone.isBack();
      await phone.close();
    });

    testWidgets('the same words asked before it are not it', (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('go on');
      await tester.pump(const Duration(seconds: 1));
      await phone.runs('make');
      await phone.queue('go on');
      phone.computer.lag = const Duration(milliseconds: 100);
      phone.conn.requests.clear();
      await phone.told('turn_ended', {});
      await phone.everyFrameHas(['go on', 'go on']);
      expect(_waiting, findsOneWidget);
      expect(phone.kept, ['go on']);
      expect(phone.reads, [_end, _page]);
      await phone.close();
    });

    // One before it waits too, so there is a look.
    for (final (what, begins) in [
      ('its own turn beginning at once', const Duration(milliseconds: 20)),
      ('its own turn beginning after it', const Duration(seconds: 1)),
    ]) {
      testWidgets('one sent as the look for another is on its way, $what: in '
          'the chat once, and never back', (tester) async {
        final phone = await openAtEnd(tester);
        await tester.pump(const Duration(milliseconds: 20));
        await phone.send('And the header');
        await tester.pump(begins);
        expect(phone.boxText, isEmpty);
        phone.computer.has('And the header', phone.now);
        await phone.told('turn_started', {'userMessage': 'And the header'});
        await phone.everyFrameHas([_text, 'And the header']);
        phone.waits();
        expect(_check, findsOneWidget);
        expect(phone.reads, [_end, _page]);
        await phone.close();
      });
    }
  });

  testWidgets("its look gets no answer: the command has its mark all the same, "
      'and it goes by the look after 30 s', (tester) async {
    final phone = await openWithOneQueued(tester);
    await phone.runs('make');
    phone.computer
      ..has(_text, phone.now)
      ..endReadable = false;
    phone.conn.requests.clear();
    await phone.told('turn_ended', {});
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    expect(_check, findsOneWidget);
    expect(_waiting, findsOneWidget);
    expect(phone.reads, [_end, _page]);
    phone.computer.endReadable = true;
    await tester.pump(const Duration(seconds: 26));
    await frames(tester);
    phone.isRead();
    expect(phone.reads, [_end, _page, _end, _page]);
    await phone.close();
  });

  testWidgets('nothing waits: the page alone is read, at the very end of the '
      'turn', (tester) async {
    final phone = await open(tester);
    await phone.turnStarts('Fix the page');
    await phone.runs('make');
    phone.conn.requests.clear();
    await phone.told('turn_ended', {});
    expect(phone.reads, [_page]);
    await tester.pump();
    expect(_check, findsOneWidget);
    await tester.pump(const Duration(minutes: 5));
    expect(phone.reads, [_page]);
    await phone.close();
  });

  testWidgets('sent at rest, it never says it waits', (tester) async {
    final phone = await open(tester);
    Future<void> goesBy() async {
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 50));
        expect(_waiting, findsNothing);
      }
    }

    await phone.send(_text);
    await goesBy();
    await phone.turnStarts(_text);
    await goesBy();
    await phone.outcome('sent');
    for (var i = 0; i < 6; i++) {
      await goesBy();
    }
    phone.isRead();
    await phone.close();
  });

  group("without the chat's lines, it waits over the box", () {
    testWidgets('while they are read', (tester) async {
      final computer = _Computer()..reading = Completer();
      final phone = await open(tester, computer);
      await phone.turnStarts('Fix the page');
      await phone.send(_text);
      await tester.pump(const Duration(seconds: 3));
      phone.waitsOverBox();
      computer.reading!.complete();
      await frames(tester);
      phone.waits();
      await phone.close();
    });

    testWidgets('when they could not be read, until Retry has them', (
      tester,
    ) async {
      final computer = _Computer()..readable = false;
      final phone = await open(tester, computer);
      await phone.turnStarts('Fix the page');
      await phone.send(_text);
      await tester.pump(const Duration(seconds: 3));
      phone.waitsOverBox();
      computer.readable = true;
      await tester.tap(find.text('Retry'));
      await frames(tester);
      phone.waits();
      await phone.close();
    });
  });

  testWidgets('an older computer: as before', (tester) async {
    final phone = await open(tester, _Computer(outcomes: false));
    await phone.turnStarts('Fix the page');
    await phone.send(_text);
    await tester.pump(const Duration(seconds: 3));
    expect(_bubble(_text), findsNothing);
    expect(_waiting, findsNothing);
    expect(phone.boxText, isEmpty);
    expect(phone.kept, isEmpty);
    await phone.close();
  });

  testWidgets("Harness's reason is over the box, and the message doesn't say "
      'Waiting beside it', (tester) async {
    final phone = await open(tester);
    await phone.turnStarts('Fix the page');
    await phone.send(_text);
    await phone.outcome('waiting', _reason);
    expect(find.text(_reason), findsOneWidget);
    expect(_bubble(_text), findsOneWidget);
    expect(_waiting, findsNothing);
    await phone.outcome('sent');
    expect(find.text(_reason), findsNothing);
    phone.waits();
    await phone.close();
  });

  testWidgets('sent from further up, the chat goes to its end', (tester) async {
    final phone = await open(tester, _Computer()..events = chatRows(60));
    await phone.turnStarts('Fix the page');
    final glass = ChatGlass(tester);
    await glass.up(900);
    await phone.send(_text);
    await frames(tester, count: 8);
    expect(glass.offset, 0);
    expect(_waiting.hitTestable(), findsOneWidget);
    await phone.close();
  });

  group('the engine is gone, or a new one: the words are back at once', () {
    for (final (what, says) in [
      ('killed', _stopped),
      ('started again', _starting),
    ]) {
      testWidgets(what, (tester) async {
        final phone = await openWithOneQueued(tester);
        await phone.isNow(says);
        phone.isBack();
        expect(phone.computer.panesAsked, 0);
        expect(phone.kept, isEmpty);
        await phone.close();
      });
    }

    testWidgets('killed, and its work kept', (tester) async {
      final phone = await openWithOneQueued(tester);
      // The page leaves with its terminal.
      await phone.hide();
      phone.computer.says = _stopped;
      await phone.event('agent_deleted', {'retained': true});
      expect(phone.app.sentMessages.box('m', 'a'), _text);
      expect(phone.app.sentMessages.returned('m', 'a'), _text);
      await phone.close();
    });

    testWidgets('while the phone was away', (tester) async {
      final phone = await openWithOneQueued(tester);
      await phone.hide();
      phone.computer.says = _stopped;
      phone.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await tester.pump(const Duration(milliseconds: 100));
      phone.app.connectionStatusForTest('m', ConnectionStatus.connected);
      // The list waits a moment for a terminal that is on its way.
      await tester.pump(const Duration(seconds: 10));
      expect(phone.app.sentMessages.box('m', 'a'), _text);
      await phone.close();
    });

    for (final (how, restart) in [
      ('Restart', (AppNotifier app) => app.restartAgent('m', 'a')),
      (
        'its permission mode',
        (AppNotifier app) => app.restartAgentWithPermission('m', 'a', 'plan'),
      ),
    ]) {
      testWidgets('started again here, by $how', (tester) async {
        final phone = await openWithOneQueued(tester);
        unawaited(restart(phone.app));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 50));
        phone.isBack();
        await phone.close();
      });
    }

    testWidgets("not a first message to one that still starts", (tester) async {
      final phone = await open(tester, _Computer()..says = _starting);
      await phone.send(_text);
      await tester.pump(const Duration(milliseconds: 2100));
      phone.waits();
      await phone.isNow({..._starting, 'title': 'Changelog'});
      phone.waits();
      expect(phone.computer.endsRead, 0);
      await phone.isNow(const {});
      await phone.turnStarts(_text);
      phone.isRead();
      await phone.close();
    });
  });

  group('the agent rests and has not read it', () {
    testWidgets('its turn ended: back once its screen rests too, however long '
        'it compacts', (tester) async {
      final phone = await openWithOneQueued(tester);
      phone.computer.pane = 'working';
      await phone.turnEnds();
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      expect(phone.computer.panesAsked, greaterThan(5));
      expect(phone.computer.endsRead, 1, reason: "at the turn's end alone");
      phone.computer.pane = 'idle';
      await tester.pump(const Duration(seconds: 30));
      phone.isBack();
      await phone.close();
    });

    for (final (pane, typedInto, seconds) in [
      ('idle', false, 30),
      // It may be someone else's text, and the message lost.
      ('draft', false, 30),
      ('unknown', false, 60),
      ('needs_input', false, null),
      ('idle', true, null),
    ]) {
      testWidgets('its turn ended, its screen $pane'
          '${typedInto ? ' and typed into' : ''}: '
          '${seconds == null ? 'it waits' : 'back after $seconds s'}', (
        tester,
      ) async {
        final phone = await openWithOneQueued(tester);
        phone.computer
          ..pane = pane
          ..typedInto = typedInto;
        await phone.turnEnds();
        await tester.pump(Duration(seconds: (seconds ?? 181) - 1));
        phone.waits();
        await tester.pump(const Duration(seconds: 2));
        seconds == null ? phone.waits() : phone.isBack();
        await phone.close();
      });
    }

    // Codex, at Stop, puts what waited into its own box. Its computer's words for it name no message, and go unheard.
    testWidgets("stopped, and it is in the agent's own prompt: not in the "
        "phone's box too, and the line says where", (tester) async {
      final phone = await openWithOneQueued(
        tester,
        _Computer(engine: 'codex')..pane = 'draft',
      );
      await phone.turnEnds(stopped: true);
      await phone.event('error', {
        'message': "Your message still waits in Codex's prompt. Press Enter in its terminal to send it, or clear it there.",
      });
      await tester.pump(const Duration(seconds: 29));
      phone.waits();
      await tester.pump(const Duration(seconds: 2));
      phone.isLeft([_text]);
      expect(phone.kept, isEmpty);
      // Enter there.
      await phone.turnStarts(_text);
      phone.isRead();
      expect(find.text(_inPrompt), findsNothing);
      await phone.close();
    });

    /// Stopped with two waiting, both now in Codex's own prompt.
    Future<_Phone> openWithTwoLeft(WidgetTester tester) async {
      final phone = await open(
        tester,
        _Computer(engine: 'codex')..pane = 'draft',
      );
      await phone.turnStarts('Fix the page');
      await phone.queue('one');
      await phone.queue('two');
      await phone.turnEnds(stopped: true);
      await tester.pump(const Duration(seconds: 31));
      phone.isLeft(['one', 'two']);
      return phone;
    }

    testWidgets('stopped with two waiting: both are seen, in the order sent, '
        'and Enter in the terminal makes them lines as any other', (
      tester,
    ) async {
      final semantics = tester.ensureSemantics();
      final phone = await openWithTwoLeft(tester);
      double top(Finder of) => tester.getTopLeft(of).dy;
      expect(top(_bubble('one')), lessThan(top(_bubble('two'))));
      expect(top(_bubble('two')), lessThan(top(find.text(_inPrompt))));
      final heard = tester.getSemantics(_bubble('one'));
      expect('${heard.label}${heard.value}', 'one');

      await phone.inMenu('Show terminal');
      await phone.enterInTerminal();
      await phone.turnStarts('one\ntwo');
      await phone.inMenu('Show chat');
      expect(find.text(_inPrompt), findsNothing);
      expect(_bubble('one'), findsNothing);
      expect(_bubble('two'), findsNothing);
      phone.isRead('one\ntwo');
      expect(phone.messages, hasLength(2), reason: 'nothing sent by itself');
      semantics.dispose();
      await phone.close();
    });

    testWidgets('left there, and sent on in the middle of a turn: once in the '
        'chat', (tester) async {
      final phone = await openWithTwoLeft(tester);
      await phone.takesIn('one\ntwo');
      expect(find.text(_inPrompt), findsNothing);
      expect(_bubble('one'), findsNothing);
      expect(_bubble('two'), findsNothing);
      phone.isRead('one\ntwo');
      await phone.close();
    });

    testWidgets('left there, and sent on while the line was away: once in the '
        'chat', (tester) async {
      final phone = await openWithTwoLeft(tester);
      phone.computer.has('one\ntwo', phone.now);
      await phone.dropAndReconnect();
      expect(find.text(_inPrompt), findsNothing);
      expect(_bubble('one'), findsNothing);
      expect(_bubble('two'), findsNothing);
      phone.isRead('one\ntwo');
      await phone.close();
    });

    testWidgets(
      'left there, and Codex is gone: its prompt went with it, so the '
      'words are back',
      (tester) async {
        final phone = await openWithTwoLeft(tester);
        await phone.isNow(_stopped);
        expect(find.text(_inPrompt), findsNothing);
        expect(_bubble('one'), findsNothing);
        expect(_bubble('two'), findsNothing);
        expect(phone.boxText, 'one\n\ntwo');
        expect(find.text(_mayNotBeSent), findsOneWidget);
        await phone.close();
      },
    );

    testWidgets('left there, and another is sent: they go with the line', (
      tester,
    ) async {
      final phone = await openWithTwoLeft(tester);
      await phone.send('three');
      expect(find.text(_inPrompt), findsNothing);
      expect(_bubble('one'), findsNothing);
      expect(_bubble('two'), findsNothing);
      await phone.close();
    });

    // Codex gave back to its box what it had queued (a No to its approval), and the computer typed the next message
    // right behind those words, which went in with it as one turn (#6217): the first was told sent as it was queued, and
    // nothing more is said of it.
    testWidgets('a waiting message told sent after its words went with the '
        'next: no Waiting, nothing put back in the box', (tester) async {
      final phone = await openWithOneQueued(
        tester,
        _Computer(engine: 'codex')..pane = 'draft',
      );
      await phone.turnEnds();
      await phone.send('paint the fence');
      await phone.turnStarts('${_text}paint the fence');
      await phone.outcome('sent');
      expect(_waiting, findsNothing);
      expect(phone.boxText, isEmpty);

      phone.computer.pane = 'idle';
      await phone.turnEnds();
      await tester.pump(const Duration(minutes: 2));
      expect(_waiting, findsNothing);
      expect(phone.boxText, isEmpty);
      expect(find.text(_mayNotBeSent), findsNothing);
      expect(phone.messages, hasLength(2), reason: 'nothing sent again');
      await phone.close();
    });

    testWidgets('a heartbeat is no rest', (tester) async {
      final phone = await openWithOneQueued(tester);
      await phone.turnEnds();
      await tester.pump(const Duration(seconds: 20));
      await phone.event('turn_heartbeat', const {});
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      expect(phone.computer.panesAsked, 0);
      await phone.close();
    });

    // A typed `/compact` begins with this word, and no end of a turn comes.
    testWidgets('no end heard, and seen idle: back once its screen rests too, '
        'however long it compacts', (tester) async {
      final phone = await openWithOneQueued(tester);
      phone.computer.pane = 'working';
      await phone.isSeen('idle');
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      expect(phone.computer.panesAsked, greaterThan(5));
      expect(phone.computer.endsRead, 0);
      phone.computer.pane = 'idle';
      await tester.pump(const Duration(seconds: 30));
      phone.isBack();
      await phone.close();
    });

    testWidgets('listed idle as the line comes back, and it compacts: it waits '
        'on', (tester) async {
      final phone = await openWithOneQueued(tester);
      phone.computer
        ..pane = 'working'
        ..says = {
          'activity': {'state': 'idle'},
        };
      await phone.dropAndReconnect();
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      phone.computer.pane = 'idle';
      await tester.pump(const Duration(seconds: 30));
      phone.isBack();
      await phone.close();
    });

    // Its turn may be open still for its computer, whose word on the screen is then `working` for good.
    for (final engine in ['claude', 'codex']) {
      testWidgets('no end heard, and $engine seen unknown: back after 60 s', (
        tester,
      ) async {
        final phone = await openWithOneQueued(
          tester,
          _Computer(engine: engine)..pane = 'working',
        );
        await phone.isSeen('unknown');
        await tester.pump(const Duration(seconds: 59));
        phone.waits();
        await tester.pump(const Duration(seconds: 2));
        phone.isBack();
        expect(phone.computer.panesAsked, 0);
        await phone.close();
      });
    }

    testWidgets("another engine's unknown says nothing", (tester) async {
      final phone = await openWithOneQueued(
        tester,
        _Computer(engine: 'opencode'),
      );
      await phone.isSeen('unknown');
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      expect(phone.computer.endsRead, 0);
      await phone.close();
    });

    testWidgets('its turn held open for its commands is no rest', (
      tester,
    ) async {
      final phone = await openWithOneQueued(tester);
      await phone.isNow({
        'background': {'count': 1, 'waits': true},
      });
      await phone.isSeen('idle');
      await tester.pump(const Duration(minutes: 5));
      phone.waits();
      expect(phone.computer.endsRead, 0);
      await phone.close();
    });
  });

  testWidgets(
    'read while the line was away: once in the chat, and the next one '
    'still waits, with no "Stopped after"',
    (tester) async {
      final phone = await open(tester);
      await phone.turnStarts('Fix the page');
      await phone.queue('one');
      await phone.queue('two');
      await phone.turnEnds(stopped: true);
      phone.computer.has('one', phone.now);
      await phone.dropAndReconnect();
      expect(_bubble('one'), findsOneWidget);
      phone.waits('two');
      expect(find.textContaining('Stopped after'), findsNothing);
      await phone.close();
    },
  );

  group('the app closed, and opened again', () {
    testWidgets('it still waits, and is read', (tester) async {
      final before = await openWithOneQueued(tester);
      expect(before.kept, [_text]);
      await before.close();
      final phone = await open(tester, before.computer, before.file);
      phone.waits();
      expect(phone.kept, [_text]);
      await phone.turnStarts(_text);
      phone.isRead();
      expect(phone.kept, isEmpty);
      await phone.close();
    });

    testWidgets('the agent at rest: back after 60 s', (tester) async {
      final before = await openWithOneQueued(tester);
      await before.close();
      before.computer.says = {
        'activity': {'state': 'idle'},
      };
      final phone = await open(tester, before.computer, before.file);
      phone.waits();
      await tester.pump(const Duration(seconds: 61));
      phone.isBack();
      await phone.close();
    });

    testWidgets('read meanwhile: a line as any other', (tester) async {
      final before = await openWithOneQueued(tester);
      before.computer.has(_text, before.now);
      await before.close();
      final phone = await open(tester, before.computer, before.file);
      phone.isRead();
      expect(phone.kept, isEmpty);
      await phone.close();
    });

    for (final (what, goes) in [
      ('agent', (_Computer computer) => computer.hasAgent = false),
      ('computer', (_Computer computer) => computer.onAccount = false),
    ]) {
      testWidgets('its $what gone meanwhile: nothing of it is kept', (
        tester,
      ) async {
        final before = await openWithOneQueued(tester);
        await before.close();
        expect(before.kept, [_text]);
        goes(before.computer);
        final phone = _Phone(tester, before.computer, before.file);
        await phone.launch();
        expect(phone.file.isEmpty, isTrue);
        await phone.close();
      });
    }
  });

  testWidgets('signed out: nothing is kept, from the first moment on', (
    tester,
  ) async {
    final phone = await openWithOneQueued(tester);
    await phone.hide();
    final closing = phone.closing = Completer();
    unawaited(phone.app.logout());
    await tester.pump(const Duration(seconds: 15));
    // The terminals are still closing: a sign-in begun now would find it.
    expect(phone.app.status, isNot(AppStatus.unauthenticated));
    expect(phone.file.isEmpty, isTrue);
    closing.complete(true);
    await tester.pump();
    expect(phone.app.status, AppStatus.unauthenticated);
    expect(phone.app.sentMessages.rows('m', 'a'), isEmpty);
    expect(phone.file.isEmpty, isTrue);
    await phone.close();
  });
}
