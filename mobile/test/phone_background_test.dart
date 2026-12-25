import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/machine_cache.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/notify/agent_notice.dart' show NoticeKind;
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'phone_edge/edge_fixture.dart'
    show Phone, frames, largePhone, phoneApp, setPhone;
import 'viewer_app_fixture.dart';

/// Background (#6127): an agent whose turn is over while its commands still run. Its computer sends
/// the count on the agent's frame; [phoneActivityOf] alone makes the word of it.
void main() {
  Agent agentOf(AppNotifier app, String machineId, [String id = 'a']) =>
      app.stateOf(machineId)!.agents.firstWhere((agent) => agent.id == id);

  PhoneActivity activityOf(ViewerRig rig, [String machineId = 'm']) =>
      phoneActivityOf(rig.app.stateOf(machineId)!, agentOf(rig.app, machineId));

  /// The agent's frame as its computer sends it, with [background] on it where one is given.
  Future<void> frame(
    ViewerRig rig, {
    String machineId = 'm',
    Object? background,
  }) => push(rig, machineId, 'agent_synced', {
    'agent': agentJson('a', extra: {'background': ?background}),
  });

  Future<ViewerRig> phone([List<String> machines = const ['m']]) async {
    final rig = await signedInWith({
      for (final machine in machines) machine: ['a'],
    });
    addTearDown(rig.app.dispose);
    return rig;
  }

  group('the rule', () {
    test('a count makes an idle agent Background, and an old one Idle again '
        'once it goes', () async {
      final rig = await phone();
      expect(activityOf(rig), PhoneActivity.idle);

      await frame(rig, background: {'count': 1});
      expect(activityOf(rig), PhoneActivity.background);

      await frame(rig);
      expect(activityOf(rig), PhoneActivity.idle);
    });

    test('a turn at work with a count is Working, and Background only with '
        'waits', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1, 'waits': 'yes'});
      expect(activityOf(rig), PhoneActivity.working);

      await frame(rig, background: {'count': 1, 'waits': true});
      expect(activityOf(rig), PhoneActivity.background);
    });

    test('what the mic, the chat and Stop read says a waiting agent is in its '
        'turn', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      await frame(rig, background: {'count': 1, 'waits': true});
      await push(rig, 'm', 'turn_heartbeat', {'agentId': 'a'});

      expect(activityOf(rig), PhoneActivity.background);
      expect(rig.app.agentIsProcessing('m', 'a'), isTrue);
      expect(agentIndex(rig.app).single.isWorking, isTrue);
    });

    test('a count that is no count is none', () async {
      final rig = await phone();
      for (final background in [
        {'count': 0},
        {'count': -1},
        {'count': 1.5},
        {'count': '2'},
        {'count': null},
        {'waits': true},
        <String, Object?>{},
        <Object?>[],
        '1',
        1,
      ]) {
        await frame(rig, background: background);
        expect(activityOf(rig), PhoneActivity.idle, reason: '$background');
      }
    });

    test('the count goes with the line it came over, until the list '
        'answers again', () async {
      final rig = await phone();
      await frame(rig, background: {'count': 1});
      expect(activityOf(rig), PhoneActivity.background);

      rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await settle();
      expect(agentIndex(rig.app), hasLength(1), reason: 'its row still stands');
      expect(activityOf(rig), PhoneActivity.idle);

      final list = Completer<Map<String, dynamic>>();
      rig.conn('m').answers['agents_list'] = (_) => list.future;
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      expect(activityOf(rig), PhoneActivity.idle);

      list.complete({
        'agents': [
          agentJson(
            'a',
            extra: {
              'background': {'count': 1},
            },
          ),
        ],
      });
      await settle();
      expect(activityOf(rig), PhoneActivity.background);
    });

    test('a turn that only waits is Background all along where its line is '
        'lost and back', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      await frame(rig, background: {'count': 1, 'waits': true});
      final said = <PhoneActivity>{};
      rig.app.addListener(() => said.add(activityOf(rig)));

      rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await settle();
      rig.conn('m').answers['agents_list'] = (_) => {
        'agents': [
          agentJson(
            'a',
            extra: {
              'activity': {'state': 'working'},
              'background': {'count': 1, 'waits': true},
            },
          ),
        ],
      };
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      expect(said, {PhoneActivity.background});
      expect(rig.app.agentIsProcessing('m', 'a'), isTrue);
    });

    test('back from a drop, an agent at work is not Background by the waits '
        'of before it', () async {
      final rig = await phone();
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      await frame(rig, background: {'count': 1, 'waits': true});
      expect(activityOf(rig), PhoneActivity.background);

      rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await settle();
      final list = Completer<Map<String, dynamic>>();
      rig.conn('m').answers['agents_list'] = (_) => list.future;
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      await push(rig, 'm', 'turn_heartbeat', {'agentId': 'a'});
      expect(activityOf(rig), PhoneActivity.working);

      list.complete({
        'agents': [agentJson('a')],
      });
      await settle();
      expect(activityOf(rig), PhoneActivity.working);
    });

    test('a list that says what the one before the drop said is drawn too, '
        'where the first one after it failed', () async {
      final rig = await phone();
      final answers = rig.conn('m').answers;
      Map<String, dynamic> list(Map<String, dynamic> _) => {
        'agents': [
          agentJson(
            'a',
            extra: {
              'background': {'count': 1},
            },
          ),
        ],
      };
      answers['agents_list'] = list;
      await rig.app.syncAgentsForTest('m');
      expect(activityOf(rig), PhoneActivity.background);

      rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      answers['agents_list'] = (_) => throw StateError('WS closed');
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      expect(activityOf(rig), PhoneActivity.idle);

      final drawn = <PhoneActivity>[];
      rig.app.addListener(() => drawn.add(activityOf(rig)));
      answers['agents_list'] = list;
      await rig.app.syncAgentsForTest('m');
      expect(activityOf(rig), PhoneActivity.background);
      expect(drawn, contains(PhoneActivity.background));
    });

    test('the same agent id on another computer keeps its own', () async {
      final rig = await phone(['m', 'n']);
      await frame(rig, machineId: 'n', background: {'count': 1});

      expect(activityOf(rig, 'n'), PhoneActivity.background);
      expect(activityOf(rig, 'm'), PhoneActivity.idle);
    });
  });

  test('agentsEqual sees a changed count and a changed waits', () {
    Agent agent(Object? background) =>
        Agent.fromJson(agentJson('a', extra: {'background': ?background}));
    bool same(Object? a, Object? b) =>
        AppNotifier.agentsEqual([agent(a)], [agent(b)]);

    expect(same({'count': 1}, {'count': 1}), isTrue);
    expect(same({'count': 1}, {'count': 2}), isFalse);
    expect(same({'count': 1}, {'count': 1, 'waits': true}), isFalse);
    expect(same({'count': 1}, null), isFalse);
    expect(same({'count': 0}, null), isTrue);
  });

  test('a new name keeps the count', () async {
    final rig = await phone();
    await frame(rig, background: {'count': 2, 'waits': true});
    await push(rig, 'm', 'agent_renamed', {'agentId': 'a', 'name': 'other'});

    final agent = agentOf(rig.app, 'm');
    expect(agent.name, 'other');
    expect(agent.background, const AgentBackground(2, waits: true));
  });

  test('the count is never written to the phone, from a list or a '
      'frame', () async {
    final store = MemorySnapshotStore();
    final rig = viewerApp(machineCache: MachineCache(store: store));
    addTearDown(rig.app.dispose);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [
        agentJson(
          'a',
          extra: {
            'background': {'count': 1},
          },
        ),
      ],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    await rig.app.bootstrap();
    await settle();
    expect(activityOf(rig), PhoneActivity.background);
    expect(await store.read(), contains('"id":"a"'));
    expect(await store.read(), isNot(contains('background')));

    await push(rig, 'm', 'agent_synced', {
      'agent': agentJson(
        'a',
        name: 'renamed',
        extra: {
          'background': {'count': 2},
        },
      ),
    });
    rig.app.handleAppInactive();
    await settle();
    expect(await store.read(), contains('"name":"renamed"'));
    expect(await store.read(), isNot(contains('background')));
  });

  test('a cache an older app wrote with the count is read and written back '
      'without it', () async {
    final counted = agentJson(
      'a',
      extra: {
        'background': {'count': 1},
      },
    );
    final machine = remoteMachine('m');
    final document = jsonEncode({
      'version': 1,
      'machines': [
        {
          'machineId': 'm',
          'authMode': 'remote',
          'name': 'Mac',
          'status': 'online',
          'agents': [counted],
        },
      ],
    });
    final store = MemorySnapshotStore(document);
    final launchStore = MemorySnapshotStore(document);
    final cache = MachineCache(store: store, launchStore: launchStore);
    Future<void> save() =>
        cache.save([machine], isOnline: (_) => true, launchMachineId: 'm');
    Future<void> expectNoCount() async {
      for (final written in [await store.read(), await launchStore.read()]) {
        expect(written, contains('"id":"a"'));
        expect(written, isNot(contains('background')));
      }
    }

    final launch = await cache.parseLaunch(
      document,
      machineId: 'm',
      agentId: 'a',
    );
    expect(launch!.agents.single.background, isNull);
    expect((await cache.read()).single.agents.single.background, isNull);
    await save();
    await expectNoCount();

    cache.rememberAgents('m', [counted]);
    await save();
    await expectNoCount();

    cache.rememberAgent('m', counted);
    await save();
    await expectNoCount();
    expect(counted, contains('background'), reason: "the caller's own");
  });

  group('the summary', () {
    PhoneSummary summaryOf(ViewerRig rig) =>
        phoneAgentSummary(rig.app.stateOf('m')!, agentOf(rig.app, 'm'));

    test('says Background, quietly, for an idle and for a waiting '
        'agent', () async {
      final rig = await phone();
      await frame(rig, background: {'count': 1});
      expect(summaryOf(rig), (label: 'Background', tone: PhoneTone.quiet));

      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      expect(summaryOf(rig).label, 'Working…');

      await frame(rig, background: {'count': 1, 'waits': true});
      expect(summaryOf(rig), (label: 'Background', tone: PhoneTone.quiet));

      await frame(rig);
      expect(summaryOf(rig).label, 'Working…');
      await push(rig, 'm', 'turn_ended', {'agentId': 'a'});
      expect(summaryOf(rig).label, isNot('Background'));
    });

    test('says first what says more', () async {
      final rig = await phone();
      const count = {'count': 1};
      await push(rig, 'm', 'agent_synced', {
        'agent': agentJson(
          'a',
          extra: {'background': count, 'namedState': 'Gateway is down.'},
        ),
      });
      expect(summaryOf(rig).label, 'Gateway is down.');

      await push(rig, 'm', 'agent_synced', {
        'agent': agentJson('a', terminal: false, extra: {'background': count}),
      });
      expect(summaryOf(rig).label, startsWith('terminal unavailable'));

      await frame(rig, background: count);
      await push(rig, 'm', 'commander_question', _question);
      expect(summaryOf(rig).label, 'Needs you');
    });
  });

  group('the summary after a turn that failed (#6228)', () {
    PhoneSummary summaryOf(ViewerRig rig) =>
        phoneAgentSummary(rig.app.stateOf('m')!, agentOf(rig.app, 'm'));

    Future<void> turn(
      ViewerRig rig, [
      Map<String, dynamic> end = const {},
    ]) async {
      await push(rig, 'm', 'turn_started', {'agentId': 'a'});
      expect(summaryOf(rig).label, 'Working…');
      await push(rig, 'm', 'turn_ended', {'agentId': 'a', ...end});
    }

    test('says Failed over Background and the engine\'s name, until the next '
        'turn', () async {
      final rig = await phone();
      const failed = (label: 'Failed', tone: PhoneTone.bad);
      await turn(rig, _failedEnd);
      expect(summaryOf(rig), failed);

      await frame(rig, background: {'count': 1});
      expect(summaryOf(rig), failed);

      await turn(rig);
      expect(summaryOf(rig).label, 'Background');
    });

    test('says Background after a turn the person stopped', () async {
      final rig = await phone();
      await frame(rig, background: {'count': 1});
      await turn(rig, {'aborted': true});
      expect(summaryOf(rig), (label: 'Background', tone: PhoneTone.quiet));
    });

    test('says first what says more', () async {
      final rig = await phone();
      await turn(rig, _failedEnd);
      await push(rig, 'm', 'agent_synced', {
        'agent': agentJson('a', terminal: false),
      });
      expect(summaryOf(rig).label, startsWith('terminal unavailable'));

      await push(rig, 'm', 'agent_synced', {
        'agent': agentJson('a', extra: {'namedState': 'Gateway is down.'}),
      });
      expect(summaryOf(rig).label, 'Gateway is down.');

      await frame(rig);
      await push(rig, 'm', 'commander_question', _question);
      expect(summaryOf(rig).label, 'Needs you');
    });
  });

  group('Find', () {
    /// `a`'s frame, last active four minutes ago, named for its computer.
    Future<void> row(
      WidgetTester tester,
      ViewerRig rig, {
      String machineId = 'm',
      String? name,
      Object? background,
    }) async {
      await tester.runAsync(
        () => push(rig, machineId, 'agent_synced', {
          'agent': agentJson(
            'a',
            name: name ?? 'work-$machineId',
            updatedAt: DateTime.now()
                .subtract(const Duration(minutes: 4, seconds: 10))
                .toUtc()
                .toIso8601String(),
            extra: {'background': ?background},
          ),
        }),
      );
      await tester.pump();
    }

    Future<void> event(
      WidgetTester tester,
      ViewerRig rig,
      String type,
      Map<String, dynamic> payload,
    ) async {
      await tester.runAsync(() => push(rig, 'm', type, payload));
      await tester.pump();
    }

    /// Find over a signed-in phone; what a tap opens is kept in the list returned.
    Future<List<(String, String)>> openFind(
      WidgetTester tester,
      ViewerRig rig, {
      double textScale = _asOnAPhone,
    }) async {
      final opened = <(String, String)>[];
      await tester.pumpWidget(
        PhoneShellScope(
          key: UniqueKey(),
          onMachineLinked: (_) {},
          onOpenAgent: (machineId, agentId) => opened.add((machineId, agentId)),
          child: phoneApp(
            Scaffold(
              body: TerminalSearchOverlay(
                notifier: rig.app,
                animation: const AlwaysStoppedAnimation(1),
                onClose: () {},
              ),
            ),
            textScale: textScale,
          ),
        ),
      );
      await frames(tester);
      return opened;
    }

    Future<ViewerRig> signIn(
      WidgetTester tester, [
      List<String> machines = const ['m'],
    ]) async => (await tester.runAsync(
      () => signedInWith({
        for (final machine in machines) machine: ['a'],
      }),
    ))!;

    Future<void> close(WidgetTester tester, ViewerRig rig) async {
      await tester.pumpWidget(const SizedBox());
      rig.app.dispose();
      await tester.pump(const Duration(seconds: 30));
    }

    Finder rowOf(String title) => find.byWidgetPredicate(
      (widget) => widget is FindRow && widget.title == title,
    );

    /// [text] at the end of [title]'s first line.
    Finder ends(String title, String text) =>
        find.descendant(of: rowOf(title), matching: find.text(text));

    testWidgets('says background · 4m where the agent was idle, and no word '
        'once the count goes', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      final opened = await openFind(tester, rig);
      expect(ends('work-m', '4m'), findsOneWidget);

      await row(tester, rig, background: {'count': 1});
      expect(ends('work-m', 'background · 4m'), findsOneWidget);
      // The colour of the age beside it: nothing here asks for the person.
      final said = tester.widget<Text>(ends('work-m', 'background · 4m'));
      final spans = (said.textSpan! as TextSpan).children!.cast<TextSpan>();
      expect(spans, hasLength(2));
      expect(spans.first.style!.color, spans.last.style!.color);

      await tester.tap(find.text('work-m', findRichText: true).first);
      await tester.pump();
      expect(opened, [('m', 'a')]);

      await row(tester, rig);
      expect(ends('work-m', '4m'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets('says no background while the line to its computer is '
        'away', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig, background: {'count': 1});
      await openFind(tester, rig);
      expect(ends('work-m', 'background · 4m'), findsOneWidget);

      await tester.runAsync(() async {
        rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        await settle();
      });
      await tester.pump();
      expect(ends('work-m', '4m'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets('says done until it is read, then background', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      const ref = (machineId: 'm', agentId: 'a');
      rig.app.agentNotices.unread.mark(ref, NoticeKind.done);
      await row(tester, rig, background: {'count': 1});
      await openFind(tester, rig);
      expect(ends('work-m', 'done · 4m'), findsOneWidget);

      rig.app.agentNotices.seen(ref);
      await openFind(tester, rig);
      expect(ends('work-m', 'background · 4m'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets('says needs you over background and over done', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig, background: {'count': 1});
      await openFind(tester, rig);
      await event(tester, rig, 'commander_question', _question);
      // Find keeps the order it opened with: no heading is over the row, so it says so itself.
      expect(find.widgetWithText(FindHeader, 'needs you'), findsNothing);
      expect(ends('work-m', 'needs you'), findsOneWidget);

      rig.app.agentNotices.unread.mark((
        machineId: 'm',
        agentId: 'a',
      ), NoticeKind.done);
      await openFind(tester, rig);
      // Opened again, it is under the heading that says it, with no word of its own (#6169).
      expect(find.widgetWithText(FindHeader, 'needs you'), findsOneWidget);
      for (final word in ['needs you', 'background · 4m', 'done · 4m']) {
        expect(ends('work-m', word), findsNothing, reason: word);
      }
      await close(tester, rig);
    });

    testWidgets('says failed no more once a new line lists the agent at '
        'another turn, which is then cancelled', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      await openFind(tester, rig);
      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      await event(tester, rig, 'turn_ended', {'agentId': 'a', 'error': true});
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);

      rig.conn('m').answers['agents_list'] = (_) => {
        'agents': [
          agentJson(
            'a',
            name: 'work-m',
            updatedAt: DateTime.now()
                .subtract(const Duration(minutes: 4, seconds: 10))
                .toUtc()
                .toIso8601String(),
            extra: {
              'activity': {'state': 'working'},
            },
          ),
        ],
      };
      await tester.runAsync(() async {
        rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
        await settle();
      });
      await tester.pump();
      expect(ends('work-m', 'working · 4m'), findsOneWidget);

      // A cancel says no more than that the agent rests.
      await event(tester, rig, 'agent_activity', {
        'agentId': 'a',
        'activity': {'state': 'idle'},
      });
      expect(ends('work-m', 'failed · 4m'), findsNothing);
      expect(ends('work-m', '4m'), findsOneWidget);
      await close(tester, rig);
    });

    // #6170: as the computer sends them: a failed end says `error: true`, beside `aborted` for the engines whose
    // failure is aborted too; a stopped one says `aborted` alone.
    testWidgets('says failed after a turn that ended in an error, aborted or '
        'not, until the next turn; a turn the person stopped is not failed '
        '(#6170)', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      await openFind(tester, rig);
      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      await event(tester, rig, 'turn_ended', {'agentId': 'a', 'error': true});
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      // Over background, as on its computer's page.
      await row(tester, rig, background: {'count': 1});
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      await row(tester, rig);
      // Over done: the turn's end did not go well, whatever it said.
      rig.app.agentNotices.unread.mark((
        machineId: 'm',
        agentId: 'a',
      ), NoticeKind.done);
      await openFind(tester, rig);
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      rig.app.agentNotices.seen((machineId: 'm', agentId: 'a'));

      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      expect(ends('work-m', 'working · 4m'), findsOneWidget);
      await event(tester, rig, 'turn_ended', {
        'agentId': 'a',
        'aborted': true,
        'error': true,
      });
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      await event(tester, rig, 'turn_ended', {'agentId': 'a', 'aborted': true});
      expect(ends('work-m', '4m'), findsOneWidget);
      await close(tester, rig);
    });

    // #6170: a phone that was away reads the computer's list as one that was there read the turn's end; a list
    // asked before a live turn's end does not undo it.
    testWidgets('says failed from the list\'s last turn, no more without it, '
        'and a live end since the list was asked wins (#6170)', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      Map<String, dynamic> listed({bool failed = false}) => {
        'agents': [
          agentJson(
            'a',
            name: 'work-m',
            updatedAt: DateTime.now()
                .subtract(const Duration(minutes: 4, seconds: 10))
                .toUtc()
                .toIso8601String(),
            extra: {if (failed) 'lastTurn': 'failed'},
          ),
        ],
      };
      rig.conn('m').answers['agents_list'] = (_) => listed(failed: true);
      await tester.runAsync(() => rig.app.syncAgentsForTest('m'));
      await openFind(tester, rig);
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);

      rig.conn('m').answers['agents_list'] = (_) => listed();
      await tester.runAsync(() => rig.app.syncAgentsForTest('m'));
      await openFind(tester, rig);
      expect(ends('work-m', 'failed · 4m'), findsNothing);

      // Asked, then the turn fails live before the answer: the answer is older.
      rig.conn('m').answers['agents_list'] = (_) async {
        await push(rig, 'm', 'turn_started', {'agentId': 'a'});
        await push(rig, 'm', 'turn_ended', {'agentId': 'a', 'error': true});
        return listed();
      };
      await tester.runAsync(() => rig.app.syncAgentsForTest('m'));
      await openFind(tester, rig);
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      await close(tester, rig);
    });

    // #6170: another agent's turn while the list is asked says nothing of this one's.
    testWidgets('says failed from the list over another agent\'s turn while '
        'it was asked (#6170)', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      final at = DateTime.now()
          .subtract(const Duration(minutes: 4, seconds: 10))
          .toUtc()
          .toIso8601String();
      rig.conn('m').answers['agents_list'] = (_) async {
        await push(rig, 'm', 'turn_started', {'agentId': 'b'});
        await push(rig, 'm', 'turn_ended', {'agentId': 'b'});
        return {
          'agents': [
            agentJson(
              'a',
              name: 'work-m',
              updatedAt: at,
              extra: {'lastTurn': 'failed'},
            ),
            agentJson('b', name: 'other-m', updatedAt: at),
          ],
        };
      };
      await tester.runAsync(() => rig.app.syncAgentsForTest('m'));
      await openFind(tester, rig);
      expect(ends('work-m', 'failed · 4m'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets('says working beside a command that runs along, and background '
        'for a turn that only waits', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester);
      await row(tester, rig, background: {'count': 1});
      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      await openFind(tester, rig);
      expect(ends('work-m', 'working · 4m'), findsOneWidget);

      await row(tester, rig, background: {'count': 1, 'waits': true});
      expect(ends('work-m', 'background · 4m'), findsOneWidget);
      expect(rig.app.agentIsProcessing('m', 'a'), isTrue);
      expect(agentIndex(rig.app).single.isWorking, isTrue);
      await close(tester, rig);
    });

    testWidgets('an agent on another computer reads the same', (tester) async {
      setPhone(tester, largePhone);
      final rig = await signIn(tester, ['m', 'n']);
      await row(tester, rig);
      await row(tester, rig, machineId: 'n', background: {'count': 1});
      await openFind(tester, rig);
      expect(ends('work-n', 'background · 4m'), findsOneWidget);
      expect(ends('work-m', '4m'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets('on a 320-point phone the name keeps half the line at every '
        'text size, and the word is whole or not there', (tester) async {
      setPhone(tester, _narrowPhone);
      final semantics = tester.ensureSemantics();
      final rig = await signIn(tester);
      const name = 'refactor-the-authentication-middleware';
      await row(tester, rig, name: name, background: {'count': 1});
      final whole = <double, bool>{};
      for (final size in [1.0, 19 / 14, 1.5, 2.0]) {
        await openFind(tester, rig, textScale: size * _asOnAPhone);
        whole[size] = ends(name, 'background · 4m').evaluate().isNotEmpty;
        final end = tester.getRect(
          ends(name, whole[size]! ? 'background · 4m' : '4m'),
        );
        final title = tester.getRect(
          find.descendant(
            of: rowOf(name),
            matching: find.text(name, findRichText: true),
          ),
        );
        final line = end.right - title.left;
        expect(title.width, greaterThanOrEqualTo(line / 2), reason: '$size');
        expect(end.right, lessThanOrEqualTo(_narrowPhone.size.width));
        // The word that found no room is still said.
        expect(
          find.bySemanticsLabel(RegExp('background · 4m')),
          findsWidgets,
          reason: '$size',
        );
      }
      expect(whole, {1.0: true, 19 / 14: false, 1.5: false, 2.0: false});
      semantics.dispose();
      await close(tester, rig);
    });

    testWidgets('no other word gives way to the name', (tester) async {
      setPhone(tester, _narrowPhone);
      final rig = await signIn(tester);
      await row(tester, rig);
      await event(tester, rig, 'turn_started', {'agentId': 'a'});
      await openFind(tester, rig, textScale: 2 * _asOnAPhone);
      expect(ends('work-m', 'working · 4m'), findsOneWidget);
      await close(tester, rig);
    });
  });
}

/// The narrowest phone the app runs on.
const Phone _narrowPhone = (
  size: Size(320, 568),
  top: 20,
  bottom: 0,
  keyboard: 253,
);

/// The test font draws each glyph a whole em wide; the phone's monospaced face takes six tenths of
/// one. At this scale a line is as wide here as it is on a phone at the default text size.
const double _asOnAPhone = 0.6;

/// The end its computer sends of a turn that failed: aborted too, so no recap follows it.
const _failedEnd = {'aborted': true, 'error': true};

const _question = {
  'agentId': 'a',
  'requestId': 'q1',
  'questions': [
    {
      'q': 'Proceed?',
      'options': ['Yes', 'No'],
    },
  ],
};
