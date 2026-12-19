import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_captions.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_fab.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// The words show while you speak (#5723, direction A): a person taps the mic on an agent's page,
/// talks, sees the words arrive in the card above the mic, taps again, and the words are sent.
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
  final card = find.byKey(const ValueKey('voice-captions'));
  final tag = find.byKey(const ValueKey('voice-captions-tag'));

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
      MaterialApp(
        home: TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: voice,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  List<Object?> messages() => [
    for (final (type, payload) in sent)
      if (type == 'message') (payload as Map)['content'],
  ];

  /// The card's words, as one string.
  String cardText(WidgetTester tester) => tester
      .widget<RichText>(
        find.descendant(
          of: find.byKey(const ValueKey('voice-captions-words')),
          matching: find.byType(RichText),
        ),
      )
      .text
      .toPlainText();

  /// The span holding [text] in the card.
  TextSpan spanOf(WidgetTester tester, String text) {
    final root = tester
        .widget<RichText>(
          find.descendant(
            of: find.byKey(const ValueKey('voice-captions-words')),
            matching: find.byType(RichText),
          ),
        )
        .text;
    TextSpan? found;
    root.visitChildren((span) {
      if (span is TextSpan && span.text == text) found = span;
      return found == null;
    });
    return found!;
  }

  testWidgets('tap, talk, see the words arrive, tap: they are sent once', (
    tester,
  ) async {
    await open(tester);
    expect(card, findsNothing);

    await tester.tap(mic);
    await tester.pump();
    expect(card, findsOneWidget);
    expect(cardText(tester), 'listening…');
    expect(find.text('vi'), findsOneWidget);

    recorder.speak(1400);
    await tester.pump();
    expect(cardText(tester), 'hearing you…');

    backend.socket.partial('Sửa lối');
    await tester.pump();
    expect(cardText(tester), 'Sửa lối');
    final open1 = spanOf(tester, 'Sửa lối');
    expect(open1.style?.decorationStyle, TextDecorationStyle.dotted);

    backend.socket
      ..partial('Sửa lỗi đăng nhập trên trang web,', isFinal: true, end: 0.4)
      ..partial('rồi chạy lại');
    await tester.pump();
    expect(cardText(tester), 'Sửa lỗi đăng nhập trên trang web, rồi chạy lại');
    expect(
      spanOf(tester, 'Sửa lỗi đăng nhập trên trang web,').style?.decoration,
      isNull,
    );
    expect(
      spanOf(tester, 'rồi chạy lại').style?.decorationStyle,
      TextDecorationStyle.dotted,
    );

    // The take's clock, by the red dot.
    expect(find.text('●'), findsOneWidget);
    expect(find.textContaining(RegExp(r'^ \d+:\d\d$')), findsOneWidget);

    await tester.tap(mic);
    await tester.pump();
    expect(backend.socket.said, ['finalize']);
    const said =
        'Sửa lỗi đăng nhập trên trang web, rồi chạy lại các bài test và báo cho tôi kết quả nhé.';
    backend.socket.done(said);
    await tester.pump();
    await tester.pump();
    expect(messages(), [said]);
    expect(batch.calls, isEmpty);

    // The final words, all settled, lift away with the mic's tick.
    expect(cardText(tester), said);
    await tester.pump(const Duration(milliseconds: 16));
    await tester.pump(VoiceMicFab.sentHold);
    await tester.pump(const Duration(milliseconds: 16));
    expect(card, findsNothing);
    expect(messages(), [said]);
  });

  testWidgets('a long take keeps its last lines, and a tap shows it all', (
    tester,
  ) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    recorder.speak(400);
    const sentence =
        'Được rồi, mình muốn đổi cách trang đăng nhập xử lý khi token hết hạn.';
    for (var i = 1; i <= 8; i++) {
      backend.socket.partial(sentence, isFinal: true, end: i * 4.0);
    }
    await tester.pump();

    final words = 8 * sentence.split(' ').length;
    expect(find.text('$words words · tap for all'), findsOneWidget);
    expect(find.byType(ShaderMask), findsOneWidget);
    final collapsed = tester.getSize(card).height;

    await tester.tap(card);
    await tester.pump();
    expect(find.byType(ShaderMask), findsNothing);
    expect(tester.getSize(card).height, greaterThan(collapsed));
    expect(tester.widget<Text>(tag).data, '$words words · tap for all');

    voice.clear();
    await tester.pump();
    expect(card, findsNothing);
  });

  testWidgets("the card's Retry goes where its page says at the tap, as the "
      "mic's does", (tester) async {
    final got = <String>[];
    Future<bool> first(String text) async {
      got.add('first: $text');
      return true;
    }

    Future<bool> second(String text) async {
      got.add('second: $text');
      return true;
    }

    var target = first;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: VoiceCaptionsCard(voice: voice, sendTo: () => target),
          ),
        ),
      ),
    );
    unawaited(voice.startListening());
    await tester.pump();
    recorder.speak(800);
    backend.socket.drop();
    batch.error = DioException(
      requestOptions: RequestOptions(path: '/api/voice/stt'),
      type: DioExceptionType.connectionError,
    );
    unawaited(voice.submit(first));
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(voice.kept, isNotNull);

    // What the page sends to now, not what it sent to when the card was drawn.
    target = second;
    batch
      ..error = null
      ..replies.add('gửi');
    await tester.tap(find.byKey(const ValueKey('voice-captions-Retry')));
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(got, ['second: gửi']);
    await tester.pump(const Duration(seconds: 2));
  });
}
