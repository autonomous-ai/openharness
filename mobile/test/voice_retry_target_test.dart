import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_input_scope.dart';
import 'package:harness_mobile/phone/voice_notice.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'agent_pager_fixture.dart';
import 'voice_fakes.dart';

class _HandshakenConn extends PagerConn {
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}
}

/// A Retry's words go to the agent on screen at the tap, whatever is on screen when they come back
/// (#5734): swiped to another agent meanwhile, or that one's page gone, they still go to the first; the agent itself
/// gone, they are held, as a failed send's are.
void main() {
  late AppNotifier app;
  late VoiceInputController voice;
  late FakeVoiceRecorder recorder;
  late FakeTranscriber batch;
  late FakeVoiceStreamBackend backend;
  late Map<String, List<Object?>> sent;
  late PagerConn conn;

  final offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );

  Future<void> live(String agentId) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: agentId,
      agentName: agentId,
      engineId: 'claude',
      send: (type, payload) async {
        if (type == 'message') {
          (sent[agentId] ??= []).add(payload['content']);
        }
        return true;
      },
      sendBinary: (_) async => true,
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-$agentId'
      ..notifyListeners();
  }

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 6; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// The pager on `a`, with a take there whose upload just failed offline.
  Future<void> failOnA(WidgetTester tester) async {
    sent = {};
    conn = _HandshakenConn();
    app = pagerApp(conn);
    addTearDown(app.dispose);
    // Eight agents, so that three pages on, `a` is out of the pager's reach on both sides.
    final state = app.stateOf('m')!..messageOutcomeAvailable = true;
    final first = state.agents.first;
    state.agents = [
      ...state.agents,
      for (final id in ['e', 'f', 'g', 'h'])
        Agent(
          id: id,
          name: id,
          engine: first.engine,
          project: first.project,
          terminalAvailable: true,
        ),
    ];
    for (final agent in state.agents) {
      await live(agent.id);
    }
    recorder = FakeVoiceRecorder();
    batch = FakeTranscriber();
    backend = FakeVoiceStreamBackend();
    final language = ValueNotifier('vi');
    addTearDown(language.dispose);
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: VoiceInputScope(
          create: () => voice = VoiceInputController(
            transcriber: batch.call,
            recorder: recorder,
            language: language,
            stream: backend.dial,
          ),
          child: AgentSwipeHost(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            neighbours: pagerList(app),
          ),
        ),
      ),
    );
    await tester.pump();
    final mic = find.byKey(const ValueKey('voice-mic')).hitTestable();
    await tester.tap(mic);
    await tester.pump();
    recorder.speak(800);
    backend.socket.drop();
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
  }

  /// The pager on `a`, with a take there kept offline and its Retry held open.
  Future<void> retryPendingOnA(WidgetTester tester) async {
    await failOnA(tester);
    await tester.pump(allTries);
    expect(voice.kept?.why, VoiceKeptWhy.offline);
    final mic = find.byKey(const ValueKey('voice-mic')).hitTestable();

    batch
      ..error = null
      ..pending = Completer<String>();
    // The mic's retry face sends the kept take.
    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.transcribing);
  }

  /// The agent whose page covers the middle of the screen.
  String onScreen(WidgetTester tester) {
    const middle = Offset(195, 422);
    final pages = find.byType(TerminalPage);
    for (final element in pages.evaluate()) {
      final page = element.widget as TerminalPage;
      if (tester.getRect(find.byWidget(page)).contains(middle)) {
        return page.agentId;
      }
    }
    return '';
  }

  Future<void> swipeTo(WidgetTester tester, String agentId) async {
    for (var i = 0; i < 8 && onScreen(tester) != agentId; i++) {
      await tester.flingFrom(
        const Offset(370, 300),
        const Offset(-340, 0),
        1500,
      );
      for (var frame = 0; frame < 12; frame++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    }
    expect(onScreen(tester), agentId);
  }

  testWidgets('swiped to another agent while a Retry runs: its words go to '
      'the agent the Retry was tapped on, once', (tester) async {
    await retryPendingOnA(tester);
    await swipeTo(tester, 'b');

    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expect(sent['a'], ['gửi cho a']);
    expect(sent['b'], isNull);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('swiped to another agent while a take is tried again by itself: '
      'the mic there is busy, and the words go to the agent it was spoken to, '
      'once', (tester) async {
    await failOnA(tester);
    expect(voice.tryingAgain, isTrue);
    batch
      ..error = null
      ..pending = Completer<String>();
    await swipeTo(tester, 'b');
    await tester.tap(find.byKey(const ValueKey('voice-mic')).hitTestable());
    await tester.pump(const Duration(seconds: 2));
    expect(recorder.starts, 1);
    expect(batch.calls, hasLength(2));

    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expect(sent['a'], ['gửi cho a']);
    expect(sent['b'], isNull);
    await tester.pump(allTries);
    expect(sent['a'], hasLength(1));
  });

  /// After a swipe to `d`: `a`'s page is not built.
  void expectAPageGone() => expect(
    find.byWidgetPredicate(
      (widget) => widget is TerminalPage && widget.agentId == 'a',
      skipOffstage: false,
    ),
    findsNothing,
    reason: "a's page is not built",
  );

  /// `a`'s terminal open here again, held by another pager or opened since — free, or held by
  /// the Desktop.
  Future<void> aOpen({required bool free}) async {
    await live('a');
    if (!free) {
      app.paneOfAgent('m', 'a')!.session!
        ..status = TerminalSessionStatus.takenOver
        ..notifyListeners();
    }
  }

  List<Object?> messagesById() => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') (payload['agentId'], payload['content']),
  ];

  void expectSentByComputer() {
    expect(sent, isEmpty);
    expect(messagesById(), [('a', 'gửi cho a')]);
    expect(voice.transcript, isEmpty);
  }

  testWidgets('its page no longer built, its terminal open here and free: '
      'the words reach it, once', (tester) async {
    await retryPendingOnA(tester);
    await swipeTo(tester, 'd');
    expectAPageGone();
    await aOpen(free: true);

    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expect(sent['a'], ['gửi cho a']);
    expect(sent.keys, ['a']);
    expect(messagesById(), isEmpty);
    expect(voice.transcript, isEmpty);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('its page no longer built, the Desktop holding its terminal: '
      'its computer types the words, and no terminal is taken', (tester) async {
    await retryPendingOnA(tester);
    await swipeTo(tester, 'd');
    await aOpen(free: false);

    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expectSentByComputer();
    await tester.pump(const Duration(seconds: 6));
  });

  testWidgets('its page and its terminal both gone: its computer types the '
      'words', (tester) async {
    await retryPendingOnA(tester);
    await swipeTo(tester, 'd');
    expectAPageGone();
    expect(app.paneOfAgent('m', 'a'), isNull);

    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expectSentByComputer();
    await tester.pump(const Duration(seconds: 6));
  });

  testWidgets("that agent's page gone by then: the words are held, as a "
      "failed send's are, and go nowhere", (tester) async {
    sent = {};
    app = pagerApp(_HandshakenConn());
    addTearDown(app.dispose);
    await live('a');
    recorder = FakeVoiceRecorder();
    batch = FakeTranscriber();
    backend = FakeVoiceStreamBackend();
    final language = ValueNotifier('vi');
    voice = VoiceInputController(
      transcriber: batch.call,
      recorder: recorder,
      language: language,
      stream: backend.dial,
    );
    addTearDown(() {
      voice.dispose();
      language.dispose();
    });
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: voice,
        ),
      ),
    );
    await tester.pump();
    final mic = find.byKey(const ValueKey('voice-mic'));
    await tester.tap(mic);
    await tester.pump();
    recorder.speak(800);
    backend.socket.drop();
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
    await tester.pump(allTries);
    batch
      ..error = null
      ..pending = Completer<String>();
    await tester.tap(mic);
    await tester.pump();

    // The agent is closed: gone from its computer's agents, and its page with it.
    final state = app.stateOf('m')!;
    state.agents = [
      for (final agent in state.agents)
        if (agent.id != 'a') agent,
    ];
    await tester.pumpWidget(const MaterialApp(home: SizedBox()));
    batch.pending!.complete('gửi cho a');
    await settle(tester);

    expect(sent, isEmpty);
    expect(voice.transcript, 'gửi cho a');
    expect(voice.notice, VoiceNotice.notSent);
    await tester.pump(const Duration(seconds: 6));
  });
}
