/// The clock that the List's and the accounts' ages move by (#5661): one more that listens to it disturbs no build.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/widgets/pane_list.dart';

void main() {
  testWidgets(
    'one built after the minute has turned moves no other until the tick',
    (tester) async {
      var now = DateTime(2026, 12, 19, 12, 0, 30);
      final clock = MinuteClock(now: () => now);
      addTearDown(clock.dispose);
      Widget age(String name) => ListenableBuilder(
        listenable: clock,
        builder: (context, _) => Text('$name ${clock.now().minute}'),
      );
      final second = ValueNotifier(false);
      addTearDown(second.dispose);
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: Column(
            children: [
              age('first'),
              ValueListenableBuilder(
                valueListenable: second,
                builder: (context, shown, _) =>
                    shown ? age('second') : const SizedBox(),
              ),
            ],
          ),
        ),
      );
      expect(find.text('first 0'), findsOneWidget);

      // The minute turns, and before the clock has ticked another starts to listen, in its build.
      now = now.add(const Duration(seconds: 31));
      second.value = true;
      await tester.pump();
      expect(tester.takeException(), isNull);
      expect(find.text('second 1'), findsOneWidget);

      // The first moves at the tick, which its coming has not put off.
      await tester.pump(const Duration(seconds: 30));
      expect(find.text('first 1'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      expect(clock.running, isFalse);
    },
  );
}
