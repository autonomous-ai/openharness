// A command-line measure: printing is its interface.
// ignore_for_file: avoid_print

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_recorder.dart';
import 'package:harness_mobile/phone/voice_stream.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

/// Frame times while words arrive on a long take (#5723): the agent's page, its captions card
/// filling for [_take] with words paced as a live stream paces them — an interim result about
/// every 0.7 s, settled every 4 s — until it holds over a thousand. Every frame is timed by the
/// engine ([ui.FrameTiming]); one line reports the last minute and the whole take.
///
///     flutter drive -d "iPhone 17e" --driver=test_driver/journey_driver.dart \
///       --target=integration_test/voice_captions_frames_test.dart
///
/// A simulator runs a debug build: its numbers say where the time goes, not what a phone does.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized().framePolicy =
      LiveTestWidgetsFlutterBindingFramePolicy.benchmarkLive;

  testWidgets('frames while a 5-minute take fills the card', (tester) async {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    final session =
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
    final language = ValueNotifier('vi');
    final voice = VoiceInputController(
      transcriber: (_, _, {required fallback, required cancel}) async =>
          (transcript: '', fallback: false),
      recorder: _SpeakingRecorder(),
      language: language,
      stream: (
        url: (lang) => Uri.parse('wss://measure.invalid/?lang=$lang'),
        token: (_, _) async => '',
        connect: (_, _) => _PacedSocket(),
      ),
    );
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
    await Future<void>.delayed(const Duration(seconds: 2));

    final frames = <({Duration at, double build, double raster})>[];
    final clock = Stopwatch()..start();
    void timed(List<ui.FrameTiming> timings) {
      for (final timing in timings) {
        frames.add((
          at: clock.elapsed,
          build: timing.buildDuration.inMicroseconds / 1000,
          raster: timing.rasterDuration.inMicroseconds / 1000,
        ));
      }
    }

    SchedulerBinding.instance.addTimingsCallback(timed);
    unawaited(voice.startListening());
    while (clock.elapsed < _take) {
      await Future<void>.delayed(const Duration(seconds: 1));
    }
    final words = '${voice.words.settled} ${voice.words.unsettled}'
        .trim()
        .split(' ')
        .length;
    // The last timings arrive in the engine's next batch.
    await Future<void>.delayed(const Duration(seconds: 2));
    SchedulerBinding.instance.removeTimingsCallback(timed);
    voice.clear();
    await tester.pumpWidget(const SizedBox.shrink());
    voice.dispose();
    language.dispose();
    app.dispose();

    final lastMinute = [
      for (final frame in frames)
        if (frame.at >= _take - const Duration(minutes: 1) && frame.at <= _take)
          frame,
    ];
    print(
      'CAPTIONS_FRAMES words=$words '
      'last-minute ${_summary(lastMinute)} | whole ${_summary(frames)}',
    );
    expect(frames, isNotEmpty);
  }, timeout: const Timeout(Duration(minutes: 8)));
}

/// Just under the longest take, which ends itself at five minutes.
const _take = Duration(minutes: 4, seconds: 55);

String _summary(List<({Duration at, double build, double raster})> frames) {
  String phase(List<double> values) {
    final sorted = [...values]..sort();
    // Nearest rank, as the phone benchmark reads its percentiles.
    double at(double p) =>
        sorted[((p * sorted.length).ceil() - 1).clamp(0, sorted.length - 1)];
    return '${at(.5).toStringAsFixed(1)}/${at(.9).toStringAsFixed(1)}/'
        '${sorted.last.toStringAsFixed(1)}';
  }

  if (frames.isEmpty) return 'no frames';
  final over = frames
      .where((frame) => frame.build > 16.7 || frame.raster > 16.7)
      .length;
  return 'frames=${frames.length} '
      'build p50/p90/max=${phase([for (final f in frames) f.build])} '
      'raster p50/p90/max=${phase([for (final f in frames) f.raster])} '
      'over16.7=$over';
}

/// A microphone with a voice in it: a tenth of a second of speech-loud audio at a time, as long as
/// the take runs, so nothing reads as silence or as a mic gone quiet.
class _SpeakingRecorder implements VoiceRecorder {
  Timer? _beat;

  @override
  Future<bool> allowed() async => true;

  @override
  ({int rate, int channels}) get format => (rate: 16000, channels: 1);

  @override
  Future<void> start(
    void Function(Uint8List pcm) onPcm, {
    VoidCallback? onInterrupted,
  }) async {
    final pcm = ByteData(3200);
    for (var at = 0; at < pcm.lengthInBytes; at += 2) {
      pcm.setInt16(at, at % 4 == 0 ? 3000 : -3000, Endian.little);
    }
    final buffer = pcm.buffer.asUint8List();
    _beat = Timer.periodic(
      const Duration(milliseconds: 100),
      (_) => onPcm(buffer),
    );
  }

  @override
  Future<VoiceTake?> stop() async {
    _beat?.cancel();
    return null;
  }

  @override
  Future<void> cancel() async => _beat?.cancel();

  @override
  Future<void> dispose() async => _beat?.cancel();
}

/// The backend's stream, paced as a live one: an interim result every 0.7 s, its segment growing
/// by three words, and settled every 4 s.
class _PacedSocket implements VoiceSocket {
  _PacedSocket() {
    Timer.run(() => _say({'type': 'ready', 'model': 'measure'}));
    _interim = Timer.periodic(const Duration(milliseconds: 700), (_) {
      for (var i = 0; i < 3; i++) {
        _open.add(_sample[_next++ % _sample.length]);
      }
      _partial(isFinal: false);
    });
    _settle = Timer.periodic(const Duration(seconds: 4), (_) {
      if (_open.isEmpty) return;
      _partial(isFinal: true);
      _open.clear();
    });
  }

  static final _sample =
      ('Được rồi, mình muốn đổi cách trang đăng nhập xử lý khi token hết hạn. '
              'Hiện tại người dùng bị đẩy ra ngoài giữa chừng và mất hết những gì họ '
              'đang gõ. Thay vào đó hãy làm mới token ở nền, giữ nguyên trang, và chỉ '
              'hỏi đăng nhập lại khi làm mới thất bại hai lần liên tiếp.')
          .split(' ');

  final StreamController<Object?> _frames = StreamController<Object?>();
  final List<String> _open = [];
  late final Timer _interim;
  late final Timer _settle;
  int _next = 0;
  double _seconds = 0;

  void _say(Map<String, Object?> frame) {
    if (!_frames.isClosed) _frames.add(jsonEncode(frame));
  }

  void _partial({required bool isFinal}) {
    _seconds += 0.7;
    _say({
      'type': 'partial',
      'text': _open.join(' '),
      'final': isFinal,
      'start': 0,
      'end': _seconds,
    });
  }

  @override
  Future<void> get ready async {}

  @override
  Stream<Object?> get frames => _frames.stream;

  @override
  void send(Object frame) {}

  @override
  void close() {
    _interim.cancel();
    _settle.cancel();
    unawaited(_frames.close());
  }
}
