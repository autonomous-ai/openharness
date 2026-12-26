import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/phone_sheet.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

/// A sheet open while what its rows come from changes (#6277): no row comes, goes or moves under a finger.
void main() {
  late ValueNotifier<PhoneSheetRows?> now;
  late List<String> done;
  PhoneSheetAction row(
    String label, {
    String? does,
    Object? id,
    String? value,
    bool enabled = true,
  }) => PhoneSheetAction(
    id: id,
    icon: LucideIcons.wifi300,
    label: label,
    value: value,
    enabled: enabled,
    onTap: () => done.add(does ?? label),
  );
  PhoneSheetRows rows(
    List<PhoneSheetAction> actions, [
    List<PhoneSheetAction> last = const [],
  ]) => (actions: actions, sections: [PhoneSheetSection(actions: last)]);

  Future<void> open(
    WidgetTester tester,
    PhoneSheetRows first, {
    double scale = 1,
  }) async {
    now = ValueNotifier(first);
    done = [];
    addTearDown(now.dispose);
    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showPhoneSheet(
                context,
                title: 'Harness-BD19',
                rebuildOn: now,
                rows: () => now.value,
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  testWidgets('a row that comes later waits for the next opening', (
    tester,
  ) async {
    await open(tester, rows([row('Rename…')], [row('Remove…')]));
    final at = tester.getRect(find.text('Remove…'));

    now.value = rows(
      [row('GitHub'), row('Rename…'), row('SSH')],
      [row('Sign out…'), row('Remove…')],
    );
    await tester.pumpAndSettle();
    expect(find.text('GitHub'), findsNothing);
    expect(find.text('Sign out…'), findsNothing);
    expect(tester.getRect(find.text('Remove…')), at);
    await tester.tapAt(at.center);
    await tester.pumpAndSettle();
    expect(done, ['Remove…']);

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('GitHub'), findsOneWidget);
  });

  testWidgets('a value fills in, and a tap does what the row does by then', (
    tester,
  ) async {
    await open(
      tester,
      rows([row('Account', does: 'early'), row('Restart')]),
      scale: 3.2,
    );
    final at = tester.getRect(find.text('Restart'));
    now.value = rows([
      row(
        'Account',
        does: 'late',
        value: 'The research team’s shared account · 37% used',
      ),
      row('Restart', value: 'restarting…', enabled: false),
    ]);
    await tester.pumpAndSettle();
    expect(find.textContaining('37% used'), findsOneWidget);
    expect(tester.getRect(find.text('Restart')).top, at.top);
    // Dimmed by now: the sheet stays.
    await tester.tapAt(at.centerLeft + const Offset(4, 0));
    await tester.pumpAndSettle();
    expect(done, isEmpty);
    await tester.tap(find.text('Account'));
    await tester.pumpAndSettle();
    expect(done, ['late']);
  });

  testWidgets('a row whose action is gone stays, and says so', (tester) async {
    await open(tester, rows([row('Unlock…'), row('Rename…')]));
    final at = tester.getRect(find.text('Rename…'));
    now.value = rows([row('Rename…')]);
    await tester.pumpAndSettle();
    expect(tester.getRect(find.text('Rename…')), at);
    await tester.tap(find.text('Unlock…'));
    await tester.pumpAndSettle();
    expect(done, isEmpty);
    expect(find.text("Unlock isn't available now."), findsOneWidget);
  });

  testWidgets('nothing it is of is left: every row says so', (tester) async {
    await open(tester, rows([row('Rename…')]));
    now.value = null;
    await tester.pumpAndSettle();
    await tester.tap(find.text('Rename…'));
    await tester.pumpAndSettle();
    expect(done, isEmpty);
    expect(find.text("Rename isn't available now."), findsOneWidget);
  });

  testWidgets(
    'the page that opened it is gone: the sheet still closes, and says so',
    (tester) async {
      now = ValueNotifier(rows([row('Settings')]));
      done = [];
      addTearDown(now.dispose);
      await tester.pumpWidget(
        const MaterialApp(home: Scaffold(body: Text('home'))),
      );
      final navigator = tester.state<NavigatorState>(find.byType(Navigator));
      late BuildContext opener;
      final page = MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          body: Builder(
            builder: (context) {
              opener = context;
              return const SizedBox();
            },
          ),
        ),
      );
      navigator.push(page);
      await tester.pumpAndSettle();
      showPhoneSheet(
        opener,
        title: 'zoo',
        rebuildOn: now,
        // As a page's rows do.
        rows: () => Theme.of(opener).useMaterial3 ? now.value : null,
      );
      await tester.pumpAndSettle();
      navigator.removeRoute(page);
      await tester.pumpAndSettle();
      now.value = rows([row('Settings', value: 'new')]);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('Settings'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Settings'), findsNothing);
      expect(find.text("Settings isn't available now."), findsOneWidget);
      expect(done, isEmpty);
    },
  );

  testWidgets('two rows of one name are told apart', (tester) async {
    await open(
      tester,
      rows([row('Work', id: 'a', does: 'a'), row('Work', id: 'b', does: 'b')]),
    );
    now.value = rows([row('Work', id: 'b', does: 'b')]);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Work').last);
    await tester.pumpAndSettle();
    expect(done, ['b']);
  });
}
