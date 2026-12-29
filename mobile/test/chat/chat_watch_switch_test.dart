import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

/// Claude's page that ends on a code, as the sign-in sheet checks it (`accounts/sign_in_page.dart`).
const _codePage =
    'https://claude.com/cai/oauth/authorize?client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'
    '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=the-state';

/// A chat that only watches the computer's terminal (#6210) gives way to the terminal, and back. Show terminal is a
/// person asking for its keys: it takes the terminal, as arriving on a terminal does. Show chat lets go of it again.
void main() {
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(false);
  });

  ChatPhone phoneOn(
    WidgetTester tester, {
    String screen = 'prompt> ',
    Map<String, dynamic>? Function(String, Map<String, dynamic>)? computer,
  }) => ChatPhone(
    tester,
    line: (answers, respond) => WatchComputer(
      screen: screen,
      answers: answers,
      respond: (type, payload) =>
          computer?.call(type, payload) ?? respond(type, payload),
    ),
  );

  WatchComputer computerOf(ChatPhone phone) => phone.conn as WatchComputer;

  /// The Desktop opens the terminal: the computer closes the stream it last opened as taken.
  Future<void> desktopTakes(ChatPhone phone) async {
    await phone.app.handleMachineEventForTest('m', {
      'type': 'terminal_closed',
      'payload': {
        'streamId': computerOf(phone).streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': {'kind': 'desktop', 'name': 'Studio'},
      },
    });
    await phone.tester.pump();
  }

  Future<void> inMenu(WidgetTester tester, String label) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
    await tester.tap(find.text(label));
    await frames(tester);
  }

  testWidgets('Show terminal takes the terminal; Show chat lets it go', (
    tester,
  ) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);
    expect(computer.opened.single['watch'], isTrue);

    for (var round = 1; round <= 2; round++) {
      await inMenu(tester, 'Show terminal');
      expect(computer.takeovers, hasLength(round), reason: 'Show terminal');
      expect(phone.session.acceptsInput, isTrue);

      await inMenu(tester, 'Show chat');
      expect(computer.opened, hasLength(1 + 2 * round));
      expect(computer.opened.last['watch'], isTrue, reason: 'Show chat');
      expect(phone.session.watching, isTrue);
    }
    await phone.close();
  });

  testWidgets('another agent\'s switch sends nothing, taken or not', (
    tester,
  ) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);
    Future<void> otherSwitches(bool chat) async {
      final before = computer.opened.length;
      await chatViewStore.setShowsChat('m', 'b', chat);
      await frames(tester);
      expect(computer.opened, hasLength(before), reason: 'b to $chat');
    }

    await otherSwitches(false);
    // The Desktop takes it: the chat waits its turn to watch again, and the switch doesn't hurry it.
    await desktopTakes(phone);
    await otherSwitches(true);
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(computer.opened.last['watch'], isTrue);

    await inMenu(tester, 'Show terminal');
    final takes = computer.takeovers.length;
    await otherSwitches(false);
    // Taken from the terminal it shows: Take control takes it back, not a switch elsewhere.
    await desktopTakes(phone);
    await otherSwitches(true);
    expect(computer.takeovers, hasLength(takes));
    await phone.close();
  });

  testWidgets('answer in terminal takes', (tester) async {
    final phone = phoneOn(
      tester,
      screen:
          '\x1b[H\x1b[2J${'─' * 40}\r\n Bash command\r\n\r\n   make deploy\r\n\r\n'
          ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n'
          ' Esc to cancel · Tab to amend',
    );
    await phone.openWatched();
    final computer = computerOf(phone);
    await phone.hear('commander_question', {
      'requestId': 'q1',
      'questions': [
        {
          'q': 'Do you want to proceed?',
          'options': ['Yes', 'No'],
        },
      ],
    });
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    computer.expectLeftAlone();

    await tester.tap(find.text('Answer in terminal'));
    await frames(tester);
    expect(computer.takeovers, hasLength(1));
    expect(phone.session.acceptsInput, isTrue);
    await phone.close();
  });

  testWidgets('the chat setting read after the first open lets go', (
    tester,
  ) async {
    final saved = MemoryKeyValueStore()..values['chat_ui_default'] = 'chat';
    chatViewStore.storageForTest = saved;
    final phone = phoneOn(tester);
    final computer = computerOf(phone)..app = phone.app;
    unawaited(phone.app.reloadMachineData('m'));
    await frames(tester);
    await phone.show();
    unawaited(phone.app.selectAgent('m', 'a'));
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(computer.takeovers, hasLength(1), reason: 'the terminal, as read');

    await chatViewStore.load();
    await frames(tester);
    expect(computer.opened, hasLength(2));
    expect(computer.opened.last['watch'], isTrue);
    expect(phone.app.paneOfAgent('m', 'a')!.session!.watching, isTrue);
    await phone.close();
  });

  testWidgets('Sign in takes no terminal', (tester) async {
    var signedIn = false;
    late final ChatPhone phone;
    phone = phoneOn(
      tester,
      computer: (type, payload) => switch (type) {
        'engines_probe' => {
          'engines': [
            {'engine': 'claude', 'installed': true, 'signedIn': signedIn},
          ],
        },
        'engine_sign_in' when payload['code'] == 'made-up-code' => () {
          signedIn = true;
          return {'ok': true, 'state': 'done'};
        }(),
        'engine_sign_in' => {
          'ok': true,
          'state': 'page',
          'url': _codePage,
          'codeUrl': _codePage,
        },
        _ => null,
      },
    );
    await phone.openWatched();
    final computer = computerOf(phone);
    expect(find.text("Claude Code isn't signed in on studio."), findsOneWidget);
    final opens = computer.opened.length;

    await tester.tap(find.text('Sign in'));
    await frames(tester);
    await tester.enterText(
      find.descendant(
        of: find.byType(SignInSheet),
        matching: find.byType(TextField),
      ),
      'made-up-code',
    );
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await frames(tester);
    await frames(tester);

    expect(computer.requests.where((type) => type == 'agent_restart'), [
      'agent_restart',
    ]);
    expect(find.text("Claude Code isn't signed in on studio."), findsNothing);
    // The harness starts again in its own pane (`respawn-pane`, cli/src/core/agents/restart.ts): the stream stays, still
    // watched, and nothing opens it again.
    computer.expectLeftAlone();
    expect(computer.opened, hasLength(opens));
    expect(phone.session.watching, isTrue);
    await phone.close();
  });
}
