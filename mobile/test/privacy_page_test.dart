import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/privacy_page.dart';

const _switchLine =
    'Help improve Harness by sharing usage counts, kept with your account. '
    'A few people at Autonomous can read them. '
    'Your prompts, code, files and conversations are never included.';

const _dailyCounts =
    'Daily counts, by account\n'
    'For each computer that has had a dial: its system and Harness version; '
    'how many of each agent ran in each app, such as Claude Code in Terminal, '
    'or how it was started, such as over SSH; '
    'and how many turns your agents took, as a range. '
    'For each dial, under an ID made up for your account: its model and firmware; '
    'whether it was connected and used, and how often it disconnected and why, '
    'such as lost power, a crash or the computer sleeping; '
    'how many messages you spoke to it, how many arrived or why they didn’t, '
    'how many were short, middle or long, and the language set on the dial; '
    'how often it rang, whether you answered on it or elsewhere, and how soon; '
    'how often you pressed Reply, Clarify, Dismiss, allow or deny; '
    'and how often a tap opened an agent or failed to. Kept 10 weeks. '
    'For 13 months after a dial’s last day: its ID and model, its first and last day, '
    'and whether you had it before these counts began. '
    'A few people at Autonomous can read them. '
    'Deleted within a day after you turn sharing off.';

void main() {
  testWidgets('the phone can turn off sharing for the whole account', (
    tester,
  ) async {
    final changes = <bool>[];
    await tester.pumpWidget(
      MaterialApp(
        home: PrivacyPage(
          feedback: (_, _) async {},
          request: ({bool? enabled}) async {
            if (enabled != null) changes.add(enabled);
            return {'enabled': enabled ?? true};
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(_switchLine), findsOneWidget);
    expect(find.text('How did your latest task go?'), findsOneWidget);
    await tester.tap(find.text('Useful'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    // Opening the shared fields above the feedback keeps the answer already sent.
    expect(find.text('Feedback sent. Thank you.'), findsOneWidget);
    await tester.tap(find.text('Hide shared fields'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(changes, [false]);
    expect(find.text('How did your latest task go?'), findsNothing);
    expect(find.textContaining('every computer and app'), findsOneWidget);
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    expect(find.textContaining('random retry receipt'), findsOneWidget);
    expect(find.textContaining('kept 10 days'), findsOneWidget);
    // A keyed code can be recomputed from the account id (that is how opt-out deletes it): pseudonymous, not anonymous.
    expect(find.textContaining('anonymous code'), findsNothing);
    expect(
      find.textContaining('coded ID instead of your account'),
      findsWidgets,
    );
    expect(find.textContaining('sign-up day'), findsOneWidget);
    expect(find.text(_dailyCounts), findsOneWidget);
    // The record under a coded ID goes on beside the daily counts, told apart by its own label.
    expect(
      find.text(
        '10-day records\nUse a coded ID instead of your account and are deleted when you turn sharing off.',
      ),
      findsOneWidget,
    );
    expect(find.textContaining('no per-person history'), findsNothing);
    expect(
      find.textContaining('expire 4 to 5 days after the report day'),
      findsOneWidget,
    );
    expect(find.textContaining('36 days'), findsNothing);
    // A deletion at Autonomous does not reach Harness today, so nothing here may promise it.
    expect(find.textContaining('account is deleted'), findsNothing);
    expect(
      find.textContaining('are not stored with the combined totals'),
      findsOneWidget,
    );
  });
  testWidgets(
    'a failed write leaves an unavailable switch and a reload action',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: PrivacyPage(
            request: ({bool? enabled}) async {
              if (enabled != null) throw StateError('PRIVATE_CANARY');
              return {'enabled': true};
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byType(Switch));
      await tester.pumpAndSettle();
      expect(find.byType(Switch), findsNothing);
      expect(find.text('Setting unavailable'), findsOneWidget);
      expect(find.text('Reload'), findsOneWidget);
      expect(find.textContaining('PRIVATE_CANARY'), findsNothing);
    },
  );

  testWidgets('See what’s shared names the dial and voice', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: PrivacyPage(
          feedback: (_, _) async {},
          request: ({bool? enabled}) async => {'enabled': true},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('See what’s shared'));
    await tester.pumpAndSettle();
    // The label and its line are one Text.rich, so the label is matched as the line's start.
    expect(
      find.textContaining(
        'Dial and voice\nDays connected, used and returned to; '
        'time to first agent; agents shown by engine, host and app',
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

  testWidgets(
    'the switch’s line and the shared fields fit a small phone at large text',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.pumpWidget(
        MaterialApp(
          home: PrivacyPage(
            request: ({bool? enabled}) async => {'enabled': true},
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('See what’s shared'));
      await tester.tap(find.text('See what’s shared'));
      await tester.pumpAndSettle();
      expect(find.text(_dailyCounts), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
