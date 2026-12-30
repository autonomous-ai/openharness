/// An agent at its usage limit, answered from the phone (#5661): the line and its buttons on its page and in the lists,
/// tapped as a person does.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';

import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/accounts_page.dart';
import 'package:harness_mobile/phone/agents_page.dart';
import 'package:harness_mobile/phone/machine_actions.dart';
import 'package:harness_mobile/phone/phone_search_controller.dart';
import 'package:harness_mobile/phone/phone_search_results.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';
import 'package:harness_mobile/terminal/terminal_theme_store.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'account_fixture.dart';
import 'accounts_list_fixture.dart' show accountJson, windowJson;
import 'chat/chat_fixture.dart' show lookApp, lookStore, themeDark, themeLight;
import 'phone_edge/edge_fixture.dart';
import 'support/window_picture.dart';
import 'voice_fakes.dart';

const _card = ValueKey('account-choice');

/// Where the Accounts page that is open was opened: its computer, and the account where that is known (#6278).
AccountsPlace? _opensOn(WidgetTester tester) =>
    tester.widget<AccountsPage>(find.byType(AccountsPage)).opensOn;

/// Today at 3:45 in the afternoon, or tomorrow once that has passed: within a day either way.
int _resetsAt() {
  final now = DateTime.now();
  var at = DateTime(now.year, now.month, now.day, 15, 45);
  if (!at.isAfter(now)) at = DateTime(now.year, now.month, now.day + 1, 15, 45);
  return at.millisecondsSinceEpoch;
}

/// What its computer refuses a switch with: an answer, with more than its code.
class _Refusal extends WsRequestFailure {
  _Refusal(this.answer, [String type = 'accounts_switch'])
    : super(responseType: '${type}_result', code: '${answer['error']}');
  final Json answer;

  @override
  Json get payload => answer;
}

/// Its computer, whose answers can be held back.
class _Conn extends EdgeConn {
  _Conn(super.answers, super.respond);

  /// Until it completes, the next list of the accounts comes as it was when asked.
  Completer<void>? held;

  /// Holds back each question of a type until its gate completes.
  final gates = <String, Completer<void>>{};

  /// Each question as it is asked, before it is held back.
  final asked = <(String, Json)>[];

  List<Json> get switches => [
    for (final (type, payload) in asked)
      if (type == 'accounts_switch') payload,
  ];

  @override
  Future<Json> request(
    String type, {
    Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    asked.add((type, payload));
    await gates[type]?.future;
    final answer = super.request(type, payload: payload, timeout: timeout);
    final hold = type == 'accounts_list' && !payload.containsKey('agentId')
        ? held
        : null;
    if (hold != null) {
      held = null;
      await hold.future;
    }
    return answer;
  }
}

/// What stands under the line of a switch that waits: its buttons, and what Now costs.
const _nowAndCancel =
    'Now | Cancel | Stops everything it runs. | Unsent text is lost.';

/// The page of agent `b`, on a phone.
class _Page {
  _Page(this.tester, {this.engine = 'claude', Machine? machine}) {
    conn = _Conn(
      const {
        'engines_probe': {
          'engines': [
            {'engine': 'claude', 'installed': true, 'signedIn': true},
            {'engine': 'codex', 'installed': true, 'signedIn': true},
          ],
        },
      },
      (type, payload) => switch (type) {
        'accounts_choices' => choices,
        // Find asks its computers again as it opens.
        'agents_list' => {
          'agents': [agentFrame('b', engine, said)],
        },
        'accounts_switch' when answer['error'] != null => throw _Refusal(
          answer,
        ),
        'accounts_switch' => answer,
        'accounts_list' when payload.containsKey('agentId') =>
          switch (onAnswer) {
            {'error': _} && final refused => throw _Refusal(
              refused,
              'accounts_list',
            ),
            final said? => said,
            null => {'agentId': 'b', 'account': on},
          },
        'accounts_list' => accounts,
        // A folder made for the account, the same for the same creation.
        'accounts_add' => {
          'ok': true,
          'account': {'id': 'added-${payload['creationId']}'},
        },
        'engine_sign_in' => const {'ok': true, 'state': 'starting'},
        'os_device' => os,
        _ => null,
      },
    )..handshaken = true;
    app = edgeApp(
      conn: conn,
      agents: [edgeAgent('b', engine: engine)],
    );
    if (machine != null) {
      app.machines = [machine];
      app.stateOf('m')!.machine = machine;
    }
  }

  final WidgetTester tester;
  final String engine;
  late final _Conn conn;
  late final AppNotifier app;
  Json choices = namedChoice();
  Json answer = const {'ok': true};

  /// Its computer's accounts, and the one the agent runs on.
  Json accounts = const {'engines': <Object>[]};
  String? on;

  /// What its computer answers in place of [on], a refusal too.
  Json? onAnswer;

  /// What its computer says of its Harness OS.
  Json? os;

  /// How many times it was asked which account the agent runs on.
  int get askedOn => [
    for (final each in conn.payloads['accounts_list'] ?? const <Json>[])
      if (each.containsKey('agentId')) each,
  ].length;

  /// What its computer last said of its account.
  Json? said;

  List<Json> get sent => conn.payloads['accounts_switch'] ?? const [];

  /// How many accounts its computer was asked to add.
  int get added => conn.payloads['accounts_add']?.length ?? 0;

  Future<void> frame(Json? state) async {
    said = state;
    await app.accountFrame(state, engine: engine);
    await frames(tester);
  }

  Future<void> open(
    Json? state, {
    Phone phone = largePhone,
    double scale = 1,
    AppearancePrefs? look,
    bool listed = true,
  }) async {
    setPhone(tester, phone);
    await liveTerminal(app, 'b');
    await app.accountFrame(state, engine: engine);
    if (!listed) app.stateOf('m')!.agents = [];
    final home = TerminalPage(
      notifier: app,
      machineId: 'm',
      agentId: 'b',
      voice: edgeVoice().voice,
    );
    await tester.pumpWidget(
      look == null
          ? phoneApp(home, textScale: scale)
          : lookApp(lookStore(look), TerminalLook(child: home)),
    );
    await frames(tester);
  }

  /// The line and its buttons, in their order, as one to compare.
  String get shown => [
    for (final text
        in find
            .descendant(of: find.byKey(_card), matching: find.byType(Text))
            .evaluate())
      (text.widget as Text).data!,
  ].join(' | ');

  /// The menu its title opens.
  Future<void> menu() async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
    await frames(tester);
  }

  Finder button(String label) =>
      find.descendant(of: find.byKey(_card), matching: find.text(label));

  Future<void> tap(String label) async {
    await tester.tap(button(label));
    await frames(tester);
  }

  /// Its menu's `Account`.
  Future<void> accountsOf() async {
    await menu();
    await tester.tap(find.text('Account'));
    await frames(tester);
    await frames(tester);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 45));
  }
}

/// A computer's Codex accounts: Personal, which new agents start on, and Work. [says]: its list says Codex agents switch
/// there, as a Harness from #5900 on does (#5982).
Json _codexAccounts({bool says = true}) => {
  'engines': [
    {
      'engine': 'codex',
      'accounts': [
        accountJson('id-from', name: 'Personal'),
        accountJson('id-to', number: 1, name: 'Work'),
      ],
      'newAgents': 'id-from',
      if (says) 'switchesAgents': true,
    },
  ],
};

void main() {
  setUp(() {
    resetKeyboardSession();
    chatViewStore.storageForTest = MemoryKeyValueStore();
  });

  testWidgets('Switch: one tap, one request, and the line follows the switch', (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open({...choiceState, 'resetsAt': _resetsAt()});
    expect(
      page.shown,
      'Personal hit its limit (resets 3:45 pm) | Switch to Work | Not now',
    );
    // A fast double tap.
    await tester.tap(page.button('Switch to Work'));
    await tester.tap(page.button('Switch to Work'));
    await frames(tester);
    expect(page.sent, [
      {'agentId': 'b', 'stop': 'stop-1', 'action': 'switch', 'to': 'id-to'},
    ]);
    await page.frame({...choiceState, 'show': 'waiting'});
    expect(page.shown, 'Switches to Work when this turn ends | $_nowAndCancel');
    await page.tap('Cancel');
    expect(page.sent.last, {'agentId': 'b', 'action': 'cancel'});
    await page.frame({...choiceState, 'show': 'moving'});
    expect(page.shown, 'Switching to Work…');
    // One that may not have gone on keeps its line until the agent's next turn.
    await page.frame({...choiceState, 'show': 'moved', 'why': 'unsure'});
    expect(page.shown, 'Switched to Work. Check that it went on.');
    // The next one went through: its line goes, which asks nothing more (#5852). An older Harness's word for that is no line
    // either.
    await page.frame({...choiceState, 'show': 'moving'});
    await page.frame(null);
    expect(page.shown, '');
    await page.frame({...choiceState, 'show': 'moved'});
    expect(page.shown, '');
    await page.close();
  });

  testWidgets(
    'Now: the switch that waits is made at once, and the agent rests (#5869)',
    (tester) async {
      final page = _Page(tester);
      // The phone names the accounts of an offer, and keeps them through its switch.
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting'});
      expect(
        page.shown,
        'Switches to Work when this turn ends | $_nowAndCancel',
      );
      final typed = page.conn.frames.length;
      // The press is the consent: nothing asks again.
      await page.tap('Now');
      expect(find.byType(Dialog), findsNothing);
      expect(page.sent, [
        {'agentId': 'b', 'action': 'now', 'mayEnd': 0, 'stopsWork': true},
      ]);
      await page.frame({...choiceState, 'show': 'moving'});
      expect(page.shown, 'Switching to Work…');
      await page.frame({...choiceState, 'show': 'moved', 'stoppedTurn': true});
      // Also as an older computer still sends it: there is nothing to say of it (#6380).
      expect(page.shown, '');
      // Harness types nothing for the person after a Now.
      expect(
        page.conn.frames
            .skip(typed)
            .where((each) => each.$1 == 'terminal_input'),
        isEmpty,
      );
      expect(page.sent, hasLength(1));
      await page.close();
    },
  );

  testWidgets(
    'Now says what it costs, whatever the agent runs, and what outlived it',
    (tester) async {
      final page = _Page(tester);
      await loadPictureFonts(tester);
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting', 'commands': 1});
      expect(page.shown, endsWith('| $_nowAndCancel'));
      await page.frame({...choiceState, 'show': 'waiting', 'commands': 2});
      expect(page.shown, endsWith('| $_nowAndCancel'));
      await page.tap('Now');
      expect(page.sent.single, {
        'agentId': 'b',
        'action': 'now',
        'mayEnd': 2,
        'stopsWork': true,
      });
      await page.frame({
        ...choiceState,
        'show': 'moved',
        'stoppedTurn': true,
        'commands': 2,
        'survivors': 2,
      });
      expect(page.shown, "On Work · 2 commands didn't stop | Dismiss");
      await takePicture(tester, 'account-command-left');
      await page.tap('Dismiss');
      expect(page.sent.last, {'agentId': 'b', 'action': 'dismissLeft'});
      await page.frame(null);
      expect(page.shown, '');
      await page.close();
    },
  );

  testWidgets(
    "the line of a command that didn't stop goes where an older computer keeps its row",
    (tester) async {
      final page = _Page(tester);
      const moved = {
        'show': 'moved',
        'from': 'id-from',
        'to': 'id-to',
        'stoppedTurn': true,
        'commands': 1,
        'survivors': 1,
      };
      await page.open(choiceState);
      await page.frame(moved);
      expect(page.shown, endsWith("1 command didn't stop | Dismiss"));
      // A Harness from before #6380 knows no dismissLeft.
      page.answer = const {'error': 'INVALID_REQUEST'};
      await page.tap('Dismiss');
      expect(page.sent.single, {'agentId': 'b', 'action': 'dismissLeft'});
      expect(page.shown, '');
      // The same row said again brings nothing back; the next switch has its own.
      await page.frame(moved);
      expect(page.shown, '');
      await page.frame({...choiceState, 'show': 'waiting'});
      expect(page.shown, endsWith('| $_nowAndCancel'));
      await page.close();
    },
  );

  testWidgets(
    'after a Now the card says the waiting message that was lost, also back on the old account; a smooth one says nothing (#6398)',
    (tester) async {
      final page = _Page(tester);
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting'});
      await page.tap('Now');
      await page.frame({...choiceState, 'show': 'moving'});
      await page.frame({...choiceState, 'show': 'moved', 'messageLost': true});
      expect(page.shown, 'On Work · A waiting message was lost. | Dismiss');
      await page.tap('Dismiss');
      expect(page.sent.last, {'agentId': 'b', 'action': 'dismissLeft'});
      // The next one goes through whole.
      await page.frame({...choiceState, 'show': 'moved'});
      expect(page.shown, '');
      await page.frame({
        ...choiceState,
        'show': 'refused',
        'why': 'went_back',
        'messageLost': true,
      });
      expect(
        page.shown,
        'Work did not start. Still on Personal. A waiting message was lost. | Switch to Work | Not now',
      );
      await page.tap('Not now');
      expect(page.sent.last['action'], 'dismiss');
      await page.close();
    },
  );

  testWidgets('a Now whose switch is gone says nothing; one refused says so', (
    tester,
  ) async {
    final page = _Page(tester);
    final waiting = {...choiceState, 'show': 'waiting'};
    await page.open(choiceState);
    await page.frame(waiting);
    page.answer = const {'error': 'NOT_FOUND'};
    await page.tap('Now');
    expect(page.shown, startsWith('Switches to Work when this turn ends'));
    await page.frame(null);
    expect(page.shown, '');
    await page.frame(waiting);
    page.answer = const {'error': 'INTERNAL'};
    await page.tap('Now');
    expect(
      page.shown,
      "Couldn't switch the account. Try again. | $_nowAndCancel",
    );
    await page.close();
  });

  // It waits on the person, not on the turn, for as long as the question is open (#6023).
  testWidgets(
    'a switch that waits says it waits for an answer while the agent asks',
    (tester) async {
      final page = _Page(tester);
      const onTurn = 'Switches to Work when this turn ends | $_nowAndCancel';
      const onChoice = 'Switches to Work once you answer | $_nowAndCancel';
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting'});
      expect(page.shown, onTurn);
      await page.app.question(
        'menu',
        options: const [
          'Stop and wait for limit to reset',
          "Don't continue automatically",
          'Switch to usage credits',
        ],
      );
      await frames(tester);
      expect(page.shown, onChoice);
      await page.app.questionClosed('menu');
      await frames(tester);
      expect(page.shown, onTurn);
      // An engine's own dialog, which has no rows.
      await page.app.frameOf('commander_question', const {
        'requestId': 'dialog',
        'questions': <Object>[],
        'dialog': 'trust',
        'line': 'Do you trust this folder?',
      }, 'b');
      await frames(tester);
      expect(page.shown, onChoice);
      await page.close();
    },
  );

  // Trying again never helped an agent that waits on the person (#6023).
  testWidgets('a switch refused as the agent asks says to answer it first', (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open(choiceState);
    await page.frame({...choiceState, 'show': 'refused', 'why': 'asks'});
    expect(
      page.shown,
      'The agent is asking you something. Answer it first. | Switch to Work | Not now',
    );
    await page.tap('Switch to Work');
    expect(page.sent.single['action'], 'switch');
    await page.close();
  });

  testWidgets("Not now, or Wait with Claude Code's own menu open", (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open(choiceState);
    await page.app.limitMenu();
    await frames(tester);
    expect(page.shown, endsWith('| Switch to Work | Wait'));
    await page.tap('Wait');
    expect(page.sent.single, {
      'agentId': 'b',
      'stop': 'stop-1',
      'action': 'wait',
      'menu': limitMenuRows,
    });
    // Its computer says the same again: the answer came to nothing.
    await page.frame(choiceState);
    await page.app.questionClosed('menu');
    await frames(tester);
    await page.tap('Not now');
    expect(page.sent.last, {
      'agentId': 'b',
      'stop': 'stop-1',
      'action': 'dismiss',
    });
    // Answered, here or on another device.
    await page.frame(null);
    expect(page.shown, '');
    await page.close();
  });

  // #6018: Claude Code 2.1.357 ends its menu in another row, or draws two or four. It is known by its question and its
  // first two rows, and Wait names every row as it was read; no row after the first two is ever offered here.
  testWidgets("Wait with Claude Code's menu of usage credits open", (
    tester,
  ) async {
    for (final rows in [
      [...limitMenuRows.take(2), 'Switch to usage credits'],
      [...limitMenuRows.take(2), 'Add funds to continue with usage credits'],
      [...limitMenuRows.take(2)],
      [
        ...limitMenuRows.take(2),
        'Switch to usage credits',
        'Upgrade your plan',
      ],
    ]) {
      final page = _Page(tester);
      await page.open(choiceState);
      await page.app.limitMenu(rows: rows);
      await frames(tester);
      expect(page.shown, endsWith('| Switch to Work | Wait'), reason: '$rows');
      await page.tap('Wait');
      expect(page.sent.single, {
        'agentId': 'b',
        'stop': 'stop-1',
        'action': 'wait',
        'menu': rows,
      });
      await page.close();
    }
  });

  testWidgets(
    "an agent's own question that only looks like the menu is Not now",
    (tester) async {
      final page = _Page(tester);
      await page.open(choiceState);
      await page.app.limitMenu(
        rows: const [
          'Stop and wait for the build to finish',
          'Wait here, then continue automatically once it passes',
          'Switch to usage credits',
        ],
      );
      await frames(tester);
      expect(page.shown, endsWith('| Switch to Work | Not now'));
      await page.close();
    },
  );

  testWidgets(
    'the press decides: an offer that changes under the finger goes nowhere',
    (tester) async {
      final page = _Page(tester);
      await page.open(choiceState);
      final finger = await tester.startGesture(
        tester.getCenter(page.button('Switch to Work')),
      );
      await page.frame({...choiceState, 'to': 'id-other'});
      await finger.up();
      await frames(tester);
      expect(
        page.sent.where((each) => each['to'] != 'id-to'),
        isEmpty,
        reason: '${page.sent}',
      );
      await page.close();
    },
  );

  testWidgets('what cannot be switched from here has its line and Not now', (
    tester,
  ) async {
    for (final (state, line) in <(Json, String)>[
      ({...choiceState}..remove('to'), 'Claude Code hit its limit'),
      (
        {...choiceState, 'show': 'none'}..remove('to'),
        'Every Claude account hit its limit',
      ),
    ]) {
      final page = _Page(tester);
      await page.open(state);
      expect(page.shown, contains('Not now'), reason: '$state');
      expect(page.shown, isNot(contains('Switch to')));
      expect(page.shown, isNot(contains('| Sign in')));
      expect(page.shown.split(' | '), hasLength(2), reason: line);
      await page.close();
    }
  });

  // A paused account would only be refused again: no Switch to it (#5904).
  testWidgets('a switch to a paused account says so, and offers no switch', (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open({...choiceState, 'show': 'refused', 'why': 'paused'});
    expect(page.shown, 'Work is paused | Not now');
    await page.close();
  });

  // Its first turn there was refused as that login could not be renewed (#6030): the daemon lists the account signed out.
  testWidgets(
    "a switch whose login there no longer works says to sign in, and Sign in opens that computer's accounts",
    (tester) async {
      final page = _Page(tester);
      await page.open({
        ...choiceState,
        'show': 'refused',
        'why': 'login_expired',
      });
      expect(page.shown, 'Sign in to Work on studio | Sign in | Not now');
      await page.tap('Sign in');
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(_opensOn(tester), (machineId: 'm', accountId: 'id-to'));
      expect(page.sent, isEmpty);
      await page.close();
    },
  );

  // A restart doesn't tell it either (#6416).
  testWidgets(
    "one that can't tell its account says so, and has Not now alone",
    (tester) async {
      final page = _Page(tester);
      await page.open({
        ...choiceState,
        'show': 'refused',
        'why': 'home_unknown',
      });
      expect(
        page.shown,
        "Can't tell which account this agent is on. | Not now",
      );
      await page.tap('Not now');
      expect(page.sent.single['action'], 'dismiss');
      await page.close();
    },
  );

  // Codex refused the conversation there (#5900): on that account it goes back, and back already, it goes nowhere.
  testWidgets('a Codex refusal offers Go back, and none once it is back', (
    tester,
  ) async {
    final refused = {...choiceState, 'show': 'refused', 'why': 'lab_refused'};
    for (final (state, shown) in <(Json, String)>[
      (
        refused,
        "Codex can't continue this conversation on Work | Go back to Personal",
      ),
      (
        {...refused, 'back': true},
        "Codex can't continue this conversation on Work. Still on Personal. | Not now",
      ),
    ]) {
      final page = _Page(tester, engine: 'codex');
      await page.open(state);
      expect(page.shown, shown);
      await page.close();
    }
  });

  testWidgets('a Codex agent at its limit switches as a Claude Code one does', (
    tester,
  ) async {
    final page = _Page(tester, engine: 'codex')..accounts = _codexAccounts();
    await page.open(choiceState);
    expect(page.shown, 'Personal hit its limit | Switch to Work | Not now');
    await page.tap('Switch to Work');
    expect(page.sent, [
      {'agentId': 'b', 'stop': 'stop-1', 'action': 'switch', 'to': 'id-to'},
    ]);
    await page.frame({...choiceState, 'show': 'waiting'});
    expect(page.shown, 'Switches to Work when this turn ends | $_nowAndCancel');
    await page.tap('Now');
    expect(page.sent.last, {
      'agentId': 'b',
      'action': 'now',
      'mayEnd': 0,
      'stopsWork': true,
    });
    await page.close();
  });

  // Harness 0.7.85 says nothing of its Codex agents switching, and would copy the conversation (#5982): its card is as it
  // was before #5900, its limit and Not now, and a switch already waiting has no Now.
  testWidgets(
    "a Codex agent is offered no switch where its computer doesn't say they switch",
    (tester) async {
      final page = _Page(tester, engine: 'codex')
        ..accounts = _codexAccounts(says: false);
      await page.open(choiceState);
      expect(page.shown, 'Personal hit its limit | Not now');
      await page.frame({...choiceState, 'show': 'waiting'});
      expect(page.shown, 'Switches to Work when this turn ends | Cancel');
      await page.frame(choiceState);
      await page.tap('Not now');
      expect(page.sent, [
        {'agentId': 'b', 'stop': 'stop-1', 'action': 'dismiss'},
      ]);
      await page.close();
    },
  );

  testWidgets('with every account at its limit, Use Codex opens Change agent', (
    tester,
  ) async {
    final page = _Page(tester)..choices = namedChoice(codex: true);
    await page.open({...choiceState, 'show': 'none'}..remove('to'));
    expect(page.shown, endsWith('| Use Codex | Not now'));
    await page.tap('Use Codex');
    expect(find.text('Move this conversation'), findsOneWidget);
    expect(page.sent, isEmpty);
    await page.close();
  });

  testWidgets('a stale offer says nothing, and a refusal says why', (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open(choiceState);
    page.answer = const {'error': 'STALE_OFFER'};
    await page.tap('Switch to Work');
    expect(page.shown, 'Personal hit its limit | Switch to Work | Not now');
    page.answer = const {'error': 'REFUSED', 'why': 'commands', 'commands': 2};
    await page.tap('Switch to Work');
    expect(
      page.shown,
      '2 background commands will stop | Switch to Work | Not now',
    );
    await page.tap('Switch to Work');
    expect(page.sent.last['mayEnd'], 2);
    await page.close();
  });

  testWidgets('a limit its computer says is over waits for nobody', (
    tester,
  ) async {
    final page = _Page(tester);
    await page.open(choiceState);
    final machine = page.app.stateOf('m')!;
    expect(machine.waitsForPerson(machine.agents.single), isTrue);
    page.answer = const {'error': 'STALE_STOP'};
    await page.tap('Not now');
    expect(page.shown, '');
    expect(machine.waitsForPerson(machine.agents.single), isFalse);
    expect(page.app.agentNotices.unread.count, 0);
    await page.frame({...choiceState, 'stop': 'stop-2'});
    expect(machine.waitsForPerson(machine.agents.single), isTrue);
    expect(page.shown, isNot(''));
    await page.close();
  });

  testWidgets(
    "someone else's computer: no line of its account, and no button",
    (tester) async {
      for (final machine in const [
        Machine(
          machineId: 'm',
          authMode: MachineAuthMode.remote,
          name: 'studio',
          sessionKind: 'team',
        ),
        Machine(
          machineId: 'm',
          authMode: MachineAuthMode.remote,
          name: 'studio',
          shared: true,
        ),
      ]) {
        final page = _Page(tester, machine: machine);
        await page.open(choiceState);
        expect(page.shown, '');
        await page.frame({...choiceState, 'show': 'moved'});
        expect(page.shown, '');
        await page.frame({...choiceState, 'show': 'moved', 'why': 'unsure'});
        expect(page.shown, '');
        expect(page.conn.payloads['accounts_choices'], isNull);
        await page.close();
      }
    },
  );

  /// Claude Code's accounts on its computer: each a name and what is used of it.
  Json claudeAccounts(
    List<(String, String, double)> accounts, {
    DateTime? resetsAt,
    String window = 'seven_day',
  }) => {
    'engines': [
      {
        'engine': 'claude',
        'accounts': [
          for (final (i, (id, name, used)) in accounts.indexed)
            accountJson(
              id,
              number: i + 1,
              name: name,
              usage: [
                windowJson(
                  used,
                  at: DateTime.now(),
                  resetsAt: resetsAt,
                  window: window,
                ),
              ],
            ),
        ],
        'newAgents': accounts.first.$1,
      },
    ],
  };

  // The phone has no footer, and a switch that went through leaves no line on the page: its menu says it (#5852).
  testWidgets(
    "the agent's menu names the account it runs on, where its computer has two",
    (tester) async {
      final page = _Page(tester)
        ..accounts = claudeAccounts([
          ('id-from', 'Personal', 12),
          ('id-to', 'Work', 37),
        ])
        ..on = 'id-to';
      await page.open(null);
      await page.menu();
      // A row of its own, as the menu's other doors with a value: it opens Settings ▸ Accounts.
      expect(find.text('Account'), findsOneWidget);
      expect(find.text('Work · 37% used'), findsOneWidget);
      // Asked once as the menu opens: what the accounts say later draws the row again and asks nothing more.
      expect(page.askedOn, 1);
      page.app.accounts.open();
      await page.app.accountFrame(null);
      await frames(tester);
      expect(page.askedOn, 1);
      expect(find.text('Work · 37% used'), findsOneWidget);
      page.app.accounts.close();
      await tester.tap(find.text('Account'));
      await frames(tester);
      await frames(tester);
      // Its accounts, with a door to all of them as the row was before (#5897).
      expect(find.text('In use'), findsOneWidget);
      await tester.tap(find.text('All accounts'));
      await frames(tester);
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(_opensOn(tester), (machineId: 'm', accountId: 'id-to'));
      await page.close();
    },
  );

  group("an agent's menu never moves its rows (#6277)", () {
    final two = claudeAccounts([
      ('id-from', 'Personal', 12),
      ('id-to', 'Work', 37),
    ]);

    /// Every row's label with where it stands, top to bottom.
    Map<String, double> rowsOf(WidgetTester tester) => {
      for (final label in const [
        'Show chat',
        'Show terminal',
        'Account',
        'Paste from clipboard',
        'Find in terminal',
        'Branches and pull requests',
        'Model',
        'Rename',
        'Restart',
        'Settings',
      ])
        if (find.text(label).evaluate().isNotEmpty)
          label: tester.getTopLeft(find.text(label)).dy,
    };

    for (final (name, look) in [('light', themeLight), ('dark', themeDark)]) {
      testWidgets(
        'its account known before: there from the start, under Show terminal, its value filled in later, $name',
        (tester) async {
          final page = _Page(tester)
            ..accounts = two
            ..on = 'id-to';
          await chatViewStore.setShowsChat('m', 'b', true);
          await loadPictureFonts(tester);
          await page.open(null, look: look);

          final gate = page.conn.gates['accounts_list'] = Completer();
          await page.menu();
          final before = rowsOf(tester);
          expect(before.keys.take(2), ['Show terminal', 'Account']);
          expect(find.textContaining('37% used'), findsNothing);
          await takePicture(tester, 'menu-$name-held');
          final place = tester.getCenter(find.text('Show terminal'));

          page.conn.gates.remove('accounts_list');
          gate.complete();
          await frames(tester);
          await frames(tester);
          expect(find.text('Work · 37% used'), findsOneWidget);
          expect(rowsOf(tester), before);
          await takePicture(tester, 'menu-$name-answered');
          await tester.tapAt(place);
          await frames(tester);
          await frames(tester);
          await page.menu();
          expect(find.text('Show chat'), findsOneWidget);
          await page.close();
        },
      );
    }

    setUp(() => chatViewStore.setShowsChat('m', 'b', false));

    // A fresh start: the menu opened before its computer has said anything of its accounts (#6347).
    // One account alone is in the default folder: System default.
    for (final (name, accounts, value) in [
      ('two accounts', two, 'Work · 37% used'),
      (
        'one account',
        claudeAccounts([('id-to', 'Work', 37)]),
        'System default · 37% used',
      ),
    ]) {
      testWidgets(
        'not read yet, $name: there from the start, its value filled in, no row moved',
        (tester) async {
          final page = _Page(tester)
            ..accounts = accounts
            ..on = 'id-to';
          final gate = page.conn.gates['accounts_list'] = Completer();
          await loadPictureFonts(tester);
          await page.open(null, look: themeLight);
          await page.menu();
          final before = rowsOf(tester);
          expect(before.keys.take(2), ['Show chat', 'Account']);
          expect(find.textContaining('% used'), findsNothing);
          if (name == 'one account') {
            await takePicture(tester, 'menu-account-not-read-yet');
          }

          page.conn.gates.remove('accounts_list');
          gate.complete();
          await frames(tester);
          await frames(tester);
          expect(find.text(value), findsOneWidget);
          expect(rowsOf(tester), before);
          await page.close();
        },
      );
    }

    testWidgets(
      'one account: its name and what is used, and a tap opens the accounts',
      (tester) async {
        final page = _Page(tester)
          ..accounts = claudeAccounts([('id-to', 'Work', 37)])
          ..on = 'id-to';
        await loadPictureFonts(tester);
        await page.open(null, look: themeLight);
        await page.menu();
        await frames(tester);
        expect(rowsOf(tester).keys.take(2), ['Show chat', 'Account']);
        expect(find.text('System default · 37% used'), findsOneWidget);
        await takePicture(tester, 'menu-account-one');
        await tester.tap(find.text('Account'));
        await frames(tester);
        await frames(tester);
        expect(find.byType(AccountsPage), findsOneWidget);
        expect(page.conn.switches, isEmpty);
        await page.close();
      },
    );

    testWidgets(
      'a Harness without accounts: no row; found while the menu is open, it stays until the next',
      (tester) async {
        final page = _Page(tester)..accounts = const {'error': 'UNSUPPORTED'};
        await page.open(null);
        await page.menu();
        expect(find.text('Show chat'), findsOneWidget);
        expect(find.text('Account'), findsNothing);
        await page.close();

        final fresh = _Page(tester)..accounts = const {'error': 'UNSUPPORTED'};
        final gate = fresh.conn.gates['accounts_list'] = Completer();
        await fresh.open(null);
        await fresh.menu();
        final before = rowsOf(tester);
        expect(before, contains('Account'));
        final place = tester.getCenter(find.text('Show chat'));
        fresh.conn.gates.remove('accounts_list');
        gate.complete();
        await frames(tester);
        await frames(tester);
        expect(rowsOf(tester), before);
        await tester.tapAt(place);
        await frames(tester);
        await frames(tester);
        await fresh.menu();
        expect(find.text('Account'), findsNothing);
        await fresh.close();
      },
    );

    testWidgets('another engine, or a local model: no row', (tester) async {
      final other = _Page(tester, engine: 'opencode')..accounts = two;
      await other.open(null);
      await other.menu();
      expect(find.text('Rename'), findsOneWidget);
      expect(find.text('Account'), findsNothing);
      await other.close();

      final local = _Page(tester)..accounts = two;
      await local.open(null);
      // As its computer lists it once it runs on a local model.
      final machine = local.app.stateOf('m')!;
      machine.agents = [
        for (final agent in machine.agents)
          Agent(
            id: agent.id,
            name: agent.name,
            engine: 'claude',
            gridModel: 'qwen3-coder',
            sessionId: agent.sessionId,
            terminalAvailable: true,
          ),
      ];
      await local.menu();
      expect(find.text('Rename'), findsOneWidget);
      expect(find.text('Account'), findsNothing);
      await local.close();
    });

    testWidgets('a tap before its value is there opens the accounts', (
      tester,
    ) async {
      final page = _Page(tester)
        ..accounts = two
        ..on = 'id-to';
      await page.open(null);
      final gate = page.conn.gates['accounts_list'] = Completer();
      await page.menu();
      await tester.tap(find.text('Account'));
      await frames(tester);
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      gate.complete();
      await page.close();
    });

    testWidgets(
      'one account left by now: the row stays, opens the accounts, and is there next',
      (tester) async {
        final page = _Page(tester)
          ..accounts = two
          ..on = 'id-to';
        await page.open(null);
        page.accounts = claudeAccounts([('id-to', 'Work', 37)]);
        await page.menu();
        await frames(tester);
        final before = rowsOf(tester);
        expect(before, contains('Account'));
        await tester.tap(find.text('Account'));
        await frames(tester);
        await frames(tester);
        expect(find.byType(AccountsPage), findsOneWidget);
        Navigator.of(tester.element(find.byType(AccountsPage))).pop();
        await frames(tester);
        await frames(tester);
        await page.menu();
        expect(find.text('Account'), findsOneWidget);
        await page.close();
      },
    );

    testWidgets('a row whose action is gone by the tap says so', (
      tester,
    ) async {
      final page = _Page(tester);
      await page.open(null);
      await page.menu();
      final place = tester.getCenter(find.text('Show chat'));
      await chatViewStore.setShowsChat('m', 'b', true);
      await frames(tester);
      await tester.tapAt(place);
      await frames(tester);
      await frames(tester);
      expect(find.text("Show chat isn't available now."), findsOneWidget);
      expect(chatViewStore.showsChat('m', 'b'), isTrue);
      await page.close();
    });

    testWidgets("someone else's agent: no row, whatever is known here", (
      tester,
    ) async {
      final page = _Page(tester)
        ..accounts = two
        ..on = 'id-to';
      await page.open(null);
      const shared = Machine(
        machineId: 'm',
        authMode: MachineAuthMode.remote,
        name: 'studio',
        shared: true,
      );
      page.app.machines = [shared];
      page.app.stateOf('m')!.machine = shared;
      await page.menu();
      expect(find.text('Show chat'), findsOneWidget);
      expect(find.text('Account'), findsNothing);
      await page.close();
    });

    testWidgets('its accounts: one added stays out, one removed says so', (
      tester,
    ) async {
      final page = _Page(tester)
        ..accounts = claudeAccounts([
          ('id-on', 'Personal', 12),
          ('id-gone', 'Old', 5),
          ('id-to', 'Work', 37),
        ])
        ..on = 'id-on';
      await page.open(null);
      await page.accountsOf();
      final at = tester.getRect(find.text('Work'));
      page.accounts = claudeAccounts([
        ('id-on', 'Personal', 12),
        ('id-new', 'New', 1),
        ('id-to', 'Work', 40),
      ]);
      await page.app.accounts.refresh();
      await frames(tester);
      expect(find.text('New'), findsNothing);
      expect(find.text('40% used'), findsOneWidget);
      expect(tester.getRect(find.text('Work')).top, at.top);
      await tester.tap(find.text('Old'));
      await frames(tester);
      await frames(tester);
      expect(find.text("Old isn't available now."), findsOneWidget);
      expect(page.conn.switches, isEmpty);
      await page.close();
    });

    testWidgets("a computer's: what its Harness OS brings waits for the next", (
      tester,
    ) async {
      final page = _Page(tester);
      await page.open(null);
      final gate = page.conn.gates['os_device'] = Completer();
      openMachineActions(
        tester.element(find.byType(TerminalPage)),
        page.app,
        'm',
      );
      await frames(tester);
      await frames(tester);
      double top(String label) => tester.getTopLeft(find.text(label)).dy;
      final unlink = top('Unlink this phone'),
          remove = top('Remove from account…');
      page.os = {
        'harnessOs': true,
        'features': ['github', 'ssh', 'sign_out'],
      };
      page.conn.gates.remove('os_device');
      gate.complete();
      await frames(tester);
      await frames(tester);
      expect(page.app.runsHarnessOs('m'), isTrue);
      expect(find.text('GitHub'), findsNothing);
      expect(find.text('Sign out…'), findsNothing);
      expect(
        (top('Unlink this phone'), top('Remove from account…')),
        (unlink, remove),
      );
      Navigator.of(tester.element(find.text('Remove from account…'))).pop();
      await frames(tester);
      await frames(tester);
      openMachineActions(
        tester.element(find.byType(TerminalPage)),
        page.app,
        'm',
      );
      await frames(tester);
      await frames(tester);
      expect(find.text('GitHub'), findsOneWidget);
      await page.close();
    });

    testWidgets(
      'its computer is asked once the agent is listed, again as it connects, and no more once the page is gone',
      (tester) async {
        final page = _Page(tester)
          ..accounts = two
          ..on = 'id-to';
        int asked() => [
          for (final (type, _) in page.conn.asked)
            if (type == 'accounts_list') type,
        ].length;
        await page.open(null, listed: false);
        expect(asked(), 0);
        await page.frame(null);
        expect(asked(), 1);
        page.app.accounts.machineConnected('m');
        await frames(tester);
        expect(asked(), 2);
        await tester.pumpWidget(const SizedBox());
        page.app.accounts.machineConnected('m');
        await frames(tester);
        expect(asked(), 2);
        await page.close();
      },
    );

    testWidgets('signed out, nothing of the accounts is known', (tester) async {
      final page = _Page(tester)
        ..accounts = two
        ..on = 'id-to';
      await page.open(null);
      page.app.accounts.reset();
      final gate = page.conn.gates['accounts_list'] = Completer();
      await page.menu();
      expect(find.text('Account'), findsOneWidget);
      expect(find.textContaining('% used'), findsNothing);
      gate.complete();
      await page.close();
    });

    testWidgets('nor at the largest text, whatever its account is called', (
      tester,
    ) async {
      const name = 'The research team’s shared account';
      final page = _Page(tester)
        ..accounts = claudeAccounts([
          ('id-from', 'Personal', 12),
          ('id-to', name, 37),
        ])
        ..on = 'id-to';
      await page.open(
        null,
        phone: (size: const Size(320, 568), top: 20, bottom: 0, keyboard: 253),
        scale: 3.2,
      );
      final gate = page.conn.gates['accounts_list'] = Completer();
      await page.menu();
      final before = rowsOf(tester);
      expect(before, contains('Account'));
      page.conn.gates.remove('accounts_list');
      gate.complete();
      await frames(tester);
      await frames(tester);
      expect(find.text('$name · 37% used'), findsOneWidget);
      expect(rowsOf(tester), before);
      expect(tester.takeException(), isNull);
      await page.close();
    });

    testWidgets('nor at the largest text, not read yet, with one account', (
      tester,
    ) async {
      final page = _Page(tester)
        ..accounts = claudeAccounts([('id-to', 'Work', 37)])
        ..on = 'id-to';
      final gate = page.conn.gates['accounts_list'] = Completer();
      await page.open(
        null,
        phone: (size: const Size(320, 568), top: 20, bottom: 0, keyboard: 253),
        scale: 3.2,
      );
      await page.menu();
      final before = rowsOf(tester);
      expect(before, contains('Account'));
      page.conn.gates.remove('accounts_list');
      gate.complete();
      await frames(tester);
      await frames(tester);
      expect(find.text('System default · 37% used'), findsOneWidget);
      expect(rowsOf(tester), before);
      expect(tester.takeException(), isNull);
      await page.close();
    });
  });

  // A plan with no week says which window its figure is, as Accounts does (#6267).
  testWidgets("the agent's menu says Session for a plan with no week", (
    tester,
  ) async {
    final page = _Page(tester)
      ..accounts = claudeAccounts([
        ('id-from', 'Personal', 12),
        ('id-to', 'Work', 9),
      ], window: 'five_hour')
      ..on = 'id-to';
    await page.open(null);
    await page.menu();
    expect(find.text('Work · Session 9% used'), findsOneWidget);
    await page.close();
  });

  // While its account is Limited, by a spent 5-hour window or by an agent stopped there, the row says Limited and no
  // figure: a low week's figure beside a stopped account reads as room to run. Still one line, never a reset (#6267).
  testWidgets("the agent's menu says Limited while its account is", (
    tester,
  ) async {
    final now = DateTime.now();
    Json work({DateTime? limitedUntil, double session = 40}) => {
      'engines': [
        {
          'engine': 'claude',
          'accounts': [
            accountJson(
              'id-from',
              name: 'Personal',
              usage: [windowJson(12, at: now)],
            ),
            accountJson(
              'id-to',
              number: 1,
              name: 'Work',
              limitedUntil: limitedUntil,
              usage: [
                windowJson(
                  session,
                  at: now,
                  window: 'five_hour',
                  resetsAt: now.add(const Duration(minutes: 21)),
                ),
                windowJson(
                  8,
                  at: now,
                  resetsAt: now.add(const Duration(days: 3, hours: 9)),
                ),
              ],
            ),
          ],
          'newAgents': 'id-from',
        },
      ],
    };
    for (final (accounts, shown) in [
      (work(session: 100), 'Work · Limited'),
      (work(limitedUntil: now.add(const Duration(hours: 2))), 'Work · Limited'),
      (work(), 'Work · 8% used'),
    ]) {
      final page = _Page(tester)
        ..accounts = accounts
        ..on = 'id-to';
      await page.open(null);
      await page.menu();
      expect(find.text(shown), findsOneWidget);
      await page.close();
    }
  });

  group("from the agent's menu, it goes on with another account (#5897)", () {
    /// Claude Code's accounts on its computer: Personal, which it runs on, and Work; Spare is signed out, Busy at its limit,
    /// Key an API key's, and Twin Personal's own login in a second folder: another account, which takes it (#5907).
    /// [own]: how Personal is signed in.
    Json claudeAccounts({String own = 'in'}) => {
      'engines': [
        {
          'engine': 'claude',
          'accounts': [
            accountJson(
              'id-from',
              name: 'Personal',
              state: own,
              usage: [windowJson(12, at: DateTime.now())],
            ),
            accountJson(
              'id-to',
              number: 1,
              name: 'Work',
              usage: [windowJson(37, at: DateTime.now())],
            ),
            accountJson('id-out', number: 2, name: 'Spare', state: 'out'),
            accountJson(
              'id-busy',
              number: 3,
              name: 'Busy',
              limitedUntil: DateTime.now().add(const Duration(hours: 2)),
            ),
            accountJson('id-key', number: 4, name: 'Key', state: 'apiKey'),
            accountJson('id-twin', key: 'key-id-from', number: 5, name: 'Twin'),
            // Its 5-hour window spent, before any agent stopped at it (#6267).
            accountJson(
              'id-spent',
              number: 6,
              name: 'Spent',
              usage: [
                windowJson(
                  100,
                  at: DateTime.now(),
                  resetsAt: DateTime.now().add(const Duration(hours: 2)),
                  window: 'five_hour',
                ),
              ],
            ),
          ],
          'newAgents': 'id-from',
        },
      ],
    };

    _Page onPersonal(WidgetTester tester) => _Page(tester)
      ..accounts = claudeAccounts()
      ..on = 'id-from';

    testWidgets(
      'Account lists the accounts of its engine there: the one it is on, and why it goes to none of some',
      (tester) async {
        final page = onPersonal(tester);
        await page.open(null);
        await page.accountsOf();
        expect(find.text('Claude Code · studio'), findsOneWidget);
        expect(find.text('System default · Personal'), findsOneWidget);
        expect(find.text('In use'), findsOneWidget);
        expect(find.text('Work'), findsOneWidget);
        expect(find.text('37% used'), findsOneWidget);
        expect(find.text('Sign in to see usage'), findsOneWidget);
        expect(find.textContaining('Limited'), findsNWidgets(2));
        expect(find.text('Uses an API key'), findsOneWidget);
        // None of those takes it, nor the one it is on: a tap asks nothing and leaves the list open.
        for (final name in [
          'System default · Personal',
          'Spare',
          'Busy',
          'Key',
        ]) {
          await tester.tap(find.text(name));
          await frames(tester);
          expect(find.text('Work'), findsOneWidget, reason: name);
        }
        expect(page.sent, isEmpty);
        // Spent by its reading, it says Limited and still takes it: a reading is no refusal, and its computer answers.
        // Only an agent stopped there, as on Busy, keeps it off (#6267).
        await tester.tap(find.text('Spent'));
        await frames(tester);
        expect(page.conn.switches, [
          {'agentId': 'b', 'to': 'id-spent'},
        ]);
        await page.close();
      },
    );

    testWidgets(
      "on an added account with System default's login, it goes to System default, and so leaves the added one (#5907)",
      (tester) async {
        final page = _Page(tester)
          ..accounts = claudeAccounts()
          ..on = 'id-twin';
        await page.open(null);
        await page.accountsOf();
        await tester.tap(find.text('System default · Personal'));
        await frames(tester);
        expect(page.sent, [
          {'agentId': 'b', 'to': 'id-from'},
        ]);
        await page.close();
      },
    );

    testWidgets('on an API key, it goes to no account', (tester) async {
      final page = _Page(tester)
        ..accounts = claudeAccounts(own: 'apiKey')
        ..on = 'id-from';
      await page.open(null);
      await page.accountsOf();
      expect(find.text('In use'), findsOneWidget);
      await tester.tap(find.text('Work'));
      await frames(tester);
      expect(find.text('Work'), findsOneWidget);
      expect(page.conn.switches, isEmpty);
      await page.close();
    });

    testWidgets(
      'a tap on another switches it there, asked once, and its card follows the switch',
      (tester) async {
        final page = onPersonal(tester);
        final gate = page.conn.gates['accounts_switch'] = Completer();
        await page.open(null);
        await page.accountsOf();
        await tester.tap(find.text('Work'));
        await frames(tester);
        expect(find.text('37% used'), findsNothing);
        expect(page.conn.switches, [
          {'agentId': 'b', 'to': 'id-to'},
        ]);
        // Again before its computer answered: nothing more.
        await page.accountsOf();
        await tester.tap(find.text('Work'));
        await frames(tester);
        expect(page.conn.switches, hasLength(1));
        gate.complete();
        await frames(tester);
        expect(page.sent, hasLength(1));
        expect(find.byType(SnackBar), findsNothing);
        // A working agent's switch waits for its turn, and can be made now or cancelled.
        await page.frame({'show': 'waiting', 'from': 'id-from', 'to': 'id-to'});
        expect(page.button('Now'), findsOneWidget);
        expect(page.button('Cancel'), findsOneWidget);
        await page.tap('Now');
        expect(page.sent.last, {
          'agentId': 'b',
          'action': 'now',
          'mayEnd': 0,
          'stopsWork': true,
        });
        await page.close();
      },
    );

    testWidgets(
      'it opens on what the menu read, and asks nothing more: a tap at once switches',
      (tester) async {
        final page = onPersonal(tester);
        await page.open(null);
        await page.menu();
        final asked = page.conn.asked.length;
        // Its computer is slow by now.
        final gate = page.conn.gates['accounts_list'] = Completer();
        await tester.tap(find.text('Account'));
        await frames(tester);
        expect(find.text('In use'), findsOneWidget);
        await tester.tap(find.text('Work'));
        await frames(tester);
        expect(
          [for (final (type, _) in page.conn.asked.skip(asked)) type],
          ['accounts_switch'],
        );
        expect(page.conn.switches, [
          {'agentId': 'b', 'to': 'id-to'},
        ]);
        gate.complete();
        await page.close();
      },
    );

    testWidgets(
      'asked again before its computer answered, the answer is told once',
      (tester) async {
        final page = onPersonal(tester)
          ..answer = const {
            'error': 'REFUSED',
            'why': 'commands',
            'commands': 2,
          };
        final gate = page.conn.gates['accounts_switch'] = Completer();
        await page.open(null);
        for (var i = 0; i < 2; i++) {
          await page.accountsOf();
          await tester.tap(find.text('Work'));
          await frames(tester);
        }
        gate.complete();
        await frames(tester);
        expect(page.conn.switches, hasLength(1));
        expect(find.text('2 background commands will stop.'), findsOneWidget);
        await page.close();
      },
    );

    testWidgets(
      'where its background commands would stop, it asks first, and Switch anyway lets them',
      (tester) async {
        final page = onPersonal(tester)
          ..answer = const {
            'error': 'REFUSED',
            'why': 'commands',
            'commands': 2,
          };
        await page.open(null);
        await page.accountsOf();
        await tester.tap(find.text('Work'));
        await frames(tester);
        expect(find.text('2 background commands will stop.'), findsOneWidget);
        await tester.tap(find.text('Cancel'));
        await frames(tester);
        expect(page.sent, hasLength(1));
        await page.accountsOf();
        await tester.tap(find.text('Work'));
        await frames(tester);
        page.answer = const {'ok': true};
        await tester.tap(find.text('Switch anyway'));
        await frames(tester);
        expect(page.sent.last, {'agentId': 'b', 'to': 'id-to', 'mayEnd': 2});
        expect(page.sent, hasLength(3));
        expect(find.byType(SnackBar), findsNothing);
        await page.close();
      },
    );

    for (final (answer, line) in <(Json, String?)>[
      ({'error': 'REFUSED', 'why': 'draft'}, 'Send or clear your text first'),
      (
        {'error': 'REFUSED', 'why': 'two_panes'},
        'This conversation is open somewhere else. Close it first.',
      ),
      (
        {'error': 'REFUSED', 'why': 'other_copy'},
        'Work already has another copy of this conversation',
      ),
      ({'error': 'NO_ACCOUNTS'}, "Couldn't switch the account. Try again."),
      ({'error': 'UNSUPPORTED'}, 'Update Harness on studio.'),
      // It is there already, goes there already, or its computer went: its frames tell.
      ({'error': 'ALREADY_ON'}, null),
      ({'error': 'ALREADY'}, null),
      ({'error': 'UNREACHABLE'}, null),
    ]) {
      testWidgets(
        'answered ${answer['why'] ?? answer['error']}, it says ${line ?? 'nothing'}',
        (tester) async {
          final page = onPersonal(tester)..answer = answer;
          await page.open(null);
          await page.accountsOf();
          await tester.tap(find.text('Work'));
          await frames(tester);
          if (line == null) {
            expect(find.byType(SnackBar), findsNothing);
          } else {
            expect(find.text(line), findsOneWidget);
          }
          expect(page.sent, hasLength(1));
          await page.close();
        },
      );
    }

    // As before #5900 where its computer doesn't say they switch (#5982): Settings ▸ Accounts, and nothing is sent.
    testWidgets(
      "a Codex agent's Account opens Settings ▸ Accounts where its computer doesn't say they switch",
      (tester) async {
        final page = _Page(tester, engine: 'codex')
          ..accounts = _codexAccounts(says: false)
          ..on = 'id-from';
        await page.open(null);
        await page.accountsOf();
        expect(find.byType(AccountsPage), findsOneWidget);
        expect(_opensOn(tester), (machineId: 'm', accountId: 'id-from'));
        expect(page.sent, isEmpty);
        await page.close();
      },
    );

    testWidgets(
      "a Codex agent's Account lists its accounts, and a tap switches it",
      (tester) async {
        final page = _Page(tester, engine: 'codex')
          ..accounts = _codexAccounts()
          ..on = 'id-from';
        await page.open(null);
        await page.accountsOf();
        expect(find.byType(AccountsPage), findsNothing);
        expect(find.text('Codex · studio'), findsOneWidget);
        expect(find.text('In use'), findsOneWidget);
        await tester.tap(find.text('Work'));
        await frames(tester);
        expect(page.sent, [
          {'agentId': 'b', 'to': 'id-to'},
        ]);
        await page.close();
      },
    );
  });

  testWidgets(
    "the agent's account row fits a narrow phone at twice the text: the name and what is used, cut short",
    (tester) async {
      const name = 'The research team’s shared account';
      final page = _Page(tester)
        ..accounts = claudeAccounts([
          ('id-from', 'Personal', 12),
          ('id-to', name, 37),
        ], resetsAt: DateTime.now().add(const Duration(hours: 2, minutes: 10)))
        ..on = 'id-to';
      await page.open(
        null,
        phone: (size: const Size(320, 568), top: 20, bottom: 0, keyboard: 253),
        scale: 2,
      );
      await page.menu();
      expect(tester.takeException(), isNull);
      expect(find.text('Account'), findsOneWidget);
      // Never the reset: what is used now is all a glance needs.
      final value = tester.widget<Text>(find.text('$name · 37% used'));
      expect(value.overflow, TextOverflow.ellipsis);
      expect(
        tester
            .renderObject<RenderParagraph>(find.text('$name · 37% used'))
            .didExceedMaxLines,
        isTrue,
      );
      await page.close();
    },
  );

  testWidgets(
    "the agent's menu leaves its account empty where its computer doesn't say which, a door to them all (#6277)",
    (tester) async {
      for (final answer in const <Json>[
        {'error': 'NOT_KNOWN_YET'},
        {'error': 'UNREACHABLE'},
        // An older Harness answers with its list.
        {'engines': <Object>[]},
      ]) {
        final page = _Page(tester)
          ..accounts = claudeAccounts([
            ('id-from', 'Personal', 12),
            ('id-to', 'Work', 37),
          ])
          ..onAnswer = answer;
        await page.open(null);
        await page.menu();
        expect(page.askedOn, 1, reason: '$answer');
        expect(find.textContaining('Work'), findsNothing, reason: '$answer');
        await tester.tap(find.text('Account'));
        await frames(tester);
        await frames(tester);
        expect(find.byType(AccountsPage), findsOneWidget, reason: '$answer');
        await page.close();
      }
    },
  );

  // Its folder was System default as Harness started, and is no account since (#6416).
  group('an agent whose folder is no account now', () {
    final two = claudeAccounts([
      ('id-from', 'Personal', 12),
      ('id-to', 'Work', 37),
    ]);

    for (final (name, accounts, title, to) in [
      ('another account', two, 'Work', 'id-to'),
      ('System default', two, 'System default · Personal', 'id-from'),
      (
        'the only account',
        claudeAccounts([('id-from', 'Personal', 12)]),
        'System default · Personal',
        'id-from',
      ),
    ]) {
      testWidgets('one that can leave it is switched to $name', (tester) async {
        final page = _Page(tester)
          ..accounts = accounts
          ..onAnswer = const {'agentId': 'b', 'account': null, 'leaves': true};
        await page.open(null);
        await page.accountsOf();
        expect(find.byType(AccountsPage), findsNothing);
        expect(find.text('In use'), findsNothing);
        await tester.tap(find.text(title));
        await frames(tester);
        expect(page.sent, [
          {'agentId': 'b', 'to': to},
        ]);
        expect(find.byType(SnackBar), findsNothing);
        await page.close();
      });
    }

    const unknown = "Can't tell which account this agent is on.";
    for (final (what, answer, line) in <(String, Json, String?)>[
      (
        "one that can't leave it",
        {'agentId': 'b', 'account': null, 'leaves': false},
        unknown,
      ),
      ('one of an older Harness', {'agentId': 'b', 'account': null}, unknown),
      ('one not known yet', {'error': 'NOT_KNOWN_YET'}, null),
    ]) {
      testWidgets('$what: all accounts, and ${line ?? 'nothing said'}', (
        tester,
      ) async {
        final page = _Page(tester)
          ..accounts = two
          ..onAnswer = answer;
        await page.open(null);
        await page.accountsOf();
        expect(find.byType(AccountsPage), findsOneWidget);
        expect(
          find.byType(SnackBar),
          line == null ? findsNothing : findsOneWidget,
        );
        if (line != null) expect(find.text(line), findsOneWidget);
        expect(page.sent, isEmpty);
        await page.close();
      });
    }

    testWidgets("nothing is said where Codex agents don't switch", (
      tester,
    ) async {
      final page = _Page(tester, engine: 'codex')
        ..accounts = _codexAccounts(says: false)
        ..onAnswer = const {'agentId': 'b', 'account': null};
      await page.open(null);
      await page.accountsOf();
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(find.byType(SnackBar), findsNothing);
      await page.close();
    });
  });

  testWidgets(
    "the agent's menu says no account of someone else's agent, nor asks for it",
    (tester) async {
      final page =
          _Page(
              tester,
              machine: const Machine(
                machineId: 'm',
                authMode: MachineAuthMode.remote,
                name: 'studio',
                shared: true,
              ),
            )
            ..accounts = claudeAccounts([
              ('id-from', 'Personal', 12),
              ('id-to', 'Work', 37),
            ])
            ..on = 'id-to';
      await page.open(null);
      await page.menu();
      expect(find.textContaining('Work'), findsNothing);
      expect([
        for (final each in page.conn.payloads['accounts_list'] ?? const [])
          each['agentId'],
      ], isNot(contains('b')));
      await page.close();
    },
  );

  testWidgets('it can be read and tapped on every phone, at every text size', (
    tester,
  ) async {
    for (final phone in [smallPhone, largePhone]) {
      for (final scale in textScales) {
        for (final where in ['page', 'keyboard', 'chat']) {
          await chatViewStore.setShowsChat('m', 'b', where == 'chat');
          final page = _Page(tester)
            ..choices = namedChoice(
              from: 'The long name of a personal account',
              to: 'Another long name of a work account',
            );
          await page.open(
            {...choiceState, 'resetsAt': _resetsAt(), 'commands': 3},
            phone: phone,
            scale: scale,
          );
          if (where == 'keyboard') {
            raiseKeyboard(tester);
            await frames(tester);
          }
          final at = '$where ${phone.size} $scale';
          expect(tester.takeException(), isNull, reason: at);
          expect(find.byKey(_card), findsOneWidget, reason: at);
          final screen = Offset.zero & phone.size;
          final card = tester.getRect(find.byKey(_card));
          expect(screen.contains(card.topLeft), isTrue, reason: at);
          expect(
            find.byType(VoiceMicButton),
            where == 'page' ? findsOneWidget : findsNothing,
            reason: at,
          );
          final input = switch (where) {
            'keyboard' => find.byType(TerminalInputDock),
            'chat' => find.byType(ChatComposer),
            _ => find.byType(VoiceMicButton),
          };
          expect(
            // Less the space under its last button.
            card.bottom - 6,
            lessThanOrEqualTo(tester.getRect(input).top),
            reason: at,
          );
          for (final label in [
            'Switch to Another long name of a work account',
            'Not now',
          ]) {
            final target = find.ancestor(
              of: page.button(label),
              matching: find.byWidgetPredicate(
                (each) => each is Semantics && each.properties.button == true,
              ),
            );
            expect(
              tester.getSize(target.first).height,
              greaterThanOrEqualTo(44),
              reason: at,
            );
          }
          await tester.ensureVisible(page.button('Not now'));
          await frames(tester);
          await page.tap('Not now');
          expect(page.sent, hasLength(1), reason: at);
          lowerKeyboard(tester);
          await page.close();
          resetKeyboardSession();
        }
      }
    }
    await chatViewStore.setShowsChat('m', 'b', false);
  });

  testWidgets("in a light app it is on the chat's ground over a chat, on the "
      "terminal's over the terminal, whatever scheme that has", (tester) async {
    // A white ground, which no palette of the app has.
    terminalThemeStore.value = TerminalThemeChoice.light;
    addTearDown(() => terminalThemeStore.value = TerminalThemeChoice.fallback);
    final page = _Page(tester);
    await page.open(choiceState);
    await tester.pumpWidget(
      lookApp(
        lookStore(themeLight),
        TerminalLook(
          child: TerminalPage(
            notifier: page.app,
            machineId: 'm',
            agentId: 'b',
            voice: edgeVoice().voice,
          ),
        ),
      ),
    );
    for (final chat in [true, false]) {
      await chatViewStore.setShowsChat('m', 'b', chat);
      await frames(tester);
      expect(
        tester.widget<ColoredBox>(find.byKey(_card)).color,
        (chat ? HarnessPalette.paper : HarnessPalette.graphite).background,
      );
    }
    await page.close();
  });

  testWidgets("the agent's rows say the line, until it was answered", (
    tester,
  ) async {
    setPhone(tester, largePhone);
    final page = _Page(tester);
    await page.frame(choiceState);
    await page.app.limitMenu();
    await tester.pumpWidget(
      phoneApp(AgentsPage(notifier: page.app, machineId: 'm')),
    );
    await frames(tester);
    expect(find.text('Personal hit its limit'), findsOneWidget);

    final search = PhoneSearchController(notifier: page.app, modes: false);
    addTearDown(search.dispose);
    await tester.pumpWidget(
      phoneApp(
        Scaffold(
          body: PhoneSearchResults(notifier: page.app, controller: search),
        ),
      ),
    );
    search.setQuery('b');
    await frames(tester);
    expect(
      find.textContaining('Personal hit its limit', findRichText: true),
      findsOneWidget,
    );
    expect(
      find.textContaining('needs you', findRichText: true),
      findsOneWidget,
    );
    await page.app.questionClosed('menu');
    await page.frame(null);
    expect(
      find.textContaining('hit its limit', findRichText: true),
      findsNothing,
    );
    expect(find.textContaining('needs you', findRichText: true), findsNothing);
    await page.close();
  });

  testWidgets("at a limit, Sign in opens that computer's accounts", (
    tester,
  ) async {
    final page = _Page(tester)
      ..accounts = claudeAccounts([
        for (var i = 0; i < 12; i++) ('id-$i', 'Account $i', 10),
      ]);
    await page.open({...choiceState, 'why': 'signed_out'}, phone: smallPhone);
    expect(
      page.shown,
      'Personal hit its limit · Sign in to Work on studio | Sign in | Not now',
    );
    // Another of the person's computers, with as many accounts, is listed over the agent's.
    final app = page.app, own = app.machineStates.remove('m')!;
    const other = Machine(
      machineId: 'a',
      authMode: MachineAuthMode.remote,
      name: 'Air',
    );
    app.machines = [other, own.machine];
    app.machineStates
      ..['a'] = (MachineState(other)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected)
      ..['m'] = own;

    await page.tap('Sign in');
    await frames(tester);
    expect(find.byType(AccountsPage), findsOneWidget);
    final heading = find.descendant(
      of: find.byKey(const ValueKey('accounts-m')),
      matching: find.text('studio'),
    );
    expect(heading.hitTestable(), findsOneWidget);
    expect(
      tester.getTopLeft(heading).dy,
      inInclusiveRange(0, smallPhone.size.height / 2),
    );
    expect(find.text('Air').hitTestable(), findsNothing);
    // Its account is on that computer: nothing is begun for it.
    expect(page.added, 0);
    expect(page.conn.payloads['engine_sign_in'], isNull);
    expect(page.sent, isEmpty);
    await page.close();
  });

  /// The agent's offer at its limit of an account only another computer has: its choices name it, without an id.
  const offersTeam = <String, dynamic>{
    'show': 'choice',
    'stop': 'stop-1',
    'why': 'signed_out',
    'from': 'id-from',
  };

  /// Claude Code's accounts on the agent's computer: Personal, and Team where [team], signed in on another computer only.
  Json teamElsewhere({bool team = true}) => {
    'engines': [
      {
        'engine': 'claude',
        'accounts': [accountJson('id-from', name: 'Personal')],
        'newAgents': 'id-from',
        'notHere': [
          if (team)
            {
              'key': 'team',
              'number': 3,
              'name': 'Team',
              'computers': ['n'],
            },
        ],
      },
    ],
  };

  final teamSheet = find.text('Sign in to Team · studio');

  testWidgets(
    'at a limit, the account of another computer is signed in to from the card',
    (tester) async {
      final page = _Page(tester)
        ..accounts = teamElsewhere()
        ..choices = namedChoice(to: 'Team');
      await page.open(offersTeam);
      expect(page.shown, endsWith('| Sign in | Not now'));
      await page.tap('Sign in');
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(teamSheet, findsOneWidget);
      expect(page.added, 1);
      expect(page.conn.payloads['engine_sign_in'], [
        {'operationId': isA<String>(), 'account': isA<String>(), 'start': true},
      ]);
      expect(page.sent, isEmpty);
      await page.close();
    },
  );

  group('it begins once a list has it, and not after the person touched the '
      'page', () {
    /// An agent at its limit offered Team, on a computer whose list was read before it was told of Team.
    Future<_Page> offeredTeam(WidgetTester tester) async {
      final page = _Page(tester)
        ..accounts = teamElsewhere(team: false)
        ..choices = namedChoice(to: 'Team');
      await page.open(offersTeam);
      page.app.accounts.open();
      await frames(tester);
      page.app.accounts.close();
      expect(page.app.accounts.of('m'), isNotEmpty);
      return page;
    }

    Future<void> told(_Page page) async {
      page.accounts = teamElsewhere();
      await page.app.accounts.refresh();
      await frames(page.tester);
    }

    testWidgets('begins there, as that list is read again', (tester) async {
      final page = await offeredTeam(tester);
      page.accounts = teamElsewhere();
      await page.tap('Sign in');
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(teamSheet, findsOneWidget);
      expect(page.added, 1);
      await page.close();
    });

    testWidgets('a list from before, still on its way, holds nothing up', (
      tester,
    ) async {
      final page = await offeredTeam(tester);
      final held = page.conn.held = Completer<void>();
      // Pulled down: a list read inside the minute is not read again as the page opens.
      page.app.accounts.open();
      unawaited(page.app.accounts.refresh());
      page.app.accounts.close();
      page.accounts = teamElsewhere();
      await page.tap('Sign in');
      await frames(tester);
      expect(teamSheet, findsOneWidget);

      held.complete();
      await frames(tester);
      expect(teamSheet, findsOneWidget);
      expect(page.added, 1);
      await page.close();
    });

    testWidgets('waits while the list comes without it, and begins once', (
      tester,
    ) async {
      final page = await offeredTeam(tester);
      await page.tap('Sign in');
      await frames(tester);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(teamSheet, findsNothing);
      expect(page.added, 0);

      await told(page);
      expect(teamSheet, findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await frames(tester);
      await told(page);
      expect(find.byType(AccountsPage), findsOneWidget);
      expect(teamSheet, findsNothing);
      expect(page.added, 1);

      // Asked for again from the card, it is in a new folder: the computer takes the one that was left away.
      Navigator.of(tester.element(find.byType(AccountsPage))).pop();
      await frames(tester);
      await page.tap('Sign in');
      await frames(tester);
      expect(teamSheet, findsOneWidget);
      expect(page.added, 2);
      final made = page.conn.payloads['accounts_add']!;
      expect(made.first['creationId'], isNot(made.last['creationId']));
      await page.close();
    });

    for (final (what, act) in <(String, Future<void> Function(_Page))>[
      (
        'touched the page',
        (page) async {
          await page.tester.tap(find.text('studio'));
          await frames(page.tester);
        },
      ),
      (
        'scrolled it',
        (page) async {
          await page.tester.drag(find.text('studio'), const Offset(0, -40));
          await frames(page.tester);
        },
      ),
      // Its page is there still, on its way out.
      (
        'left it',
        (page) async {
          Navigator.of(page.tester.element(find.byType(AccountsPage))).pop();
          await page.tester.pump();
        },
      ),
      ('went on past the limit', (page) => page.frame(null)),
    ]) {
      testWidgets('begins nothing once the person $what', (tester) async {
        final page = await offeredTeam(tester);
        await page.tap('Sign in');
        await frames(tester);
        await act(page);
        await told(page);
        expect(teamSheet, findsNothing);
        expect(page.added, 0);
        await page.close();
      });
    }
  });
}
