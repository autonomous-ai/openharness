import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// Every state of a take on an agent's page, as a person goes through it (#5723, direction A):
/// speaking with no words, a mic that hears nothing, the network gone, a take called off and
/// brought back, one that could not be transcribed, the long wait of a second try, the limits, and
/// a take ended by the app leaving — each with its line, and its buttons on the card.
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
  Finder button(String label) => find.byKey(ValueKey('voice-captions-$label'));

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

  /// Starts a take and says something the stream confirms.
  Future<void> startSaying(WidgetTester tester, String words) async {
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 300);
    backend.socket.partial(words, isFinal: true, end: 0.3);
    await tester.pump();
  }

  testWidgets('4 · speaking with no words: said at 3 s, and that the audio is '
      'kept at 6 s', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 3100);
    expect(find.text('hearing you · no words yet'), findsOneWidget);
    expect(find.text('hearing you…'), findsOneWidget);
    await talk(tester, 3000);
    expect(find.text('no words yet · audio is kept'), findsOneWidget);
    voice.clear();
    await tester.pump();
  });

  testWidgets('5 · no sound from the mic, while the take runs', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 3100, amplitude: 0);
    expect(
      find.text('no sound from the mic · check its input'),
      findsOneWidget,
    );
    expect(find.text('listening…'), findsOneWidget);
    voice.clear();
    await tester.pump();
  });

  testWidgets('6 · the network drops: live words paused at once, the whole '
      'take kept at the stop; Copy, then Retry sends it', (tester) async {
    final copied = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      },
    );
    await open(tester);
    await startSaying(tester, 'Sửa lỗi đăng nhập trên trang web,');
    backend.socket.drop();
    await tester.pump();
    expect(find.text('live words paused · still recording'), findsOneWidget);

    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);

    expect(messages(), isEmpty);
    expect(find.text('offline · the whole take is kept'), findsOneWidget);
    expect(find.text('heard so far'), findsOneWidget);
    expect(find.text('Sửa lỗi đăng nhập trên trang web,'), findsOneWidget);
    expect(button('Delete'), findsOneWidget);

    await tester.tap(button('Copy'));
    await tester.pump();
    expect(copied, ['Sửa lỗi đăng nhập trên trang web,']);
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));

    batch
      ..error = null
      ..replies.add('Sửa lỗi đăng nhập trên trang web, rồi chạy lại các test.');
    await tester.tap(button('Retry'));
    await settle(tester);
    expect(messages(), [
      'Sửa lỗi đăng nhập trên trang web, rồi chạy lại các test.',
    ]);
    expect(find.text('offline · the whole take is kept'), findsNothing);
    await tester.pump(const Duration(seconds: 2));
    expect(card, findsNothing);
  });

  for (final (why, fail) in <(String, void Function(FakeVoiceStreamBackend))>[
    ('no sign-in', (backend) => backend.tokenFails = true),
    ('no upgrade', (backend) => backend.readyAtOnce = false),
    ('no ready', (backend) => backend.neverReady = true),
  ]) {
    testWidgets('6 · live words that never start ($why): paused, said at '
        'once', (tester) async {
      fail(backend);
      await open(tester);
      await tester.tap(mic);
      // Within the open and ready waits, and no buffer to wake the page.
      for (var i = 0; i < 45; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(find.text('live words paused · still recording'), findsOneWidget);
      voice.clear();
      await tester.pump();
    });
  }

  testWidgets('too many takes is said while the take runs, not as paused', (
    tester,
  ) async {
    backend.refusals.add(429);
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await tester.pump();
    expect(find.text('too many takes · wait a minute'), findsOneWidget);
    expect(find.text('live words paused · still recording'), findsNothing);
    voice.clear();
    await tester.pump();
  });

  testWidgets('8 · swipe down to cancel, Undo, then Send: sent once', (
    tester,
  ) async {
    await open(tester);
    await startSaying(tester, 'chạy lại các test');
    await tester.drag(mic, const Offset(0, 60));
    await tester.pump();
    await tester.pump();

    expect(messages(), isEmpty);
    expect(card, findsNothing);
    expect(find.text('cancelled'), findsOneWidget);
    await tester.tap(button('Undo'));
    await tester.pump();

    expect(find.text('back · not sent'), findsOneWidget);
    expect(find.text('kept · not sent'), findsOneWidget);
    expect(find.text('chạy lại các test'), findsOneWidget);
    batch.replies.add('chạy lại các test');
    await tester.tap(button('Send'));
    await settle(tester);
    expect(messages(), ['chạy lại các test']);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('8 · after Undo, a tap on the mic sends the take, once', (
    tester,
  ) async {
    await open(tester);
    await startSaying(tester, 'chạy lại các test');
    await tester.drag(mic, const Offset(0, 60));
    await tester.pump();
    await tester.pump();
    await tester.tap(button('Undo'));
    await tester.pump();
    expect(find.text('back · not sent'), findsOneWidget);

    batch.replies.add('chạy lại các test');
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), ['chạy lại các test']);
    expect(recorder.starts, 1, reason: 'no new take was started');
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('8 · without Undo, the take goes after 5 s', (tester) async {
    await open(tester);
    await startSaying(tester, 'không gửi');
    await tester.drag(mic, const Offset(0, 60));
    await tester.pump();
    expect(button('Undo'), findsOneWidget);
    await tester.pump(VoiceInputController.noticeLinger);
    await tester.pump();
    expect(button('Undo'), findsNothing);
    expect(find.text('cancelled'), findsNothing);
    expect(voice.kept, isNull);
    expect(messages(), isEmpty);
  });

  testWidgets("9 · couldn't transcribe: audio kept, Delete or Retry without "
      'speaking again', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 600);
    backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
    batch.fails = true;
    await tester.tap(mic);
    await settle(tester);

    expect(find.text("couldn't transcribe · audio kept"), findsOneWidget);
    expect(find.text('take 0:00'), findsOneWidget);
    expect(find.text('0:00 of speech · kept on this phone'), findsOneWidget);
    expect(button('Copy'), findsNothing, reason: 'nothing heard to copy');

    await tester.tap(button('Delete'));
    await tester.pump();
    expect(card, findsNothing);
    expect(find.text("couldn't transcribe · audio kept"), findsNothing);
    expect(messages(), isEmpty);
  });

  testWidgets('the mic on a kept take is its Retry', (tester) async {
    await open(tester);
    await startSaying(tester, 'một hai');
    backend.socket.drop();
    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);
    expect(voice.kept, isNotNull);

    batch
      ..error = null
      ..replies.add('một hai ba');
    await tester.tap(mic);
    await settle(tester);
    expect(messages(), ['một hai ba']);
    expect(recorder.starts, 1, reason: 'no new take was started');
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('after no words heard, the mic starts a new take, which '
      'replaces the kept one', (tester) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 600);
    await tester.tap(mic);
    backend.socket.done('');
    await settle(tester);
    expect(find.text('no words heard · audio is kept'), findsOneWidget);
    expect(button('Retry'), findsOneWidget);

    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
    expect(recorder.starts, 2);
    expect(voice.kept, isNull);
    voice.clear();
    await tester.pump();
  });

  testWidgets('after too many takes, the mic starts a new take', (
    tester,
  ) async {
    backend.refusals.add(429);
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 500);
    await tester.tap(mic);
    await settle(tester);
    expect(voice.kept?.why, VoiceKeptWhy.refused);

    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
    expect(recorder.starts, 2);
    expect(batch.calls, isEmpty);
    voice.clear();
    await tester.pump();
  });

  testWidgets('the long wait of a second try has its line on the card', (
    tester,
  ) async {
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 1500);
    expect(find.text('hearing you…'), findsOneWidget);
    backend.socket.drop();
    batch.offersFallback = true;
    final first = batch.pending = Completer<String>();
    await tester.tap(mic);
    await tester.pump();
    // The first answer is empty; the second try is held open.
    batch.pending = Completer<String>();
    first.complete('');
    await tester.pump();
    await tester.pump();

    expect(find.byKey(const ValueKey('voice-captions-wait')), findsOneWidget);
    expect(
      find.textContaining(RegExp(r'^trying again · \d:\d\d · audio is kept$')),
      findsOneWidget,
    );
    // Said on the card, not again on the line under it.
    expect(find.text('trying again · audio is kept'), findsNothing);
    // The recording is over: the card does not say it hears anyone.
    expect(find.text('hearing you…'), findsNothing);
    expect(find.text('listening…'), findsNothing);
    voice.cancel();
    await tester.pump(VoiceInputController.noticeLinger);
  });

  testWidgets('too many takes: said, and the take kept', (tester) async {
    backend.refusals.add(429);
    await open(tester);
    await tester.tap(mic);
    await tester.pump();
    await talk(tester, 500);
    await tester.tap(mic);
    await settle(tester);
    expect(find.text('too many takes · wait a minute'), findsOneWidget);
    expect(button('Retry'), findsOneWidget);
    expect(batch.calls, isEmpty);
  });

  testWidgets('the app leaving ends the take: kept with Retry, nothing sent', (
    tester,
  ) async {
    await open(tester);
    await startSaying(tester, 'một hai ba');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await settle(tester);

    expect(messages(), isEmpty);
    expect(find.text('take interrupted · audio is kept'), findsOneWidget);
    expect(find.text('một hai ba'), findsOneWidget);
    expect(button('Retry'), findsOneWidget);
  });

  testWidgets('VoiceOver: the buttons say what they do, and the line is '
      'announced', (tester) async {
    final semantics = tester.ensureSemantics();
    await open(tester);
    await startSaying(tester, 'một hai');
    backend.socket.drop();
    await talk(tester, 500);
    batch.error = offline;
    await tester.tap(mic);
    await settle(tester);

    for (final label in ['Delete', 'Copy', 'Retry']) {
      final node = tester.getSemantics(button(label));
      expect(node.label, label);
      expect(node.flagsCollection.isButton, isTrue);
    }
    final line = tester.getSemantics(
      find.text('offline · the whole take is kept'),
    );
    expect(line.flagsCollection.isLiveRegion, isTrue);
    semantics.dispose();
  });

  for (final light in [false, true]) {
    testWidgets('${light ? 'light' : 'dark'}: the words read on the card', (
      tester,
    ) async {
      if (light) {
        AppTheme.palette.value = HarnessPalette.paper;
        AppTheme.brightness.value = Brightness.light;
        AppTheme.terminalPaletteOverride.value = HarnessPalette.paper;
      }
      addTearDown(() {
        AppTheme.palette.value = HarnessPalette.graphite;
        AppTheme.brightness.value = Brightness.dark;
        AppTheme.terminalPaletteOverride.value = null;
      });
      await open(tester);
      await tester.tap(mic);
      await tester.pump();
      await talk(tester, 300);
      backend.socket
        ..partial('Sửa lỗi,', isFinal: true, end: 0.3)
        ..partial('rồi chạy');
      await tester.pump();

      final box = tester.widget<DecoratedBox>(
        find.descendant(of: card, matching: find.byType(DecoratedBox)).first,
      );
      final ground = (box.decoration as BoxDecoration).color!;
      expect(ground.computeLuminance() > .5, light);
      final words = tester.widget<RichText>(
        find.descendant(
          of: find.byKey(const ValueKey('voice-captions-words')),
          matching: find.byType(RichText),
        ),
      );
      // The text's own span, under the one the default style wraps it in.
      final span = (words.text as TextSpan).children!.single as TextSpan;
      final settled = span.style!.color!;
      final unsettled = (span.children!.last as TextSpan).style!.color!;
      // Settled words at body contrast; the open ones faint but still readable.
      expect(_contrast(settled, ground), greaterThan(7));
      expect(_contrast(unsettled, ground), greaterThan(4.5));
      voice.clear();
      await tester.pump();
    });
  }
}

double _contrast(Color a, Color b) {
  final la = a.computeLuminance(), lb = b.computeLuminance();
  final hi = la > lb ? la : lb, lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}
