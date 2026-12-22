import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/phone_sheet.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';

/// The phone's question before an action, held open while an action it was handed works: the
/// Desktop's account questions (Remove, Sign in again) say there what goes on and what refused.
void main() {
  late ValueNotifier<Object?> answer;

  Future<void> open(
    WidgetTester tester, {
    Future<String?> Function()? run,
    bool danger = true,
  }) async {
    answer = ValueNotifier<Object?>('<closed>');
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () async {
                  answer.value = '<open>';
                  answer.value = await confirmPhoneAction(
                    context,
                    title: 'Remove Work?',
                    message: 'It signs out on this computer.',
                    confirmLabel: 'Remove',
                    detail: 'Studio',
                    run: run,
                    working: 'Removing…',
                    danger: danger,
                  );
                },
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
  }

  Finder action(String label) => find.widgetWithText(FilledButton, label);

  testWidgets('with run, it stays open while it works and says so', (
    tester,
  ) async {
    final work = Completer<String?>();
    var runs = 0;
    await open(
      tester,
      run: () {
        runs++;
        return work.future;
      },
    );

    await tester.tap(action('Remove'));
    await tester.pump();
    expect(runs, 1);
    expect(find.text('Remove Work?'), findsOneWidget);
    expect(find.text('Removing…'), findsOneWidget);
    expect(action('Remove'), findsNothing);
    expect(action('Close'), findsOneWidget);
    expect(action('Cancel'), findsNothing);
    expect(answer.value, '<open>');

    work.complete(null);
    await tester.pumpAndSettle();
    expect(find.text('Remove Work?'), findsNothing);
    expect(answer.value, isTrue);
  });

  testWidgets(
    'a refusal stays in the question, and the action can be pressed again',
    (tester) async {
      final answers = <String?>['Couldn’t remove Work. Try again.', null];
      var runs = 0;
      await open(tester, run: () async => answers[runs++]);

      await tester.tap(action('Remove'));
      await tester.pumpAndSettle();
      final refusal = find.text('Couldn’t remove Work. Try again.');
      expect(refusal, findsOneWidget);
      final context = tester.element(refusal);
      expect(
        tester.widget<Text>(refusal).style?.color,
        Theme.of(context).colorScheme.error,
      );
      expect(find.text('Removing…'), findsNothing);
      expect(action('Cancel'), findsOneWidget);
      expect(answer.value, '<open>');

      await tester.tap(action('Remove'));
      await tester.pumpAndSettle();
      expect(runs, 2);
      expect(find.text('Remove Work?'), findsNothing);
      expect(answer.value, isTrue);
    },
  );

  testWidgets('Close while it works answers false', (tester) async {
    final work = Completer<String?>();
    await open(tester, run: () => work.future);

    await tester.tap(action('Remove'));
    await tester.pump();
    await tester.tap(action('Close'));
    await tester.pumpAndSettle();
    expect(find.text('Remove Work?'), findsNothing);
    expect(answer.value, isFalse);

    // The work goes on, and its end, after the question has gone, changes nothing.
    work.complete(null);
    await tester.pumpAndSettle();
    expect(answer.value, isFalse);
    expect(tester.takeException(), isNull);
  });

  testWidgets('with danger false nothing is red', (tester) async {
    await open(tester, danger: false);
    final context = tester.element(find.text('Remove Work?'));
    final red = Theme.of(context).colorScheme.error;

    final mark = tester.widget<Icon>(
      find.descendant(of: find.byType(Dialog), matching: find.byType(Icon)),
    );
    expect(mark.color, isNot(red));
    expect(mark.color, AppPalette.accentOnSurface);

    final fill = tester
        .widget<FilledButton>(action('Remove'))
        .style
        ?.backgroundColor
        ?.resolve({});
    expect(fill, isNot(AppPalette.dangerFill));
    expect(fill, AppPalette.accent);
  });
}
