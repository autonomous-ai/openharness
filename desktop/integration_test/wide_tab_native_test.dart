// A tab's numbers at 20 and 128 panes on the real display (#5612): the tab of
// test/benchmarks/wide_tab_benchmark.dart drawn in the macOS app's own window,
// with in-memory state and fake terminal traffic (no daemon, account or
// backend). One process per tab:
//   FLUTTER_TEST=1 WIDE_TAB_REPORT=<file> flutter test -d macos --no-pub integration_test/wide_tab_native_test.dart --dart-define=WIDE_TAB_PANES=128 --dart-define=WIDE_TAB_LAYOUT=mainAndGrid
// Build and raster times are the engine's own FrameTiming for each frame of
// the output and the sweep. Then the app's CPU and memory, read from `ps`
// once a second: 60 s at rest and 60 s under output, the window drawing every
// frame it asks for, as the app does. The JSON is printed and, with
// WIDE_TAB_REPORT, written to that file.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' show FrameTiming;

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/test_run.dart';

import '../test/benchmarks/wide_tab_benchmark.dart';
import 'flutter_test_config.dart';

const _span = Duration(seconds: 60);

/// One `ps` reading of this process: its CPU % as `ps` reports it (a decaying
/// average), the CPU seconds it has used, and its RSS in KiB.
typedef _Reading = ({double cpuPercent, double cpuSeconds, int rssKb});

Future<_Reading?> _read() async {
  final result = await Process.run('ps', [
    '-o',
    '%cpu=,time=,rss=',
    '-p',
    '$pid',
  ]);
  final fields = (result.stdout as String).trim().split(RegExp(r'\s+'));
  if (result.exitCode != 0 || fields.length != 3) return null;
  // `time` is [[dd-]hh:]mm:ss.ss; days do not occur in a run this long.
  final cpuSeconds = fields[1]
      .split(':')
      .map(double.parse)
      .fold(0.0, (total, part) => total * 60 + part);
  return (
    cpuPercent: double.parse(fields[0]),
    cpuSeconds: cpuSeconds,
    rssKb: int.parse(fields[2]),
  );
}

/// [_span] of readings, one a second, while [work] runs until told to stop.
/// CPU per second is the change in CPU seconds over the wall clock between
/// readings, so it is exact where `ps`'s own percentage lags.
Future<Map<String, Object?>> _sample({
  Future<void> Function(bool Function() stopped)? work,
}) async {
  final readings = <({Duration at, _Reading reading})>[];
  final clock = Stopwatch()..start();
  var stopped = false;
  final working = work?.call(() => stopped);
  while (clock.elapsed < _span) {
    final reading = await _read();
    if (reading != null) readings.add((at: clock.elapsed, reading: reading));
    final next = Duration(seconds: readings.length) - clock.elapsed;
    if (next > Duration.zero) await Future<void>.delayed(next);
  }
  stopped = true;
  await working;
  final perSecond = [
    for (var i = 1; i < readings.length; i++)
      (readings[i].reading.cpuSeconds - readings[i - 1].reading.cpuSeconds) /
          ((readings[i].at - readings[i - 1].at).inMicroseconds / 1e6) *
          100,
  ];
  Map<String, num>? spreadOf(List<num> values) {
    if (values.isEmpty) return null;
    final sorted = [...values]..sort();
    num round(num v) => (v * 10).round() / 10;
    return {
      'samples': sorted.length,
      'p50': round(sorted[sorted.length ~/ 2]),
      'p95': round(sorted[(sorted.length * 0.95).ceil() - 1]),
      'max': round(sorted.last),
    };
  }

  return {
    'seconds': _span.inSeconds,
    'cpuPercentOfOneCore': spreadOf(perSecond),
    'psCpuPercent': spreadOf([for (final r in readings) r.reading.cpuPercent]),
    'rssMb': spreadOf([for (final r in readings) r.reading.rssKb / 1024]),
  };
}

void main() {
  if (!kUnderTest) {
    throw StateError('Native wide tab fixtures require FLUTTER_TEST=1');
  }
  final binding = ensureNativeTestBinding();

  testWidgets(
    '$wideTabLayout: $wideTabPanes panes on the real display, then CPU and memory at rest and under output',
    (tester) async {
      final timings = <int, FrameTiming>{};
      void record(List<FrameTiming> frames) {
        for (final frame in frames) {
          timings[frame.frameNumber] = frame;
        }
      }

      binding.addTimingsCallback(record);
      addTearDown(() => binding.removeTimingsCallback(record));

      final bench = WideTabBench();
      await bench.prepare();
      await bench.mount(tester);
      await bench.measureOutput(tester);
      await bench.countOutput(tester);
      await bench.measureSweep(tester);

      // The engine reports timings in batches: wait, bounded, for every
      // measured frame's.
      final wanted = {
        bench.firstDraw.frameNumber,
        for (final sample in [...bench.output, ...bench.sweep])
          sample.frameNumber,
      };
      for (var wait = 0; !timings.keys.toSet().containsAll(wanted); wait++) {
        if (wait == 50) {
          throw StateError(
            'No FrameTiming for ${wanted.difference(timings.keys.toSet()).length} measured frames',
          );
        }
        await tester.pump(const Duration(milliseconds: 100));
      }

      // The app's own pace from here: every frame it asks for is drawn.
      final policy = binding.framePolicy;
      binding.framePolicy = LiveTestWidgetsFlutterBindingFramePolicy.fullyLive;
      final Map<String, Object?> atRest;
      final Map<String, Object?> underOutput;
      try {
        atRest = await _sample();
        underOutput = await _sample(
          work: (stopped) async {
            while (!stopped()) {
              await bench.burst();
              await Future<void>.delayed(wideTabBurstInterval);
            }
          },
        );
      } finally {
        binding.framePolicy = policy;
      }
      await tester.pump();
      expect(tester.takeException(), isNull);

      int us(Duration duration) => duration.inMicroseconds;
      Map<String, Object?> engine(List<FrameSample> samples) => {
        'build': spread([
          for (final s in samples) us(timings[s.frameNumber]!.buildDuration),
        ]),
        'raster': spread([
          for (final s in samples) us(timings[s.frameNumber]!.rasterDuration),
        ]),
      };
      final first = timings[bench.firstDraw.frameNumber]!;
      final view = tester.view;
      final report = jsonEncode({
        ...bench.summary(
          kDebugMode ? 'native_macos_debug' : 'native_macos_profile',
          view.physicalSize / view.devicePixelRatio,
        ),
        'devicePixelRatio': view.devicePixelRatio,
        'engine': {
          'firstDraw': {
            'buildMs': us(first.buildDuration) / 1000,
            'rasterMs': us(first.rasterDuration) / 1000,
          },
          'output': engine(bench.output),
          'sweep': engine(bench.sweep),
        },
        'process': {'atRest': atRest, 'underOutput': underOutput},
      });
      debugPrint('WIDE_TAB_NATIVE $report');
      final file = Platform.environment['WIDE_TAB_REPORT'];
      if (file != null && file.isNotEmpty) {
        File(file).writeAsStringSync('$report\n');
      }
      await bench.dispose(tester);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    timeout: const Timeout(Duration(minutes: 20)),
  );
}
