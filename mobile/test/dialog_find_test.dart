import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/pending_question.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'support/cli_dialog_lines.dart';

/// An agent on an engine's own dialog (a sign-in, a folder's trust) is listed in Find under
/// `needs you` by the line its daemon sent, as a question is by its words (#5694). The dialog has
/// no words of its own on the phone: the line is all a person reads before opening it.
void main() {
  final names = {'a': 'alpha', 'b': 'bravo', 'c': 'charlie', 'd': 'delta'};
  final lines = cliDialogLines();

  /// `m`'s agents under their names, so each title is one row.
  void name(AppNotifier app) {
    app.stateOf('m')!.agents = [
      for (final id in pagerAgentIds)
        Agent(
          id: id,
          name: names[id]!,
          engine: 'claude',
          project: const AgentProject(name: 'work', cwd: '/work'),
          terminalAvailable: true,
        ),
    ];
  }

  /// The dialog frame's payload, as the daemon sends it; [line] left out as a daemon before #5694.
  Map<String, dynamic> dialogPayload(String kind, {String? line}) => {
    'requestId': 'd_$kind',
    'questions': <Object>[],
    'dialog': kind,
    'line': ?line,
    'notification': {'id': 'd_$kind', 'kind': 'needsYou'},
  };

  /// Whether [id]'s row in Find says [words] anywhere in it.
  bool says(String id, String words) => find
      .descendant(
        of: find.ancestor(
          of: find
              .descendant(
                of: find.byType(TerminalSearchOverlay),
                matching: find.text(names[id]!, findRichText: true),
              )
              .first,
          matching: find.byType(FindRow),
        ),
        matching: find.textContaining(words, findRichText: true),
      )
      .evaluate()
      .isNotEmpty;

  group('Find', () {
    /// `b` on [kind]'s dialog, and Find mounted alone over `d`, with no tab picked.
    Future<AppNotifier> blocked(
      WidgetTester tester,
      String kind, {
      String? line,
    }) async {
      final app = await deskApp(PagerConn(), opensTerminals: false);
      addTearDown(app.dispose);
      name(app);
      app.stateOf('m')!.blockedAgents['b'] = PendingQuestion.fromPayload(
        machineId: 'm',
        agentId: 'b',
        payload: dialogPayload(kind, line: line),
        now: DateTime.now(),
      )!;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalSearchOverlay(
              notifier: app,
              animation: const AlwaysStoppedAnimation(1),
              onClose: () {},
              showing: (machineId: 'm', agentId: 'd'),
            ),
          ),
        ),
      );
      await tester.pump();
      return app;
    }

    /// Takes Find down and runs its clocks out, so no timer outlives the test.
    Future<void> unmount(WidgetTester tester) async {
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    }

    test('the CLI table is read', () => expect(lines, hasLength(23)));

    for (final MapEntry(key: kind, value: line) in lines.entries) {
      testWidgets('Find lists a $kind dialog under needs you, by its line', (
        tester,
      ) async {
        await blocked(tester, kind, line: line);

        expect(find.widgetWithText(FindHeader, 'needs you'), findsOneWidget);
        expect(says('b', 'needs you'), isFalse);
        expect(says('b', '"$line"'), isTrue);
        await unmount(tester);
      });
    }

    testWidgets('a dialog with no line reads "Needs you" in Find', (
      tester,
    ) async {
      await blocked(tester, 'trust');

      expect(find.widgetWithText(FindHeader, 'needs you'), findsOneWidget);
      expect(says('b', 'needs you'), isFalse);
      expect(says('b', '"Needs you"'), isTrue);
      await unmount(tester);
    });
  });

  group('through the phone', () {
    String onScreen(WidgetTester tester) =>
        tester.widget<TerminalPage>(find.byType(TerminalPage).first).agentId;

    testWidgets(
      'a dialog shows in the title and in Find by its line, and its row opens the agent',
      (tester) async {
        final app = await deskApp(PagerConn(), opensTerminals: false);
        name(app);
        await tester.pumpWidget(MaterialApp(home: PhoneShell(notifier: app)));
        await tester.pump();

        // `a` opened, as a notification or Computers opens one.
        tester
            .widget<PhoneShellScope>(find.byType(PhoneShellScope))
            .onOpenAgent('m', 'a');
        await tester.pump();
        await tester.pump();
        expect(onScreen(tester), 'a');

        // `b`'s engine asks to verify the person, on its own screen.
        final line = lines['verify']!;
        expect(line, "Verify it's you?");
        await app.handleEventForTest('m', {
          'type': 'commander_question',
          'agentId': 'b',
          'payload': dialogPayload('verify', line: line),
        });
        await tester.pump();
        await tester.pump();
        expect(find.text('bravo needs you'), findsOneWidget);

        // Find swiped in from the terminal, as a person pulls it.
        await tester.dragFrom(
          tester.getCenter(find.byType(TerminalPage).first) -
              const Offset(120, 0),
          const Offset(300, 0),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(find.byType(TerminalSearchOverlay), findsOneWidget);
        expect(find.widgetWithText(FindHeader, 'needs you'), findsOneWidget);
        expect(says('b', 'needs you'), isFalse);
        expect(says('b', '"Verify it\'s you?"'), isTrue);

        // bravo's row tapped: Find closes and bravo's page opens.
        await tester.tap(
          find
              .descendant(
                of: find.byType(TerminalSearchOverlay),
                matching: find.text('bravo', findRichText: true),
              )
              .first,
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump();
        expect(find.byType(TerminalSearchOverlay), findsNothing);
        expect(onScreen(tester), 'b');

        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 30));
        app.dispose();
      },
    );
  });
}
