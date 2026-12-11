// The List layout's numbers on the real display (#5144): the tab of
// test/benchmarks/list_layout_benchmark.dart drawn in the macOS app's own
// window, with in-memory state and fake terminal traffic (no daemon, account
// or backend). One process per layout:
//   FLUTTER_TEST=1 flutter test -d macos --no-pub integration_test/list_layout_native_test.dart --dart-define=LIST_BENCH_MODE=grid
//   FLUTTER_TEST=1 flutter test -d macos --no-pub integration_test/list_layout_native_test.dart --dart-define=LIST_BENCH_MODE=list
// Build and raster times are the engine's own FrameTiming for each measured
// frame; a switch ends when the raster thread finishes the frame that shows
// the selected terminal with its last line.
import 'dart:convert';
import 'dart:ui' show FrameTiming, FramePhase;

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/test_run.dart';

import '../test/benchmarks/list_layout_benchmark.dart';
import '../test/benchmarks/swarm_benchmark.dart' show distribution;
import 'flutter_test_config.dart';

void main() {
  if (!kUnderTest) {
    throw StateError('Native List layout fixtures require FLUTTER_TEST=1');
  }
  final binding = ensureNativeTestBinding();

  testWidgets(
    '$listBenchMode: 20 panes with scrollback under output, and switches, on the real display',
    (tester) async {
      final timings = <int, FrameTiming>{};
      void record(List<FrameTiming> frames) {
        for (final frame in frames) {
          timings[frame.frameNumber] = frame;
        }
      }

      binding.addTimingsCallback(record);
      addTearDown(() => binding.removeTimingsCallback(record));

      final bench = ListLayoutBench(listBenchMode);
      await bench.prepare();
      await bench.mount(tester);
      await binding.watchPerformance(
        () => bench.measureOutput(tester),
        reportKey: 'output',
      );
      await bench.countOutput(tester);
      await bench.measureSwitches(tester);

      // The engine reports timings in batches: wait, bounded, for every
      // measured frame's.
      final wanted = {
        bench.firstDraw.frameNumber,
        for (final sample in bench.output) sample.frameNumber,
        for (final sample in bench.switches) sample.frameNumber,
      };
      for (var wait = 0; !timings.keys.toSet().containsAll(wanted); wait++) {
        if (wait == 50) {
          throw StateError(
            'No FrameTiming for ${wanted.difference(timings.keys.toSet()).length} measured frames',
          );
        }
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(tester.takeException(), isNull);

      int us(Duration duration) => duration.inMicroseconds;
      // From the end of the frame's build on the UI thread to the end of its
      // raster: what the person waits for after the UI thread is done.
      int afterBuild(FrameTiming frame) =>
          frame.timestampInMicroseconds(FramePhase.rasterFinish) -
          frame.timestampInMicroseconds(FramePhase.buildFinish);
      final first = timings[bench.firstDraw.frameNumber]!;
      final output = [
        for (final sample in bench.output) timings[sample.frameNumber]!,
      ];
      final view = tester.view;
      debugPrint(
        'LIST_LAYOUT_NATIVE ${jsonEncode({
          ...bench.summary(kDebugMode ? 'native_macos_debug' : 'native_macos_profile', view.physicalSize / view.devicePixelRatio),
          'devicePixelRatio': view.devicePixelRatio,
          'engine': {
            'firstDraw': {'buildMs': us(first.buildDuration) / 1000, 'rasterMs': us(first.rasterDuration) / 1000},
            'output': {
              'build': distribution([for (final frame in output) us(frame.buildDuration)]),
              'raster': distribution([for (final frame in output) us(frame.rasterDuration)]),
            },
            'switch': {
              for (final MapEntry(key: name, value: samples) in bench.switchGroups.entries) name: {
                  'raster': distribution([for (final sample in samples) us(timings[sample.frameNumber]!.rasterDuration)]),
                  'toRasterFinish': distribution([for (final sample in samples) sample.us + afterBuild(timings[sample.frameNumber]!)]),
                },
            },
          },
          'watchPerformance': binding.reportData?['output'],
        })}',
      );
      await bench.dispose(tester);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );
}
