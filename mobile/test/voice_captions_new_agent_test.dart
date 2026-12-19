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

/// The new-agent page's field mic streams as the terminal's does (#5723): the words show in the
/// card above the field while the task is said, the line under the card says what goes wrong, and
/// the words go into the task once.
void main() {
  testWidgets('talk into the task: the words above the field, then in it', (
    tester,
  ) async {
    final app = AppNotifier(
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
    final language = ValueNotifier('vi');
    final recorder = FakeVoiceRecorder();
    final batch = FakeTranscriber();
    final backend = FakeVoiceStreamBackend();
    final voice = VoiceInputController(
      transcriber: batch.call,
      recorder: recorder,
      language: language,
      stream: backend.dial,
    );
    addTearDown(() {
      voice.dispose();
      language.dispose();
      app.dispose();
    });
    await tester.binding.setSurfaceSize(const Size(375, 667));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: NewAgentPage(notifier: app, machineId: 'ready', voice: voice),
      ),
    );
    await tester.pumpAndSettle();

    final fieldMic = find.byType(TtyFieldMic);
    await tester.ensureVisible(fieldMic);
    await tester.pumpAndSettle();
    await tester.tap(fieldMic);
    await tester.pump();
    expect(find.text('listening…'), findsOneWidget);

    recorder.speak(400);
    backend.socket.partial('Thêm chế độ tối', isFinal: true, end: 0.4);
    backend.socket.partial('cho trang');
    await tester.pump();
    final card = find.byKey(const ValueKey('voice-captions'));
    expect(card, findsOneWidget);
    expect(find.text('Thêm chế độ tối cho trang'), findsOneWidget);
    // Above the field and its mic.
    expect(
      tester.getRect(card).bottom,
      lessThanOrEqualTo(tester.getRect(find.byType(TextField)).top),
    );

    // The socket goes: said at once, under the card.
    backend.socket.drop();
    await tester.pump();
    expect(find.text('live words paused · still recording'), findsOneWidget);

    recorder.speak(600);
    batch.replies.add('cho trang cài đặt');
    await tester.tap(fieldMic);
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();
    }

    final field = tester.widget<TextField>(find.byType(TextField));
    expect(field.controller!.text, 'Thêm chế độ tối cho trang cài đặt');
    expect(batch.calls, hasLength(1));
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('live words that never start: said at once under the card', (
    tester,
  ) async {
    final app = AppNotifier(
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
    final language = ValueNotifier('vi');
    final backend = FakeVoiceStreamBackend()..tokenFails = true;
    final voice = VoiceInputController(
      transcriber: FakeTranscriber().call,
      recorder: FakeVoiceRecorder(),
      language: language,
      stream: backend.dial,
    );
    addTearDown(() {
      voice.dispose();
      language.dispose();
      app.dispose();
    });
    await tester.binding.setSurfaceSize(const Size(375, 667));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: NewAgentPage(notifier: app, machineId: 'ready', voice: voice),
      ),
    );
    await tester.pumpAndSettle();
    final fieldMic = find.byType(TtyFieldMic);
    await tester.ensureVisible(fieldMic);
    await tester.pumpAndSettle();
    await tester.tap(fieldMic);
    await tester.pump();
    await tester.pump();
    expect(find.text('live words paused · still recording'), findsOneWidget);
    voice.clear();
    await tester.pump();
  });
}
