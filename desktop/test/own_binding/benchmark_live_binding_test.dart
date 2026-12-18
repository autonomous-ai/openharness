// The wide tab and List benchmarks on a live binding (#5612), the kind their
// native fixtures run: integration_test/wide_tab_native_test.dart and
// list_layout_native_test.dart drive these benches in the app's window, where
// frames come from the engine, not from inside the test's pump. A bench that
// only finishes on the headless binding hangs there until its timeout.
import 'package:flutter_test/flutter_test.dart';

import '../benchmarks/list_layout_benchmark.dart' as list;
import '../benchmarks/wide_tab_benchmark.dart' as wide;

void main() {
  LiveTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the wide tab bench draws, counts and times its frames', (
    tester,
  ) async {
    final bench = wide.WideTabBench(count: 4, layout: 'mainAndGrid');
    await bench.prepare();
    await bench.mount(tester);
    expect(bench.firstDrawWork?.mounted, 4);
    await bench.measureOutput(tester, samples: 3);
    await bench.countOutput(tester, frames: 2);
    expect(bench.output, hasLength(3));
    expect(bench.outputWork, hasLength(2));
    expect(tester.takeException(), isNull);
    await bench.dispose(tester);
  }, timeout: const Timeout(Duration(minutes: 1)));

  testWidgets('the List bench draws, counts, times its frames and switches', (
    tester,
  ) async {
    final bench = list.ListLayoutBench('list');
    await bench.prepare();
    await bench.mount(tester);
    expect(bench.firstDrawWork?.mounted, isPositive);
    await bench.measureOutput(tester, samples: 3);
    await bench.countOutput(tester, frames: 2);
    await bench.measureSwitches(tester, steps: 2);
    expect(bench.output, hasLength(3));
    expect(bench.switches, hasLength(2));
    expect(tester.takeException(), isNull);
    await bench.dispose(tester);
  }, timeout: const Timeout(Duration(minutes: 1)));
}
