import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/phone_shell.dart';

import 'devices_fixture.dart';

/// A device band at the top takes the status bar's inset, so the pages under it do not take it again.
void main() {
  late DevicesApp app;
  final at = DateTime(2026, 9, 30, 8).millisecondsSinceEpoch;

  setUp(() => app = DevicesApp());
  tearDown(() => app.dispose());

  Future<void> pumpPadded(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(padding: const EdgeInsets.only(top: 50)),
          child: child!,
        ),
        home: PhoneShell(notifier: app),
      ),
    );
    await tester.pump();
  }

  double pageTopInset(WidgetTester tester) =>
      MediaQuery.paddingOf(tester.element(find.byType(AgentHome))).top;

  testWidgets('a band takes it, so the pages under it do not take it again', (
    tester,
  ) async {
    app.newDevices.add(member(pubOf(3), label: 'iPad', addedAt: at));
    await pumpPadded(tester);
    expect(pageTopInset(tester), 0);
  });

  testWidgets(
    'with no band the pages keep it, and it comes back when the last band goes',
    (tester) async {
      await pumpPadded(tester);
      expect(pageTopInset(tester), 50);

      app
        ..newDevices.add(member(pubOf(3), label: 'iPad', addedAt: at))
        ..poke();
      await tester.pump();
      expect(pageTopInset(tester), 0);

      app
        ..newDevices.clear()
        ..poke();
      await tester.pump();
      expect(pageTopInset(tester), 50);
    },
  );
}
