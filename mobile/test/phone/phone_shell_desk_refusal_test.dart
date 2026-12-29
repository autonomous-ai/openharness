import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/phone_shell.dart';

import '../agent_pager_fixture.dart';
import '../desk_fixture.dart';

/// A tab change the desk refuses for good: the phone says so in one line, over whichever screen is
/// up, and the tab shows the desk's state again.
void main() {
  testWidgets(
    'a refused tab change shows one line with nothing to click, and the tab keeps the desk\'s name',
    (tester) async {
      final app = await deskApp(
        PagerConn(),
        opensTerminals: false,
        tabs: [
          deskTab('t1', 'Desktop', ['a']),
        ],
      );
      addTearDown(app.dispose);
      deskApiOf(app).refusals.add(400);
      await tester.pumpWidget(MaterialApp(home: PhoneShell(notifier: app)));
      await tester.pump();

      app.renameDeskTab('t1', 'Deep work');
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(find.text('A tab change did not sync.'), findsOneWidget);
      expect(find.byType(SnackBarAction), findsNothing);
      expect(app.deskTabs.single.name, 'Desktop');

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    },
  );
}
