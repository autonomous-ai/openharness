import 'package:flutter/gestures.dart' show kLongPressTimeout;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_language.dart';
import 'package:harness_mobile/phone/voice_language_store.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// The mic after its long press (the language menu): whatever became of the press — a language
/// picked, the menu dismissed, the press cancelled or cut off by the app leaving — the next tap
/// starts a take. A mic that stops answering is the complaint #5723 answers.
void main() {
  late AppNotifier app;
  late TerminalSession session;
  late VoiceInputController voice;
  late ValueNotifier<String> language;
  late FakeVoiceRecorder recorder;
  late FakeVoiceStreamBackend backend;

  final mic = find.byKey(const ValueKey('voice-mic'));
  final menu = find.text('Voice input language');

  setUp(() {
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
            send: (_, _) async => true,
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream';
    app.adoptSessionForTest(session);
    language = ValueNotifier('en');
    recorder = FakeVoiceRecorder();
    backend = FakeVoiceStreamBackend();
    voice = VoiceInputController(
      transcriber: FakeTranscriber().call,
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

  /// Lets a sheet open or close, frame by frame.
  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> expectTapStartsATake(WidgetTester tester) async {
    expect(menu, findsNothing);
    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
    expect(recorder.starts, 1);
    voice.clear();
    await tester.pump();
  }

  testWidgets('a long press, a language picked, then a tap starts a take', (
    tester,
  ) async {
    await open(tester);
    await tester.longPress(mic);
    await settle(tester);
    expect(menu, findsOneWidget);

    // The language already chosen: picking it writes nothing to the phone's files.
    await tester.tap(find.text(voiceLanguageName(voiceLanguageStore.value)));
    await settle(tester);

    await expectTapStartsATake(tester);
  });

  testWidgets('a long press, its menu dismissed, then a tap starts a take', (
    tester,
  ) async {
    await open(tester);
    await tester.longPress(mic);
    await settle(tester);
    expect(menu, findsOneWidget);

    // Dismissed by a tap above it, on the scrim.
    await tester.tapAt(const Offset(187, 40));
    await settle(tester);

    await expectTapStartsATake(tester);
  });

  testWidgets('a long press the system cancels, then a tap starts a take', (
    tester,
  ) async {
    await open(tester);
    final press = await tester.startGesture(tester.getCenter(mic));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
    await settle(tester);
    expect(menu, findsOneWidget);
    await press.cancel();
    await settle(tester);
    Navigator.of(tester.element(menu)).pop();
    await settle(tester);

    await expectTapStartsATake(tester);
  });

  testWidgets('a press cut short by the app leaving, then a tap starts a '
      'take', (tester) async {
    await open(tester);
    final press = await tester.startGesture(tester.getCenter(mic));
    await tester.pump(const Duration(milliseconds: 200));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await press.cancel();
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await settle(tester);

    await expectTapStartsATake(tester);
  });
}
