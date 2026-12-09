// The workspace says a tab change did not sync, clicked through as a person
// does (#4966, Task D5): the desk refuses a rename for good, the line shows
// once with nothing to click, the tab takes the desk's name back, and the
// next rename syncs.
import 'package:flutter/gestures.dart' show kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart';

import 'support/desk_api.dart';
import 'swarm_interactions_test.dart' show chord;
import 'swarm_screen_test.dart' show mount;
import 'swarm_state_test.dart' show createApp;

const _line = 'A tab change did not sync.';

void main() {
  testWidgets(
    'a refused rename says so once, the tab takes the desk\'s name back, and the next rename syncs',
    (tester) async {
      // The desk holds `d1`, named `Hardware` by hand, with agent `a0`.
      final api = DeskApi()
        ..doc = const DeskDoc(
          revision: 1,
          tabs: [
            DeskTab(
              id: 'd1',
              name: 'Hardware',
              nameIsCustom: true,
              panes: [DeskPaneRef(machineId: 'm', agentId: 'a0')],
            ),
          ],
        );
      final app = createApp()..api = api;
      await app.deskStartForTest();
      api.refusals.add(400);
      await mount(tester, app);

      String? label() =>
          tester.widget<Text>(find.byKey(const ValueKey('tab-label:d1'))).data;
      Future<void> rename(String name) async {
        await chord(tester, LogicalKeyboardKey.keyR, shift: true);
        await tester.enterText(find.byKey(const Key('tab-rename-input')), name);
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        await tester.pump();
      }

      await tester.tap(find.text('Hardware'));
      // A tab also takes a double click, so one click selects once that wait is over.
      await tester.pump(kDoubleTapTimeout + const Duration(milliseconds: 100));
      expect(app.activeSwarmId, 'd1');
      await rename('Refused');

      expect(find.text(_line), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(SnackBar),
          matching: find.byWidgetPredicate(
            (w) => w is ButtonStyleButton || w is IconButton,
          ),
        ),
        findsNothing,
      );
      expect(label(), 'Hardware');
      expect(find.text('Refused'), findsNothing);
      expect(api.tab('d1')!.name, 'Hardware');

      // The line goes by itself: in, then 4 s on screen, then out.
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 1));
      expect(find.text(_line), findsNothing);

      await rename('Lab');
      expect(label(), 'Lab');
      expect(api.tab('d1')!.name, 'Lab');
      expect(find.text(_line), findsNothing);

      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );
}
