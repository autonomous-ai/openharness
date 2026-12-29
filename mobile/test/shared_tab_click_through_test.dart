import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/find_models.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/terminal_action_column.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'sharing/fake_shared_dial.dart' as shared;
import 'sharing/shared_tab_fixture.dart';
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// A tab another account shared, on the phone, clicked through as a person does (#5592): the phone
/// shell over the real API client and an in-process backend, the account's own computer `m` played
/// by its socket, and the window to the owner's agent by Task 7's fake dial, the owner's terminal
/// answering behind it.
///
/// Pat signs in on this phone, his own computer `m` running `Notes`. Ann shares her tab "Launch"
/// with him: on her computer `om`, `Plan launch` (Can view) and `Fix login` (Can control), placed on
/// Pat's desk by one of his desktops in her order, `Plan launch` first.
void main() {
  final phone = SharedTabPhone();

  const away = 'Waiting for the owner to reconnect.';
  const ignored = 'Keys are ignored — tap here to take control.';

  TerminalPage onScreen(WidgetTester tester) =>
      tester.widget<TerminalPage>(find.byType(TerminalPage).first);

  String shown(WidgetTester tester) {
    final page = onScreen(tester);
    return '${page.machineId}/${page.agentId}';
  }

  DeskTabFilterChoice choice(WidgetTester tester, String name) => tester
      .widget<DeskTabFilterBar>(find.byType(DeskTabFilterBar))
      .choices
      .singleWhere((choice) => choice.name == name);

  /// The rows Find lists, top to bottom.
  List<String> listed(WidgetTester tester) {
    final names = [
      for (final name in ['Notes', 'Plan launch', 'Fix login'])
        if (row(name).evaluate().isNotEmpty) name,
    ];
    double top(String name) => tester.getTopLeft(row(name).first).dy;
    return names..sort((a, b) => top(a).compareTo(top(b)));
  }

  /// What reached the owner through [conn]: the text of every keystroke and paste sent.
  String sent(shared.ScriptedConn conn) => [
    for (final bytes in conn.bytes)
      if (decodeTerminalLocal(bytes) case final frame?
          when frame.kind == TerminalBinaryKind.input ||
              frame.kind == TerminalBinaryKind.paste)
        utf8.decode(frame.bytes),
  ].join();

  TerminalSession session() => phone.rig.app.paneOfAgent('om', 'x')!.session!;

  /// A tap on the prompt, where a person types: the page anchors the screen's last line, the
  /// cursor's here, at the foot of the phone's screen.
  Future<void> tapTerminal(WidgetTester tester) async {
    final foot = tester.view.physicalSize.height / tester.view.devicePixelRatio;
    final at = Offset(40, foot - 8);
    final terminal = tester.renderObject(find.byType(TerminalView).first);
    expect(
      tester.hitTestOnBinding(at).path.map((entry) => entry.target),
      contains(terminal),
    );
    await tester.tapAt(at);
    await tester.pump(const Duration(milliseconds: 300));
  }

  /// Nothing on screen that acts on the owner's harness: no Stop, no Interrupt, no close.
  void expectNothingStops() {
    for (final words in ['Stop', 'Interrupt', 'Close shared harness']) {
      expect(find.textContaining(words), findsNothing, reason: words);
    }
  }

  /// What the software keyboard holds: the buffer the terminal last handed it ([handed]), and what
  /// was typed into it since.
  Map<String, dynamic>? handed;
  late String keyboard;

  /// [text] typed on the software keyboard: added to what it holds, as an IME adds a key.
  Future<void> type(WidgetTester tester, String text) async {
    final state = tester.testTextInput.editingState!;
    if (!identical(state, handed)) {
      handed = state;
      keyboard = state['text'] as String;
    }
    keyboard += text;
    tester.testTextInput.updateEditingValue(
      TextEditingValue(
        text: keyboard,
        selection: TextSelection.collapsed(offset: keyboard.length),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// The clipboard holding [text], as Flutter's [Clipboard] reads it.
  void clipboardHolds(WidgetTester tester, String text) {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      switch (call.method) {
        case 'Clipboard.hasStrings':
          return {'value': true};
        case 'Clipboard.getData':
          return {'text': text};
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
  }

  /// The software keyboard up, as the platform reports it: the key bar rides on it.
  Future<void> raiseKeyboard(WidgetTester tester) async {
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
  }

  testWidgets(
    "Find: the shared tab's chip, its agents in the desktop's order",
    (tester) async {
      await phone.launch(tester);
      expect(shown(tester), 'm/a');

      await openFind(tester);
      expect(chip('Launch'), findsOneWidget);
      expect(choice(tester, 'Launch').count, 2);
      await tester.tap(chip('Launch'));
      await tester.pump();

      // Ann's order on the desk, not the backend's.
      expect(listed(tester), ['Plan launch', 'Fix login']);
      await phone.shutDown(tester);
    },
  );

  testWidgets(
    "Home on the shared tab opens its first agent in the desktop's order",
    (tester) async {
      // The phone was last in Ann's tab, no agent of it remembered.
      await phone.launch(
        tester,
        storage: MemoryKeyValueStore()..values['phone_last_tab_v1'] = launchId,
      );

      // `Plan launch`, the tab's first on the desk; the backend lists `Fix login` first.
      expect(shown(tester), 'om/y');
      expect(phone.dial.dialled, ['m']);
      await phone.shutDown(tester);
    },
  );

  testWidgets(
    "another account's agent opens through one of your computers, never the owner's",
    (tester) async {
      await phone.launch(tester);
      await phone.openShared(tester, 'Fix login');

      expect(shown(tester), 'om/x');
      expect(phone.dial.dialled, ['m']);
      expect(phone.windows.single.payloadsOf(sharedWindowOpen), [
        {'machineId': 'om', 'shareId': 'grant-x'},
      ]);
      // The phone opens no socket of its own to Ann's computer.
      expect(phone.rig.conns.keys, isNot(contains('om')));

      await phone.ownerAnswers(tester);
      expect(find.text('Fix login'), findsWidgets);
      expect(find.text('claude · Ann'), findsOneWidget);
      expect(find.text('Live'), findsOneWidget);
      await phone.shutDown(tester);
    },
  );

  testWidgets('Can control: a tap takes; typing, an answer, a paste and esc '
      'reach the owner; nothing stops it', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    final window = phone.windows.single;
    await phone.ownerAnswers(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Ann Mac'},
      screen: question,
    );
    expect(find.text('View only'), findsNothing);
    expect(find.text('Ann Mac took control of this terminal'), findsOneWidget);

    // Before the tap a typed key reaches no one, and the line says how to type.
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump();
    expect(window.bytes, isEmpty);
    expect(find.text(ignored), findsOneWidget);

    // A tap takes.
    await tapTerminal(tester);
    expect(opensOf(window).last['takeover'], isTrue);
    await phone.ownerAnswers(tester, screen: question);
    expect(session().acceptsInput, isTrue);
    expect(find.text(ignored), findsNothing);

    // The question is answered by typing its number: no band, no mic, no chat.
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);
    // A second tap, on the terminal now held, raises the keyboard.
    await tapTerminal(tester);
    await type(tester, '1');
    expect(sent(window), '1');

    // Typing `ok` and sending it.
    await type(tester, 'ok');
    await tester.testTextInput.receiveAction(TextInputAction.newline);
    await tester.pump(const Duration(milliseconds: 100));
    expect(sent(window), '1ok\r');

    // A paste, from the sheet.
    clipboardHolds(tester, 'git status');
    await openSheet(tester);
    expectNothingStops();
    await tester.tap(find.text('Paste from clipboard'));
    await tester.pumpAndSettle();
    expect(sent(window), endsWith('git status'));

    // The key bar's esc is a key, typed while controlling.
    await raiseKeyboard(tester);
    await tester.tap(find.text('esc'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(sent(window), endsWith('\x1b'));

    expectNothingStops();
    await phone.shutDown(tester);
  });

  testWidgets('Can view: View only; no input, a tap takes nothing, keys go '
      'nowhere', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Plan launch', relayRead: true);
    final window = phone.windows.single;
    await phone.ownerAnswers(tester, readOnly: true, screen: question);

    expect(find.text('View only'), findsOneWidget);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);

    final opens = opensOf(window).length;
    await tapTerminal(tester);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump(const Duration(milliseconds: 300));
    expect(opensOf(window), hasLength(opens));
    expect(window.bytes, isEmpty);
    expect(find.text(ignored), findsNothing);

    await openSheet(tester);
    expect(find.text('Paste from clipboard'), findsNothing);
    expectNothingStops();
    await phone.shutDown(tester);
  });

  testWidgets('the owner switches to Can view: View only, and nothing more '
      'reaches the owner', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    final window = phone.windows.single;
    await phone.ownerAnswers(tester);
    expect(session().acceptsInput, isTrue);
    await tapTerminal(tester);
    await type(tester, 'ok');
    expect(sent(window), 'ok');

    // The owner's daemon takes write back, and the backend says the shares changed.
    unawaited(window.event('terminal_closed', {'code': 'WRITE_REMOVED'}));
    await tester.pump();
    await phone.ownerAnswers(tester, readOnly: true);
    phone.backend.routes['/api/harness-shares'] = () async =>
        shares(fixLogin: 'read');
    unawaited(
      push(phone.rig, 'm', 'machines_changed', {'reason': 'harness_shares'}),
    );
    await flush(tester);
    await frames(tester);

    expect(
      phone.backend.asked.where((path) => path == '/api/harness-shares'),
      hasLength(2),
    );
    // Read already: the window stays as it is.
    expect(phone.windows, hasLength(1));
    expect(find.text('View only'), findsOneWidget);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    final opens = opensOf(window).length;
    await tapTerminal(tester);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump(const Duration(milliseconds: 300));
    expect(opensOf(window), hasLength(opens));
    expect(sent(window), 'ok');
    await phone.shutDown(tester);
  });

  testWidgets("holding another account's agent in Find offers nothing", (
    tester,
  ) async {
    await phone.launch(tester);
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();

    await tester.longPress(row('Fix login').first);
    await frames(tester);

    // The Desktop's shared pane has no Stop or Delete, and the owner's harness is not this
    // account's to take off a list.
    for (final words in [
      'Stop Harness…',
      'Delete Harness…',
      'Remove from this list',
    ]) {
      expect(find.text(words), findsNothing, reason: words);
    }
    await phone.shutDown(tester);
  });

  testWidgets(
    "New Harness over another account's agent starts on your own computer",
    (tester) async {
      await phone.launch(tester);
      await phone.openShared(tester, 'Fix login');
      await phone.ownerAnswers(tester);
      expect(shown(tester), 'om/x');

      await openFind(tester);
      await tester.tap(
        find
            .descendant(
              of: find.byType(TerminalSearchOverlay),
              matching: find.textContaining('New Harness', findRichText: true),
            )
            .first,
      );
      await frames(tester);

      // The owner's computer is never this account's to start a harness on: the command's own pick.
      expect(
        tester.widget<NewAgentPage>(find.byType(NewAgentPage)).machineId,
        'm',
      );
      expect(tester.takeException(), isNull);
      await phone.shutDown(tester);
    },
  );

  testWidgets("no models over another account's agent", (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    await phone.ownerAnswers(tester);

    await openFind(tester);
    await tester.enterText(
      find
          .descendant(
            of: find.byType(TerminalSearchOverlay),
            matching: find.byType(TextField),
          )
          .first,
      ':',
    );
    await frames(tester);

    // The models are the owner's machine's, run on the owner's account: not this one's to pick.
    expect(find.byType(FindModels), findsNothing);
    expect(tester.takeException(), isNull);
    await phone.shutDown(tester);
  });

  testWidgets("the Harnesses list holds the account's own agents only", (
    tester,
  ) async {
    await phone.launch(tester);
    await tester.pumpWidget(
      MaterialApp(home: AgentsListPage(notifier: phone.rig.app)),
    );
    await frames(tester);

    // Another account's agents are in Find and Home only (Decision 8).
    expect(find.text('Notes', findRichText: true), findsOneWidget);
    expect(find.text('Fix login', findRichText: true), findsNothing);
    expect(find.text('Plan launch', findRichText: true), findsNothing);
    expect(find.textContaining('Ann Mac', findRichText: true), findsNothing);
    await phone.shutDown(tester);
  });

  testWidgets("another account's agent in Find: its machine, no colon with no "
      'project after it', (tester) async {
    await phone.launch(tester);
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();

    Finder inFind(Finder finder) => find.descendant(
      of: find.byType(TerminalSearchOverlay),
      matching: finder,
    );
    expect(inFind(find.text('Ann Mac', findRichText: true)), findsWidgets);
    expect(
      inFind(find.textContaining('Ann Mac:', findRichText: true)),
      findsNothing,
    );
    await phone.shutDown(tester);
  });

  testWidgets("dimmed while the owner's computer is offline", (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    await phone.ownerAnswers(tester);

    // Ann's computer sleeps: its window says so, and so do the shares.
    unawaited(
      phone.windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
    );
    phone.backend.routes['/api/harness-shares'] = () async =>
        shares(status: 'offline');
    unawaited(
      push(phone.rig, 'm', 'machines_changed', {'reason': 'harness_shares'}),
    );
    await flush(tester);
    await tester.pump();
    expect(find.text('Reconnecting'), findsOneWidget);
    expect(find.text(away), findsOneWidget);

    await openFind(tester);
    await tester.tap(chip('All'));
    await tester.pump();
    final tty = Tty.of(tester.element(find.byType(DeskTabFilterBar)));
    expect(choice(tester, 'Launch').count, 0);
    expect(choice(tester, 'Launch').loading, isFalse);
    expect(tester.widget<Text>(chip('Launch')).style?.color, tty.dim);

    await tester.tap(chip('Launch'));
    await tester.pump();
    expect(
      find.text(
        'Nothing in Launch can be reached right now.',
        findRichText: true,
      ),
      findsOneWidget,
    );
    expect(listed(tester), isEmpty);
    await phone.shutDown(tester);
  });

  testWidgets('one of your computers must be on: the cover, then live again', (
    tester,
  ) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    await phone.ownerAnswers(tester);

    // Pat's computer goes offline: the relay says so on both its connections.
    unawaited(push(phone.rig, 'm', 'node_status', {'online': false}));
    unawaited(phone.windows.single.event('node_status', {'online': false}));
    await flush(tester);
    await tester.pump();
    expect(shown(tester), 'om/x');
    expect(find.text('One of your computers must be on'), findsOneWidget);
    expect(find.textContaining('harness start'), findsNothing);

    // It comes back: the window is carried again, and the agent is live.
    unawaited(push(phone.rig, 'm', 'node_status', {'online': true}));
    await flush(tester);
    expect(phone.windows, hasLength(2));
    await phone.carried(tester);
    await phone.ownerAnswers(tester);
    expect(find.text('One of your computers must be on'), findsNothing);
    expect(find.text('Live'), findsOneWidget);
    await phone.shutDown(tester);
  });

  testWidgets(
    'after a cold start the shared tab is loading, not dimmed, until the shares answer',
    (tester) async {
      final held = Completer<Object>();
      await phone.launch(
        tester,
        storage: MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'm',
            'agentId': 'a',
          })
          ..values['phone_last_tab_v1'] = launchId,
        sharesAnswer: () => held.future,
      );
      expect(shown(tester), 'm/a');

      await openFind(tester);
      final unreachable = find.text(
        'Nothing in Launch can be reached right now.',
        findRichText: true,
      );
      expect(unreachable, findsNothing);
      await tester.tap(chip('All'));
      await tester.pump();
      final tty = Tty.of(tester.element(find.byType(DeskTabFilterBar)));
      expect(choice(tester, 'Launch').loading, isTrue);
      expect(tester.widget<Text>(chip('Launch')).style?.color, isNot(tty.dim));

      held.complete(shares());
      await flush(tester);
      await tester.tap(chip('Launch'));
      await tester.pump();
      expect(listed(tester), ['Plan launch', 'Fix login']);
      await openFrom(tester, 'Fix login');
      await phone.carried(tester);
      await phone.ownerAnswers(tester);
      expect(shown(tester), 'om/x');
      expect(find.text('Live'), findsOneWidget);
      await phone.shutDown(tester);
    },
  );
}
