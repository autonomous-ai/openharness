import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart' show VoiceLimitException;
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/phone_navigation.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty_controls.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_input_scope.dart';
import 'package:harness_mobile/phone/voice_mic_action.dart';
import 'package:harness_mobile/phone/voice_notice.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/sent_message_words.dart' show Attached;
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'voice_fakes.dart';

class _HandshakenConn extends PagerConn {
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  /// Find reads the computer again: still on its way, so what is known of it stays.
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) => const {'agents_list', 'terminal_capabilities'}.contains(type)
      ? Completer<Map<String, dynamic>>().future
      : super.request(type, payload: payload, timeout: timeout);
}

/// A take outlives the page it was spoken on (#6297): people move with Find, which takes that page away.
void main() {
  late AppNotifier app;
  late PagerConn conn;
  late FakeTranscriber batch;
  late List<(VoiceInputController, FakeVoiceRecorder)> made;

  final offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );
  final mic = find.byKey(const ValueKey('voice-mic'));

  VoiceInputController shown(WidgetTester tester) =>
      tester.widget<TerminalPage>(find.byType(TerminalPage)).voice;

  String shownId(WidgetTester tester) =>
      tester.widget<TerminalPage>(find.byType(TerminalPage)).agentId;

  FakeVoiceRecorder recorderOf(VoiceInputController voice) =>
      made.firstWhere((one) => one.$1 == voice).$2;

  List<(Object?, Object?)> messages() => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') (payload['agentId'], payload['content']),
  ];

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// [id]'s terminal answers its open, and takes input.
  Future<void> live(WidgetTester tester, String id) async {
    final session = app.paneOfAgent('m', id)!.session!;
    await goLive(session);
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-$id'
      ..notifyListeners();
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// Find's own way to an agent.
  Future<void> open(WidgetTester tester, String id) async {
    openAgent(tester.element(find.byType(TerminalPage)), app, 'm', id);
    await settle(tester);
    expect(tester.widget<TerminalPage>(find.byType(TerminalPage)).agentId, id);
    await live(tester, id);
  }

  Future<void> home(WidgetTester tester, {int agents = 4}) async {
    conn = _HandshakenConn();
    app = await deskApp(conn);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!..messageOutcomeAvailable = true;
    machine.agents = [
      for (var i = 0; i < agents; i++)
        Agent(
          id: String.fromCharCode(97 + i),
          name: 'harness ${String.fromCharCode(97 + i)}',
          engine: 'claude',
          project: const AgentProject(name: 'work', cwd: '/work'),
          terminalAvailable: true,
        ),
    ];
    batch = FakeTranscriber();
    made = [];
    final language = ValueNotifier('vi');
    addTearDown(language.dispose);
    final request = ValueNotifier<({String machineId, String agentId})?>((
      machineId: 'm',
      agentId: 'a',
    ));
    addTearDown(request.dispose);
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: PhoneShellScope(
          onMachineLinked: (_) {},
          onOpenAgent: (machineId, agentId) =>
              request.value = (machineId: machineId, agentId: agentId),
          child: VoiceInputScope(
            create: () {
              final recorder = FakeVoiceRecorder();
              final voice = VoiceInputController(
                transcriber: batch.call,
                recorder: recorder,
                language: language,
              );
              made.add((voice, recorder));
              return voice;
            },
            child: AgentHome(notifier: app, openAgent: request),
          ),
        ),
      ),
    );
    await settle(tester);
    await open(tester, 'a');
  }

  Future<void> speak(WidgetTester tester) async {
    await tester.tap(mic);
    await tester.pump();
    recorderOf(shown(tester)).speak(800);
    await tester.tap(mic);
    await settle(tester);
  }

  /// A take said to `a` whose first upload failed, with `b` opened since.
  Future<void> tryingOnAWithBOpen(WidgetTester tester) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    expect(shown(tester).tryingAgain, isTrue);
    await open(tester, 'b');
    batch
      ..error = null
      ..replies.add('chạy lại các test');
  }

  /// `a` listed as running [engine], or stopped.
  void aRuns(String engine, {bool stopped = false}) {
    final machine = app.stateOf('m')!;
    machine.agents = [
      for (final agent in machine.agents)
        agent.id == 'a'
            ? Agent(
                id: 'a',
                name: agent.name,
                engine: engine,
                project: agent.project,
                status: stopped ? 'stopped' : 'active',
                terminalAvailable: !stopped,
              )
            : agent,
    ];
  }

  /// The new-agent page pushed over the agent on screen, with its voice.
  Future<void> openForm(WidgetTester tester) async {
    unawaited(
      Navigator.of(tester.element(find.byType(TerminalPage))).push(
        MaterialPageRoute<void>(
          builder: (_) =>
              NewAgentPage(notifier: app, machineId: 'm', voice: shown(tester)),
        ),
      ),
    );
    await settle(tester);
    await tester.ensureVisible(find.byType(TtyFieldMic));
    await settle(tester);
  }

  /// As the form's Start does: the form goes, and the shell opens [id].
  Future<void> closeFormOn(WidgetTester tester, String id) async {
    Navigator.of(tester.element(find.byType(NewAgentPage))).pop();
    await settle(tester);
    if (shownId(tester) != id) await open(tester, id);
  }

  Future<void> end(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(minutes: 1));
  }

  testWidgets('its upload fails, another agent is opened, and the try goes '
      'through: its agent gets the words once, the other none, with its mic '
      'free meanwhile', (tester) async {
    await tryingOnAWithBOpen(tester);
    final onB = shown(tester);
    expect(onB.isIdle, isTrue);
    expect(onB.notice, isNull);
    await tester.tap(mic);
    await tester.pump();
    expect(onB.status, VoiceInputStatus.listening);

    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    final sent = conn.frames.lastWhere((frame) => frame.$1 == 'message').$2;
    expect(sent['engine'], 'claude');
    expect(sent['messageId'], isNotNull);
    expect(onB.status, VoiceInputStatus.listening);
    expect(conn.opens.where((open) => open['agentId'] == 'a'), hasLength(1));
    await end(tester);
  });

  /// Find pulled in over the page, its keyboard up, and [name] typed.
  Future<void> typeInFind(WidgetTester tester, String name) async {
    await tester.dragFrom(const Offset(60, 420), const Offset(300, 0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(TerminalSearchOverlay), findsOneWidget);
    await tester.tap(find.byType(EditableText).last);
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump(const Duration(milliseconds: 100));
    await tester.enterText(find.byType(EditableText).last, name);
    await settle(tester);
  }

  testWidgets('its upload fails, another agent is found by typing its name: '
      'the keyboard stops nothing, and its agent gets the words once', (
    tester,
  ) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    final onA = shown(tester);
    expect(onA.tryingAgain, isTrue);
    await typeInFind(tester, 'harness b');
    expect(onA.tryingAgain, isTrue);
    batch
      ..error = null
      ..replies.add('chạy lại các test');

    await tester.tap(
      find
          .descendant(
            of: find.byType(FindRow),
            matching: find.text('harness b', findRichText: true),
          )
          .first,
    );
    tester.view.resetViewInsets();
    await settle(tester);
    await live(tester, 'b');
    expect(tester.widget<TerminalPage>(find.byType(TerminalPage)).agentId, 'b');
    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    await end(tester);
  });

  testWidgets("Find's keyboard still ends a take being recorded", (
    tester,
  ) async {
    await home(tester);
    final onA = shown(tester);
    await tester.tap(mic);
    await tester.pump();
    recorderOf(onA).speak(800);
    await typeInFind(tester, 'harness b');
    expect(onA.isIdle, isTrue);
    expect(recorderOf(onA).cancels, 1);
    expect(batch.calls, isEmpty);
    await end(tester);
  });

  testWidgets("a take begun in Find and sent by the agent's mic is the "
      "agent's: it goes there after another is opened", (tester) async {
    await home(tester);
    final onA = shown(tester);
    beginWords(onA);
    await onA.startListening();
    recorderOf(onA).speak(800);
    await tester.pump();
    batch.pending = Completer<String>();
    await tester.tap(mic);
    await settle(tester);
    await open(tester, 'b');
    batch.pending!.complete('chạy lại các test');
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    await end(tester);
  });

  testWidgets('back at its agent while it is tried again: that take shows '
      'there, and goes once', (tester) async {
    await tryingOnAWithBOpen(tester);
    batch
      ..replies.clear()
      ..pending = Completer<String>();
    await open(tester, 'a');
    await tester.pump(const Duration(seconds: 2));
    expect(shown(tester).tryingAgain, isTrue);

    batch.pending!.complete('chạy lại các test');
    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    expect(shown(tester).isIdle, isTrue);
    await end(tester);
  });

  testWidgets('kept in the end, it is there when its agent is opened again, '
      'and a tap sends it', (tester) async {
    await tryingOnAWithBOpen(tester);
    batch.error = offline;
    await tester.pump(allTries);
    expect(shown(tester).kept, isNull);

    await open(tester, 'a');
    expect(shown(tester).kept?.why, VoiceKeptWhy.offline);
    expect(shown(tester).notice, VoiceNotice.offline);
    batch.error = null;
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    await end(tester);
  });

  for (final (what, arrange) in <(String, void Function())>[
    (
      'its agent asks a question',
      () => app.stateOf('m')!.blockedAgents['a'] = PendingQuestion.fromPayload(
        machineId: 'm',
        agentId: 'a',
        now: DateTime(2026),
        payload: {
          'agentId': 'a',
          'requestId': 'q1',
          'questions': [
            {
              'q': 'Proceed?',
              'options': ['Yes', 'No'],
            },
          ],
        },
      )!,
    ),
    ('its agent is stopped', () => aRuns('claude', stopped: true)),
    ('its agent ended, a terminal in its place', () => aRuns('terminal')),
    (
      'its computer could not say a message was refused',
      () => app.stateOf('m')!.messageOutcomeAvailable = false,
    ),
  ]) {
    testWidgets('$what: the words are held for it, not sent', (tester) async {
      await tryingOnAWithBOpen(tester);
      arrange();
      await tester.pump(allTries);
      await settle(tester);
      expect(messages(), isEmpty);
      expect(shown(tester).transcript, isEmpty);

      app.stateOf('m')!
        ..blockedAgents.clear()
        ..messageOutcomeAvailable = true;
      aRuns('claude');
      await open(tester, 'a');
      expect(shown(tester).transcript, 'chạy lại các test');
      await tester.tap(mic);
      await settle(tester);
      expect(messages(), [('a', 'chạy lại các test')]);
      await end(tester);
    });
  }

  testWidgets("the first session's task still in its prompt: the words are "
      'held, never joined to it', (tester) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    app.paneOfAgent('m', 'a')!.session!.typedTask = 'say hello';
    await open(tester, 'b');
    batch
      ..error = null
      ..replies.add('chạy lại các test');
    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), isEmpty);
    await open(tester, 'a');
    expect(shown(tester).transcript, 'chạy lại các test');
    await end(tester);
  });

  testWidgets('a take still recorded ends with its page, as before', (
    tester,
  ) async {
    await home(tester);
    final onA = shown(tester);
    await tester.tap(mic);
    await tester.pump();
    recorderOf(onA).speak(800);
    var told = 0;
    onA.addListener(() => told++);
    await open(tester, 'b');
    expect(told, 0, reason: 'not while the page is torn down');
    expect(recorderOf(onA).cancels, 1);
    await tester.pump(allTries);
    expect(batch.calls, isEmpty);
    await open(tester, 'a');
    expect(shown(tester), isNot(onA));
    expect(shown(tester).isIdle, isTrue);
    await end(tester);
  });

  testWidgets("words said into Find over its page are not the agent's", (
    tester,
  ) async {
    await home(tester);
    final onA = shown(tester);
    beginWords(onA);
    await onA.startListening();
    recorderOf(onA).speak(800);
    batch.pending = Completer<String>();
    unawaited(onA.submit((_) async => true, forAgent: false));
    await settle(tester);
    expect(onA.status, VoiceInputStatus.transcribing);
    await open(tester, 'b');
    expect(batch.calls.single.cancel.isCancelled, isTrue);
    await tester.pump(allTries);
    expect(messages(), isEmpty);
    await end(tester);
  });

  testWidgets('its agent deleted: the take goes, and its upload', (
    tester,
  ) async {
    await tryingOnAWithBOpen(tester);
    batch.pending = Completer<String>();
    await tester.pump(const Duration(seconds: 2));
    expect(batch.calls, hasLength(2));
    await app.handleEventForTest('m', {
      'type': 'agent_deleted',
      'agentId': 'a',
      'payload': <String, dynamic>{'agentId': 'a'},
    });
    await settle(tester);
    expect(batch.calls.last.cancel.isCancelled, isTrue);
    await tester.pump(allTries);
    expect(messages(), isEmpty);
    expect(batch.calls, hasLength(2));
    await end(tester);
  });

  testWidgets('signed out: the take of an agent not on screen goes', (
    tester,
  ) async {
    await tryingOnAWithBOpen(tester);
    unawaited(app.logout());
    await tester.pump(allTries);
    expect(batch.calls, hasLength(1));
    expect(messages(), isEmpty);
    await end(tester);
  });

  testWidgets('sign-out confirmed: the words that come a moment later are not '
      'sent', (tester) async {
    await home(tester);
    batch.pending = Completer<String>();
    await speak(tester);
    expect(shown(tester).status, VoiceInputStatus.transcribing);
    unawaited(app.logout());
    expect(batch.calls.single.cancel.isCancelled, isTrue);
    batch.pending!.complete('chạy lại các test');
    await settle(tester);
    expect(messages(), isEmpty);
    await end(tester);
  });

  for (final (what, reply, line) in <(String, void Function(), String)>[
    (
      'no words heard',
      () => batch
        ..error = null
        ..replies.add(''),
      VoiceNotice.nothingHeard,
    ),
    (
      'a voice limit',
      () => batch.error = VoiceLimitException('a server message', daily: false),
      VoiceNotice.tooManyTakes,
    ),
  ]) {
    testWidgets('$what while another agent is open: its line shows once when '
        'its agent is opened again', (tester) async {
      await tryingOnAWithBOpen(tester);
      batch.replies.clear();
      reply();
      await tester.pump(allTries);
      expect(shown(tester).notice, isNull);
      await open(tester, 'a');
      expect(shown(tester).notice, line);
      await open(tester, 'b');
      await open(tester, 'a');
      expect(shown(tester).notice, isNull);
      await end(tester);
    });
  }

  testWidgets('words sent off screen take the pictures in the prompt with '
      'them', (tester) async {
    await tryingOnAWithBOpen(tester);
    final box = app.sentMessages.attachments('m', 'a')
      ..add(
        Attached.values.first,
        path: '/tmp/one.png',
        name: 'one.png',
        paste: () async => UploadEnd.pasted,
      );
    await tester.pump();
    expect(box.inPrompt, hasLength(1));
    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    expect(box.inPrompt, isEmpty);
    await end(tester);
  });

  testWidgets("a kept task said in the form, sent by the agent's mic, is the "
      "agent's: it goes there after another is opened", (tester) async {
    await home(tester);
    await openForm(tester);
    final onA = tester.widget<NewAgentPage>(find.byType(NewAgentPage)).voice!;
    await tester.tap(find.byType(TtyFieldMic));
    await tester.pump();
    recorderOf(onA).speak(800);
    batch.error = offline;
    await tester.tap(find.byType(TtyFieldMic));
    await tester.pump(allTries);
    expect(onA.kept, isNotNull);
    await closeFormOn(tester, 'a');

    batch
      ..error = null
      ..pending = Completer<String>();
    await tester.tap(mic);
    await settle(tester);
    await open(tester, 'b');
    batch.pending!.complete('chạy lại các test');
    await settle(tester);
    expect(messages(), [('a', 'chạy lại các test')]);
    await end(tester);
  });

  testWidgets("an agent's kept take tapped into the form, which then starts "
      'another: it does not go to the agent', (tester) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    await tester.pump(allTries);
    expect(shown(tester).kept, isNotNull);
    await openForm(tester);
    batch
      ..error = null
      ..pending = Completer<String>();
    await tester.tap(find.byType(TtyFieldMic));
    await settle(tester);
    await closeFormOn(tester, 'b');
    batch.pending!.complete('chạy lại các test');
    await tester.pump(allTries);
    await settle(tester);
    expect(messages(), isEmpty);
    await end(tester);
  });

  testWidgets("the keyboard of a page over the terminal stops nothing said to "
      'the agent', (tester) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    final onA = shown(tester);
    await openForm(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
    await settle(tester);
    expect(onA.tryingAgain, isTrue);
    tester.view.resetViewInsets();
    await closeFormOn(tester, 'a');
    await end(tester);
  });

  testWidgets('the session ends by itself: a take tried again and a kept one '
      'go, and nothing more goes up', (tester) async {
    await home(tester);
    batch.error = offline;
    await speak(tester);
    await tester.pump(allTries);
    final kept = shown(tester);
    expect(kept.kept, isNotNull);
    await open(tester, 'b');
    await speak(tester);
    final trying = shown(tester);
    expect(trying.tryingAgain, isTrue);
    final calls = batch.calls.length;

    app.authFailureForTest('Your sign-in expired. Sign in again.');
    batch.error = null;
    await tester.pump(allTries);
    expect(batch.calls, hasLength(calls));
    expect(kept.kept, isNull);
    expect(trying.kept, isNull);
    expect(messages(), isEmpty);
    await end(tester);
  });

  testWidgets('eight takes are kept for agents not on screen; over that the '
      'oldest goes, and its mic says so', (tester) async {
    await home(tester, agents: 10);
    batch.error = offline;
    for (var i = 0; i < 9; i++) {
      final id = String.fromCharCode(97 + i);
      if (i > 0) await open(tester, id);
      await speak(tester);
      await tester.pump(allTries);
      expect(shown(tester).kept, isNotNull);
    }
    await open(tester, 'j');
    await open(tester, 'a');
    expect(shown(tester).kept, isNull);
    expect(shown(tester).notice, VoiceNotice.lost);
    await open(tester, 'b');
    expect(shown(tester).kept, isNotNull);
    await end(tester);
  });
}
