/// An agent at its usage limit, answered from the phone (#5661): the line and its buttons on its page and in the lists,
/// tapped as a person does.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';

import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agents_page.dart';
import 'package:harness_mobile/phone/phone_search_controller.dart';
import 'package:harness_mobile/phone/phone_search_results.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'account_fixture.dart';
import 'phone_edge/edge_fixture.dart';
import 'voice_fakes.dart';

const _card = ValueKey('account-choice');

/// Today at 3:45 in the afternoon, or tomorrow once that has passed: within a day either way.
int _resetsAt() {
  final now = DateTime.now();
  var at = DateTime(now.year, now.month, now.day, 15, 45);
  if (!at.isAfter(now)) at = DateTime(now.year, now.month, now.day + 1, 15, 45);
  return at.millisecondsSinceEpoch;
}

/// What its computer refuses a switch with: an answer, with more than its code.
class _Refusal extends WsRequestFailure {
  _Refusal(this.answer)
    : super(responseType: 'accounts_switch_result', code: '${answer['error']}');
  final Json answer;

  @override
  Json get payload => answer;
}

/// The page of agent `b`, on a phone.
class _Page {
  _Page(this.tester, {this.engine = 'claude', Machine? machine}) {
    conn = EdgeConn(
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
  late final EdgeConn conn;
  late final AppNotifier app;
  Json choices = namedChoice();
  Json answer = const {'ok': true};

  /// What its computer last said of its account.
  Json? said;

  List<Json> get sent => conn.payloads['accounts_switch'] ?? const [];

  Future<void> frame(Json? state) async {
    said = state;
    await app.accountFrame(state, engine: engine);
    await frames(tester);
  }

  Future<void> open(
    Json? state, {
    Phone phone = largePhone,
    double scale = 1,
  }) async {
    setPhone(tester, phone);
    await liveTerminal(app, 'b');
    await app.accountFrame(state, engine: engine);
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'b',
          voice: edgeVoice().voice,
        ),
        textScale: scale,
      ),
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

  Finder button(String label) =>
      find.descendant(of: find.byKey(_card), matching: find.text(label));

  Future<void> tap(String label) async {
    await tester.tap(button(label));
    await frames(tester);
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 45));
  }
}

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
    expect(page.shown, 'Switches to Work when this turn ends | Now | Cancel');
    await page.tap('Cancel');
    expect(page.sent.last, {'agentId': 'b', 'action': 'cancel'});
    await page.frame({...choiceState, 'show': 'moving'});
    expect(page.shown, 'Switching to Work…');
    await page.frame({...choiceState, 'show': 'moved'});
    expect(page.shown, 'Switched from Personal to Work · same conversation');
    await page.frame(null);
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
      expect(page.shown, 'Switches to Work when this turn ends | Now | Cancel');
      final typed = page.conn.frames.length;
      // The press is the consent: nothing asks again.
      await page.tap('Now');
      expect(find.byType(Dialog), findsNothing);
      expect(page.sent, [
        {'agentId': 'b', 'action': 'now', 'mayEnd': 0},
      ]);
      await page.frame({...choiceState, 'show': 'moving'});
      expect(page.shown, 'Switching to Work…');
      await page.frame({...choiceState, 'show': 'moved', 'stoppedTurn': true});
      expect(page.shown, 'On Work · stopped its turn to switch');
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
    "Now where its commands can't be counted says it stops them, and sends none",
    (tester) async {
      final page = _Page(tester);
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting', 'uncounted': true});
      expect(page.shown, endsWith('| Now · stops its commands | Cancel'));
      await page.tap('Now · stops its commands');
      expect(page.sent.single, {'agentId': 'b', 'action': 'now', 'mayEnd': 0});
      await page.close();
    },
  );

  testWidgets(
    'Now names the background commands it stops, and says what outlived it',
    (tester) async {
      final page = _Page(tester);
      await page.open(choiceState);
      await page.frame({...choiceState, 'show': 'waiting', 'commands': 1});
      expect(page.shown, endsWith('| Now · stops 1 command | Cancel'));
      await page.frame({...choiceState, 'show': 'waiting', 'commands': 2});
      await page.tap('Now · stops 2 commands');
      expect(page.sent.single, {'agentId': 'b', 'action': 'now', 'mayEnd': 2});
      await page.frame({
        ...choiceState,
        'show': 'moved',
        'stoppedTurn': true,
        'commands': 2,
        'survivors': 2,
      });
      expect(
        page.shown,
        "On Work · stopped its turn to switch · 2 commands didn't stop",
      );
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
      "Couldn't switch the account. Try again. | Now | Cancel",
    );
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
        {...choiceState, 'why': 'signed_out'},
        'Personal hit its limit · Sign in to Work on studio',
      ),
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

  testWidgets('a Codex agent is offered no switch', (tester) async {
    final page = _Page(tester, engine: 'codex');
    await page.open(choiceState);
    expect(page.shown, 'Personal hit its limit | Not now');
    await page.tap('Not now');
    expect(page.sent.single['action'], 'dismiss');
    await page.close();
  });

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

  testWidgets("someone else's computer: Switched accounts, and no button", (
    tester,
  ) async {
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
      expect(page.shown, 'Switched accounts');
      expect(page.conn.payloads['accounts_choices'], isNull);
      await page.close();
    }
  });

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
    expect(find.textContaining('asking', findRichText: true), findsOneWidget);
    await page.app.questionClosed('menu');
    await page.frame(null);
    expect(
      find.textContaining('hit its limit', findRichText: true),
      findsNothing,
    );
    expect(find.textContaining('asking', findRichText: true), findsNothing);
    await page.close();
  });
}
