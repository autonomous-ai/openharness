import 'dart:async';
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/settings/sections/privacy_section.dart';

import 'support/usage_words.dart';

void main() {
  Future<void> show(
    WidgetTester tester,
    UsagePreferenceRequest request, {
    bool compact = false,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ProductUsagePreference(
            request: request,
            compact: compact,
            feedback: (_, _) async {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('one-row sharing keeps failed saves honest and can reload', (
    tester,
  ) async {
    await show(tester, ({bool? enabled}) async {
      if (enabled != null) throw StateError('PRIVATE_CANARY');
      return {'enabled': enabled ?? true};
    }, compact: true);
    expect(find.byType(Switch), findsOneWidget);
    expect(find.text('Share product usage data'), findsOneWidget);
    // Everyone who has the switch can read what it shares, in the app as on the web.
    expect(find.text('See what’s shared'), findsOneWidget);
    expect(find.text('How did your latest task go?'), findsNothing);
    expect(find.text('Rate task outcome'), findsNothing);
    // A row like Experimental's others: its one line of what it does, without the page's rating and receipts.
    expect(find.text(usageSwitchLine), findsOneWidget);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(find.byType(Switch), findsNothing);
    expect(find.text('Unavailable'), findsOneWidget);
    expect(find.textContaining('PRIVATE_CANARY'), findsNothing);
    await tester.tap(find.text('Reload'));
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('offers task feedback directly from the privacy controls', (
    tester,
  ) async {
    await show(
      tester,
      ({bool? enabled}) async => {'enabled': true, 'revision': 0},
    );
    await tester.tap(find.text('Rate task outcome'));
    await tester.pumpAndSettle();
    expect(find.text('Did you finish what you wanted?'), findsOneWidget);
    expect(find.text('Partly completed'), findsOneWidget);
    expect(
      find.textContaining('without your task or its contents'),
      findsWidgets,
    );
  });

  testWidgets(
    'shows the saved preference and turns sharing off for the account',
    (tester) async {
      final changes = <bool>[];
      await show(tester, ({bool? enabled}) async {
        if (enabled != null) changes.add(enabled);
        return {'enabled': enabled ?? true, 'revision': 1};
      });
      expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
      expect(find.text('How did your latest task go?'), findsOneWidget);
      await tester.tap(find.byType(Switch));
      await tester.pumpAndSettle();
      expect(changes, [false]);
      expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
      expect(find.text('How did your latest task go?'), findsNothing);
      expect(find.textContaining('every computer and app'), findsOneWidget);
      await tester.tap(find.text('See what’s shared'));
      await tester.pumpAndSettle();
      expect(find.textContaining('random report receipt'), findsOneWidget);
      expect(find.textContaining('kept 10 days'), findsOneWidget);
      // A keyed code can be recomputed from the account id (that is how opt-out deletes it): pseudonymous, not anonymous.
      expect(find.textContaining('anonymous code'), findsNothing);
      expect(
        find.textContaining('coded ID instead of your account'),
        findsWidgets,
      );
      expect(find.textContaining('sign-up day'), findsOneWidget);
      expect(find.text(usageSwitchLine), findsOneWidget);
      expect(find.textContaining(usageDailyCounts), findsOneWidget);
      expect(
        find.textContaining(
          'Reports keep a history for one person only in those 10-day records '
          'and in the daily counts by account.',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('no per-person history'), findsNothing);
      expect(
        find.textContaining('expire 4 to 5 days after the report day'),
        findsOneWidget,
      );
      expect(find.textContaining('36 days'), findsNothing);
      // Only the release and operating-system totals: the daily counts above hold the dial's model.
      expect(
        find.textContaining(
          'These totals carry no error text, stack trace, device specification or browsing address.',
        ),
        findsOneWidget,
      );
      // A deletion at Autonomous does not reach Harness today, so nothing here may promise it.
      expect(find.textContaining('account is deleted'), findsNothing);
      expect(
        find.textContaining('are not stored with the combined totals'),
        findsOneWidget,
      );
      expect(
        find.textContaining('does not tell us whether your task succeeded'),
        findsOneWidget,
      );
    },
  );
  testWidgets(
    'does not pretend an ambiguous save succeeded or retained its old value',
    (tester) async {
      await show(tester, ({bool? enabled}) async {
        if (enabled != null) throw StateError('PRIVATE_CANARY');
        return {'enabled': true};
      });
      await tester.tap(find.byType(Switch));
      await tester.pumpAndSettle();
      expect(find.byType(Switch), findsNothing);
      expect(find.text('Unavailable'), findsOneWidget);
      expect(find.textContaining('Couldn’t confirm'), findsOneWidget);
      expect(find.textContaining('PRIVATE_CANARY'), findsNothing);
    },
  );
  testWidgets('keeps the control unavailable until a real preference arrives', (
    tester,
  ) async {
    final pending = Completer<Map<String, dynamic>>();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ProductUsagePreference(
            request: ({bool? enabled}) => pending.future,
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.byType(Switch), findsNothing);
    pending.complete({'enabled': false});
    await tester.pumpAndSettle();
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
  });

  testWidgets('what’s shared opens while the choice loads and when it cannot', (
    tester,
  ) async {
    final pending = Completer<Map<String, dynamic>>();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: ProductUsagePreference(
              compact: true,
              request: ({bool? enabled}) => pending.future,
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    await tester.tap(find.text('See what’s shared'));
    await tester.pump();
    expect(find.textContaining(usageDailyCounts), findsOneWidget);
    pending.completeError(StateError('PRIVATE_CANARY'));
    await tester.pumpAndSettle();
    expect(find.text('Unavailable'), findsOneWidget);
    // Still open, and it closes and opens again.
    expect(find.textContaining(usageDailyCounts), findsOneWidget);
    await tester.tap(find.text('Hide shared fields'));
    await tester.pumpAndSettle();
    expect(find.textContaining(usageDailyCounts), findsNothing);
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expect(find.textContaining(usageDailyCounts), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('what’s shared stays open when turning sharing off fails', (
    tester,
  ) async {
    await show(tester, ({bool? enabled}) async {
      if (enabled != null) throw StateError('PRIVATE_CANARY');
      return {'enabled': true};
    });
    // The page's feedback, below the text, leaves as the error arrives above it.
    expect(find.text('How did your latest task go?'), findsOneWidget);
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expect(find.textContaining(usageDailyCounts), findsOneWidget);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(find.text('Reload'), findsOneWidget);
    expect(find.text('How did your latest task go?'), findsNothing);
    expect(find.textContaining(usageDailyCounts), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the what’s shared button says if it is open', (tester) async {
    final semantics = tester.ensureSemantics();
    await show(tester, ({bool? enabled}) async => {'enabled': true});
    void expectButton(String label, Tristate expanded) {
      final data = tester
          .getSemantics(find.widgetWithText(TextButton, label))
          .getSemanticsData();
      expect(data.label, label);
      expect(data.flagsCollection.isButton, isTrue);
      expect(data.flagsCollection.isExpanded, expanded);
    }

    expectButton('See what’s shared', Tristate.isFalse);
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expectButton('Hide shared fields', Tristate.isTrue);
    semantics.dispose();
  });

  testWidgets('See what’s shared discloses long stalls', (tester) async {
    await show(
      tester,
      ({bool? enabled}) async => {'enabled': true, 'revision': 0},
    );
    final stalls = find.textContaining(
      'The Mac app also shares counts of long stalls, by a fixed list of places',
    );
    expect(stalls, findsNothing);
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expect(stalls, findsOneWidget);
    await tester.tap(find.text('Hide shared fields'));
    await tester.pumpAndSettle();
    expect(stalls, findsNothing);
  });

  testWidgets('See what’s shared names the dial and voice', (tester) async {
    await show(
      tester,
      ({bool? enabled}) async => {'enabled': true, 'revision': 0},
    );
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining(
        'Dial use: days connected, used and returned to; time to first agent; '
        'agents shown by engine, host and app (from a fixed list)',
      ),
      findsOneWidget,
    );
    expect(
      find.textContaining('seconds of voice turned into text'),
      findsOneWidget,
    );
    expect(
      find.textContaining(
        'how long agents wait for you; agents\' notices to the dial and whether '
        'the dial skill is installed; seconds of voice turned into text',
      ),
      findsOneWidget,
    );
  });

  // Tim's row in its smallest window, and the web's page in a phone-wide browser.
  for (final (size, scale, compact) in [
    (const Size(880, 560), 1.0, true),
    (const Size(320, 640), 2.0, false),
  ]) {
    testWidgets(
      'the switch’s line fits ${size.width.round()} wide at ${scale}x text',
      (tester) async {
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = size;
        addTearDown(tester.view.reset);
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        await show(
          tester,
          ({bool? enabled}) async => {'enabled': true, 'revision': 0},
          compact: compact,
        );
        expect(find.text(usageSwitchLine), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
  }
}
