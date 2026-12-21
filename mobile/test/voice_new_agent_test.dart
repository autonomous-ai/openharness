import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/tty_controls.dart' show TtyFieldMic;
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'voice_fakes.dart';

class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'ready',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => {};
}

/// The new-agent page's field mic streams as the terminal's does (#5723): nothing shows while the
/// task is said (#5803), the words go into the task once, and the line above the field says what
/// went wrong.
void main() {
  late AppNotifier app;
  late ValueNotifier<String> language;
  late FakeVoiceRecorder recorder;
  late FakeTranscriber batch;
  late FakeVoiceStreamBackend backend;
  late VoiceInputController voice;

  final fieldMic = find.byType(TtyFieldMic);

  setUp(() {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => _Conn(),
    );
    const ready = Machine(
      machineId: 'ready',
      authMode: MachineAuthMode.remote,
      name: 'Studio',
    );
    app.machines = [ready];
    app.machineStates['ready'] = MachineState(ready)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded;
    language = ValueNotifier('vi');
    recorder = FakeVoiceRecorder();
    batch = FakeTranscriber();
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
        home: NewAgentPage(notifier: app, machineId: 'ready', voice: voice),
      ),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(fieldMic);
    await tester.pumpAndSettle();
  }

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();
    }
  }

  String task(WidgetTester tester) =>
      tester.widget<TextField>(find.byType(TextField)).controller!.text;

  testWidgets('talk into the task: no words while it is said, then in the '
      'field once', (tester) async {
    await open(tester);
    final before = task(tester);
    await tester.tap(fieldMic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);

    recorder.speak(400);
    backend.socket
      ..partial('Thêm chế độ tối', isFinal: true, end: 0.4)
      ..partial('cho trang');
    await tester.pump();
    expect(find.textContaining('Thêm'), findsNothing);
    expect(find.text('listening…'), findsNothing);
    expect(task(tester), before);

    await tester.tap(fieldMic);
    await tester.pump();
    backend.socket.done('Thêm chế độ tối cho trang cài đặt');
    await settle(tester);

    expect(
      task(tester),
      [before, 'Thêm chế độ tối cho trang cài đặt'].join(' ').trim(),
    );
    expect(batch.calls, isEmpty);
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('a take whose words could not be had: its line above the '
      'field, the task untouched', (tester) async {
    await open(tester);
    final before = task(tester);
    await tester.tap(fieldMic);
    await tester.pump();
    recorder.speak(600);
    backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
    batch.fails = true;
    await tester.tap(fieldMic);
    await settle(tester);

    final line = find.text("couldn't transcribe · tap the mic");
    expect(line, findsOneWidget);
    expect(
      tester.getRect(line).bottom,
      lessThanOrEqualTo(tester.getRect(find.byType(TextField)).top),
    );
    expect(task(tester), before);
    voice.clear();
    await tester.pump();
    expect(line, findsNothing);
  });
}
