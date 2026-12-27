import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart' show VoiceLimitException;
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty_controls.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// Every state of a take on an agent's page, as a person goes through it (#5803): no words on
/// screen while speaking, only the mic's faces and, when something went wrong, its one line.
/// The take still streams underneath, and its final text is sent once at the stop.
void main() {
  late AppNotifier app;
  late TerminalSession session;
  late VoiceInputController voice;
  late ValueNotifier<String> language;
  late FakeTranscriber batch;
  late FakeVoiceRecorder recorder;
  late FakeVoiceStreamBackend backend;
  late List<(String, Object)> sent;

  final mic = find.byKey(const ValueKey('voice-mic'));

  final offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );

  setUp(() {
    sent = [];
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a',
            agentName: 'Agent',
            engineId: 'claude',
            send: (type, payload) async {
              sent.add((type, payload));
              return true;
            },
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream';
    app.adoptSessionForTest(session);
    language = ValueNotifier('vi');
    batch = FakeTranscriber();
    recorder = FakeVoiceRecorder();
    backend = FakeVoiceStreamBackend();
    voice = VoiceInputController(
      transcriber: batch.call,
      recorder: recorder,
      language: language,
      stream: backend.dial,
    );
  });

  tearDown(() {
    voice.dispose();
    language.dispose();
    app.dispose();
  });

  Future<void> open(WidgetTester tester) async {
    await tester.binding.setSurfaceSize(const Size(375, 667));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      BrightnessScope(
        child: MaterialApp(
          home: TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            voice: voice,
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  List<Object?> messages() => [
    for (final (type, payload) in sent)
      if (type == 'message') (payload as Map)['content'],
  ];

  VoiceMicFace face(WidgetTester tester) =>
      tester.widget<VoiceMicButton>(find.byType(VoiceMicButton)).face;

  /// Talks for [ms], a tenth of a second at a time, as a microphone delivers.
  Future<void> talk(WidgetTester tester, int ms, {int amplitude = 9000}) async {
    for (var spoken = 0; spoken < ms; spoken += 100) {
      recorder.speak(100, amplitude: amplitude);
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// Lets a send's awaited steps run.
  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();
    }
  }

  /// Nothing of the take is on screen: no words, no listening words, no clock.
  void expectNoWords() {
    for (final text in [
      'Sửa lỗi đăng nhập,',
      'rồi chạy',
      'Sửa lỗi đăng nhập, rồi chạy',
      'listening…',
      'hearing you…',
      '0:00',
      '0:01',
      'VI',
    ]) {
      expect(find.text(text), findsNothing, reason: text);
    }
    expect(find.textContaining('Sửa'), findsNothing);
  }

  /// Starts a take and says something the stream confirms, then drops the stream.
  Future<void> startSaying(WidgetTester tester, String words) async {
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 300);
    backend.socket.partial(words, isFinal: true, end: 0.3);
    await tester.pump();
  }

  testWidgets('a streamed take shows no words while it is spoken, and its '
      'final text is sent once at the stop', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    expect(face(tester), VoiceMicFace.listening);
    await talk(tester, 1400);
    backend.socket
      ..partial('Sửa lỗi đăng nhập,', isFinal: true, end: 0.3)
      ..partial('rồi chạy');
    await tester.pump();
    expectNoWords();
    expect(face(tester), VoiceMicFace.listening);

    await tester.tap(mic);
    await tester.pump();
    expect(backend.socket.said, ['finalize']);
    backend.socket.done('Sửa lỗi đăng nhập, rồi chạy lại.');
    await settle(tester);

    expect(messages(), ['Sửa lỗi đăng nhập, rồi chạy lại.']);
    expect(batch.calls, isEmpty);
    expectNoWords();
    await tester.pump(const Duration(seconds: 2));
    expect(messages(), hasLength(1));
  });

  /// The status line above the mic, if anything is on it.
  final statusLine = find.byWidgetPredicate(
    (widget) => widget.runtimeType.toString() == '_StatusLine',
  );

  for (final (name, record) in <(String, Future<void> Function(WidgetTester))>[
    (
      'a socket lost mid-take',
      (tester) async {
        await talk(tester, 500);
        backend.socket.drop();
        await tester.pump();
        await talk(tester, 3000);
      },
    ),
    ('a long take with a voice and no words', (tester) => talk(tester, 6100)),
    ('a dead mic from the start', (tester) => talk(tester, 6100, amplitude: 0)),
  ]) {
    testWidgets('$name: no line while the take records', (tester) async {
      await open(tester);
      await tester.tap(mic);
      await tester.pump();
      await record(tester);
      expect(voice.status, VoiceInputStatus.listening);
      expect(voice.notice, isNull);
      expect(statusLine, findsNothing);
      expect(face(tester), VoiceMicFace.listening);
      voice.clear();
      await tester.pump();
    });
  }

  testWidgets('a dead mic says so at the stop, and keeps nothing', (
    tester,
  ) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 3100, amplitude: 0);
    await tester.tap(mic);
    await settle(tester);
    expect(
      find.text('no sound from the mic · check its input'),
      findsOneWidget,
    );
    expect(statusLine, findsOneWidget);
    expect(voice.kept, isNull);
    expect(messages(), isEmpty);
    await tester.pump(VoiceInputController.noticeLinger);
  });

  testWidgets('offline at the stop: its line and the retry face; a tap sends '
      'it, once', (tester) async {
    await open(tester);
    await startSaying(tester, 'một hai');
    backend.socket.drop();
    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
    await tester.pump(allTries);

    expect(messages(), isEmpty);
    expect(find.text('offline · tap the mic to send'), findsOneWidget);
    expect(face(tester), VoiceMicFace.retry);
    // The line stays while the take is kept.
    await tester.pump(VoiceInputController.noticeLinger * 2);
    expect(find.text('offline · tap the mic to send'), findsOneWidget);

    batch
      ..error = null
      ..pending = Completer<String>();
    await tester.tap(mic);
    await tester.pump();
    // The kept take heard again: the mic busy, and no line.
    expect(face(tester), VoiceMicFace.busy);
    expect(find.text('offline · tap the mic to send'), findsNothing);
    expectNoWords();

    batch.pending!.complete('ba');
    await settle(tester);
    expect(messages(), ['một hai ba']);
    expect(recorder.starts, 1, reason: 'no new take was started');
    expect(voice.kept, isNull);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets("couldn't transcribe: its line and the retry face; a tap sends "
      'it, once', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 600);
    backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
    batch.fails = true;
    await tester.tap(mic);
    await settle(tester);

    expect(find.text('audio is kept · tap the mic to send'), findsOneWidget);
    expect(face(tester), VoiceMicFace.retry);
    expect(messages(), isEmpty);

    batch
      ..fails = false
      ..replies.add('chạy lại các test');
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), ['chạy lại các test']);
    expect(recorder.starts, 1, reason: 'no new take was started');
    expect(find.text('audio is kept · tap the mic to send'), findsNothing);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('the app leaving ends the take: its line, nothing sent by '
      'itself; a tap sends it, once', (tester) async {
    await open(tester);
    await startSaying(tester, 'một hai ba');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await settle(tester);
    await tester.pump(VoiceInputController.noticeLinger * 2);

    expect(messages(), isEmpty);
    expect(find.text('take interrupted · tap the mic to send'), findsOneWidget);
    expect(face(tester), VoiceMicFace.retry);
    expectNoWords();

    // Every word was confirmed before the app left: nothing goes up.
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), ['một hai ba']);
    expect(batch.calls, isEmpty);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('no words after the second try: its line, nothing kept; a tap '
      'starts a new take', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 600);
    final again = batch.pending = Completer<String>();
    await tester.tap(mic);
    backend.socket.done('');
    await settle(tester);

    // The second try: its line, and the mic busy.
    expect(find.text('trying again · audio is kept'), findsOneWidget);
    expect(face(tester), VoiceMicFace.busy);
    expect(batch.calls.single.fallback, isTrue);

    again.complete('');
    await settle(tester);
    expect(find.text('no words heard'), findsOneWidget);
    expect(voice.kept, isNull);
    expect(face(tester), VoiceMicFace.talk);

    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
    expect(recorder.starts, 2);
    expect(messages(), isEmpty);
    voice.clear();
    await tester.pump();
  });

  for (final (name, refuse, line) in <(String, void Function(), String)>[
    (
      'too many takes',
      () => backend.refusals.add(429),
      'too many takes · wait a minute',
    ),
    (
      'a spent day',
      () => backend.socket.say({
        'type': 'error',
        'code': 'DAILY_VOICE_LIMIT_REACHED',
        'resetAt': DateTime(2026, 12, 20, 7, 5).toUtc().toIso8601String(),
      }),
      'voice limit reached · resets 07:05',
    ),
  ]) {
    testWidgets('$name: no line while the take records; at the stop its line, '
        'nothing kept; a tap starts a new take', (tester) async {
      await open(tester);
      if (name == 'too many takes') refuse();
      await tester.tap(mic);
      await tester.pump();
      if (name != 'too many takes') refuse();
      await talk(tester, 500);
      expect(find.text(line), findsNothing);

      await tester.tap(mic);
      await settle(tester);
      expect(find.text(line), findsOneWidget);
      expect(voice.kept, isNull);
      expect(batch.calls, isEmpty);
      expect(face(tester), VoiceMicFace.talk);

      await tester.tap(mic);
      await tester.pump();
      expect(voice.status, VoiceInputStatus.listening);
      expect(recorder.starts, 2);
      expect(messages(), isEmpty);
      voice.clear();
      await tester.pump();
    });
  }

  for (final (name, refusal, line) in <(String, VoiceLimitException, String)>[
    (
      'too many takes',
      VoiceLimitException('Too many voice clips', daily: false),
      'too many takes · wait a minute',
    ),
    (
      'a spent day',
      VoiceLimitException(
        'Daily voice limit reached',
        daily: true,
        resetAt: DateTime(2026, 12, 20, 7, 5),
      ),
      'voice limit reached · resets 07:05',
    ),
  ]) {
    testWidgets('$name from the batch path, the stream failed: its line at the '
        'stop, nothing kept', (tester) async {
      await open(tester);
      await tester.tap(mic);
      await tester.pump();
      await talk(tester, 500);
      backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
      batch.error = refusal;
      await tester.tap(mic);
      await settle(tester);

      expect(find.text(line), findsOneWidget);
      expect(voice.kept, isNull);
      expect(face(tester), VoiceMicFace.talk);
      expect(messages(), isEmpty);
      await tester.pump(VoiceInputController.noticeLinger);
    });
  }

  testWidgets('a swipe down while listening drops the take: nothing sent, no '
      'line, nothing kept', (tester) async {
    await open(tester);
    await startSaying(tester, 'không gửi');
    await tester.drag(mic, const Offset(0, 60));
    await settle(tester);

    expect(messages(), isEmpty);
    expect(voice.kept, isNull);
    expect(voice.notice, isNull);
    expect(find.text('cancelled'), findsNothing);
    expect(find.text('Undo'), findsNothing);
    expect(face(tester), VoiceMicFace.talk);
    expect(backend.socket.said, ['close']);
    await tester.pump(VoiceInputController.noticeLinger);
    expect(voice.kept, isNull);
  });

  testWidgets('a swipe down during the second try drops the take: nothing '
      'sent, nothing kept', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 600);
    batch.pending = Completer<String>();
    await tester.tap(mic);
    backend.socket.done('');
    await settle(tester);
    expect(find.text('trying again · audio is kept'), findsOneWidget);

    await tester.drag(mic, const Offset(0, 60));
    await settle(tester);
    expect(batch.calls.last.cancel.isCancelled, isTrue);
    expect(find.text('trying again · audio is kept'), findsNothing);
    expect(voice.kept, isNull);
    expect(voice.notice, isNull);
    expect(messages(), isEmpty);
    expect(face(tester), VoiceMicFace.talk);
  });

  /// A take said and stopped whose first upload fails offline: tried again by itself.
  Future<void> failOnce(WidgetTester tester) async {
    await open(tester);
    await startSaying(tester, 'một hai');
    backend.socket.drop();
    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
    expect(find.text('trying again · audio is kept'), findsOneWidget);
    expect(face(tester), VoiceMicFace.busy);
    batch.error = null;
  }

  testWidgets('an upload that fails: its line and a busy mic, then sent by '
      'itself, once', (tester) async {
    await failOnce(tester);
    batch.replies.add('ba bốn');
    // A tap starts nothing.
    await tester.tap(mic);
    await tester.pump(const Duration(seconds: 1));
    expect(recorder.starts, 1);
    expect(messages(), isEmpty);

    await tester.pump(const Duration(seconds: 1));
    await settle(tester);
    expect(messages(), ['một hai ba bốn']);
    expect(find.text('trying again · audio is kept'), findsNothing);
    await tester.pump(allTries);
    expect(face(tester), VoiceMicFace.talk);
    expect(messages(), hasLength(1));
    expect(batch.calls, hasLength(2));
  });

  testWidgets('a swipe down while an upload waits to be sent again drops the '
      'take: nothing more goes up, nothing sent', (tester) async {
    await failOnce(tester);
    await tester.drag(mic, const Offset(0, 60));
    await settle(tester);
    expect(find.text('trying again · audio is kept'), findsNothing);
    expect(face(tester), VoiceMicFace.talk);
    expect(voice.kept, isNull);
    await tester.pump(allTries);
    expect(batch.calls, hasLength(1));
    expect(messages(), isEmpty);
  });

  testWidgets('the keyboard coming up while a take is tried again keeps it for '
      'a tap', (tester) async {
    await failOnce(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump();
    await tester.pump();
    expect(voice.kept, isNotNull);
    await tester.pump(allTries);
    expect(voice.kept, isNotNull);
    expect(batch.calls, hasLength(1));
    expect(messages(), isEmpty);
  });

  void keyboardUp(WidgetTester tester) {
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
  }

  testWidgets('the keyboard coming up during the first upload keeps the take, '
      'and a tap sends it', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 500);
    backend.socket.drop();
    batch.pending = Completer<String>();
    await tester.tap(mic);
    await settle(tester);
    expect(voice.status, VoiceInputStatus.transcribing);
    keyboardUp(tester);
    await settle(tester);
    expect(voice.kept, isNotNull);
    expect(batch.calls.single.cancel.isCancelled, isTrue);
    // More of its ticks leave it.
    tester.view.viewInsets = const FakeViewPadding(bottom: 910);
    await settle(tester);
    expect(voice.kept, isNotNull);

    tester.view.resetViewInsets();
    await tester.pump(const Duration(seconds: 1));
    batch
      ..pending = null
      ..replies.add('một hai');
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), ['một hai']);
    await tester.pump(allTries);
  });

  testWidgets('the keyboard coming up over words held from a failed send '
      'leaves them, and a kept take with them', (tester) async {
    await open(tester);
    unawaited(voice.submitText('một hai', (_) async => false));
    await settle(tester);
    await voice.startListening();
    recorder.speak(500);
    backend.socket.drop();
    batch.error = offline;
    unawaited(voice.submit((_) async => true));
    await tester.pump(allTries);
    expect(voice.kept, isNotNull);
    expect(voice.transcript, 'một hai');
    keyboardUp(tester);
    await settle(tester);
    expect(voice.kept, isNotNull);
    expect(voice.transcript, 'một hai');
    await tester.pump(allTries);
    await tester.pump(const Duration(seconds: 1));
  });

  Future<void> openFind(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalSearchOverlay(
            notifier: app,
            animation: const AlwaysStoppedAnimation(1),
            onClose: () {},
            showing: (machineId: 'm', agentId: 'a'),
            voice: voice,
          ),
        ),
      ),
    );
    await tester.pump();
  }

  Future<void> closeFind(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(allTries);
  }

  final fieldMic = find.byType(TtyFieldMic);

  String query(WidgetTester tester) => tester
      .widget<EditableText>(find.byType(EditableText).first)
      .controller
      .text;

  testWidgets("a take said into Find and kept: its mic sends it into the "
      'search', (tester) async {
    await openFind(tester);
    await tester.tap(fieldMic);
    await tester.pump();
    recorder.speak(500);
    backend.socket.drop();
    batch.error = offline;
    await tester.tap(fieldMic);
    await settle(tester);
    await tester.pump(allTries);
    expect(voice.kept, isNotNull);

    batch
      ..error = null
      ..replies.add('docker');
    await tester.tap(fieldMic);
    await settle(tester);
    expect(recorder.starts, 1);
    expect(voice.kept, isNull);
    expect(query(tester), 'docker');
    expect(messages(), isEmpty);
    await closeFind(tester);
  });

  testWidgets("a take said to an agent leaves Find no mic, tried again or "
      'kept: its field still takes a name', (tester) async {
    await failOnce(tester);
    batch.error = offline;
    await openFind(tester);
    expect(voice.tryingAgain, isTrue);
    expect(fieldMic, findsNothing);
    await tester.pump(allTries);
    expect(voice.kept, isNotNull);
    expect(fieldMic, findsNothing);
    await tester.enterText(find.byType(EditableText).first, 'docker');
    await tester.pump();
    expect(query(tester), 'docker');
    expect(voice.kept, isNotNull);

    // Gone: Find's mic is back.
    await tester.enterText(find.byType(EditableText).first, '');
    voice.deleteKept();
    await tester.pump();
    expect(fieldMic, findsOneWidget);
    await closeFind(tester);
  });

  testWidgets("a swipe down on a kept take's retry face deletes it, and its "
      'line', (tester) async {
    await open(tester);
    await startSaying(tester, 'một hai');
    backend.socket.drop();
    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
    await tester.pump(allTries);
    expect(face(tester), VoiceMicFace.retry);

    await tester.drag(mic, const Offset(0, 60));
    await settle(tester);
    expect(voice.kept, isNull);
    expect(find.text('offline · tap the mic to send'), findsNothing);
    expect(face(tester), VoiceMicFace.talk);
    expect(messages(), isEmpty);
    expect(batch.calls, hasLength(4), reason: 'nothing more goes up');
  });
}
