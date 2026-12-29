import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/core/first_task.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/first_task_suggestion.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/phone/welcome/pick_up_page.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'voice_fakes.dart';

/// Which agent a launch opens when the account has desk tabs.
///
/// Focus holds ONE agent — there is no sideways swipe any more (see
/// `docs/plans/2026-09-26-001-mobile-zero-questions.md`) — so the pager is
/// handed no `neighbours`, and the tabs decide only where a launch lands.
void main() {
  /// The task Desktop's setup names its folder after, in Desktop's own words.
  final starterTask = RegExp('starterTask = "([^"]+)"')
      .firstMatch(
        File('../desktop/lib/state/first_arrival.dart').readAsStringSync(),
      )!
      .group(1)!;

  /// [AgentHome] over [app], under a [PhoneShellScope] that opens an agent as
  /// the shell does: reset first, so the agent already asked for is asked for
  /// again.
  Future<void> mountHome(WidgetTester tester, AppNotifier app) async {
    final request = ValueNotifier<({String machineId, String agentId})?>(null);
    addTearDown(request.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: PhoneShellScope(
          onMachineLinked: (_) {},
          onOpenAgent: (machineId, agentId) {
            request.value = null;
            request.value = (machineId: machineId, agentId: agentId);
          },
          child: AgentHome(notifier: app, openAgent: request),
        ),
      ),
    );
    await tester.pump();
  }

  /// The home screen as the shell mounts it: an agent picked anywhere else —
  /// the tabs panel included — arrives through [AgentHome.openAgent], and the
  /// shell is what carries it there.
  Future<AppNotifier> pumpHome(
    WidgetTester tester, {
    required List<DeskTab> tabs,
    MemoryKeyValueStore? storage,
  }) async {
    final app = await deskApp(
      PagerConn(),
      // Nothing here is about the terminals themselves — see [deskApp].
      opensTerminals: false,
      tabs: tabs,
      storage: storage,
    );
    addTearDown(app.dispose);
    await mountHome(tester, app);
    return app;
  }

  AgentSwipeHost pager(WidgetTester tester) =>
      tester.widget<AgentSwipeHost>(find.byType(AgentSwipeHost));

  group('with nothing of last time to reopen, a launch opens a tab', () {
    testWidgets('the one the phone was last in, on its first agent', (
      tester,
    ) async {
      await pumpHome(
        tester,
        storage: MemoryKeyValueStore()..values['phone_last_tab_v1'] = 't2',
        tabs: [
          deskTab('t1', 'Desktop', ['a']),
          deskTab('t2', 'Docker', ['d', 'c']),
        ],
      );

      expect(pager(tester).agentId, 'd');
      expect(pager(tester).neighbours, isNull);
      // A fixture with storage persists what it loads; its write timers run out before teardown.
      await tester.pump(const Duration(seconds: 11));
    });

    testWidgets('and so does one whose last agent is gone', (tester) async {
      await pumpHome(
        tester,
        storage: MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'm',
            'agentId': 'deleted',
          })
          ..values['phone_last_tab_v1'] = 't2',
        tabs: [
          deskTab('t1', 'Desktop', ['a', 'b']),
          deskTab('t2', 'Docker', ['c', 'd']),
        ],
      );

      expect(pager(tester).agentId, 'c');
      // A fixture with storage persists what it loads; its write timers run out before teardown.
      await tester.pump(const Duration(seconds: 11));
    });

    testWidgets('or, with nothing remembered at all, the computer\'s moment, then the session used on it '
        'last — not a tab', (tester) async {
      final app = await pumpHome(
        tester,
        tabs: [
          deskTab('t1', 'Empty', ['gone']),
          deskTab('t2', 'Docker', ['c', 'd']),
        ],
      );
      // The desktop opened `a` last: its pane took focus there (`lastOpenedAt`).
      app.stateOf('m')!.agents = [
        for (final id in pagerAgentIds)
          Agent(
            id: id,
            name: id,
            engine: 'claude',
            project: const AgentProject(name: 'work', cwd: '/work'),
            terminalAvailable: true,
            lastOpenedAt: id == 'a' ? DateTime(2026, 10, 12, 9) : null,
          ),
      ];
      app.notifyListeners();
      await tester.pump();

      // A new phone signed in to an account that had the computer: "Test host is ready.", not
      // "Pick up where you left off", and not a tab's first agent.
      expect(find.text(OnboardingCopy.ready('Test host')), findsOneWidget);
      expect(find.byType(PickUpPage), findsNothing);
      await tester.pump(const Duration(milliseconds: 2300));
      await tester.pump(const Duration(milliseconds: 500));
      expect(pager(tester).agentId, 'a');
      expect(app.firstSessionLine?.text, OnboardingCopy.micTalk);
      // The record and the machines' reach run on timers: let them run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    });
  });

  /// What stands by the mic as the tour hands over the first session of the computer it waited for.
  /// Each frame is the computer's own, as it sends an agent: it always carries both times.
  group('the first session of the computer the tour waited for', () {
    const made = '2026-12-24T09:29:27.284Z';

    /// The frame of a session Harness just started with [engine], nothing said in it: no
    /// conversation is known, and both times are the moment it was made.
    Map<String, dynamic> fresh(String engine) => {
      'id': 'a',
      'name':
          '${{'claude': 'Claude', 'codex': 'Codex', 'opencode': 'OpenCode'}[engine]} '
          'harness 12-24 9:29',
      'nameChosen': false,
      'title': null,
      'engine': engine,
      'sessionId': '',
      'status': 'active',
      'launch': {'state': 'ready'},
      'project': {'name': 'work', 'cwd': '/work', 'worktree': '/work'},
      'terminal': {'available': true},
      'tokenUsage': null,
      'createdAt': made,
      'updatedAt': made,
    };

    /// What the phone typed into the session, and what it sent.
    late StringBuffer typed;
    late List<String> messages;
    setUp(() {
      typed = StringBuffer();
      messages = [];
    });

    /// The tour, from no computer to the page of the session [frame] tells of.
    Future<AppNotifier> tour(
      WidgetTester tester,
      Map<String, dynamic> frame, {
      PagerConn? conn,
    }) async {
      // The page has its voice, whose microphone has no plugin here.
      const microphone = MethodChannel('com.llfbandit.record/messages');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(microphone, (_) async => null);
      addTearDown(() => messenger.setMockMethodCallHandler(microphone, null));
      final app = pagerApp(conn ?? PagerConn());
      addTearDown(app.dispose);
      final machine = app.machines.single;
      final state = app.stateOf('m')!
        ..agents = []
        ..terminalCapabilityAvailable = false;
      app
        ..machines = []
        ..machineStates.clear();
      await mountHome(tester, app);
      await tester.pump(const Duration(seconds: 1));
      expect(find.text(OnboardingCopy.goToHeadline), findsOneWidget);

      app
        ..machines = [machine]
        ..machineStates['m'] = state;
      final session =
          TerminalSession(
              machineId: 'm',
              agentId: 'a',
              agentName: 'a',
              engineId: frame['engine'] as String,
              send: (type, payload) async {
                if (type == 'message') {
                  messages.add(payload['content'] as String);
                }
                return true;
              },
              sendBinary: (frame) async {
                typed.write(utf8.decode(frame.bytes));
                return true;
              },
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId = 'stream';
      app.adoptSessionForTest(session);
      await app.handleEventForTest('m', {
        'type': 'agent_synced',
        'payload': {'agent': frame},
      });
      await tester.pump();
      expect(find.text(OnboardingCopy.ready('Test host')), findsOneWidget);
      // The computer's moment, then its session grows in.
      for (var i = 0; i < 40; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(pager(tester).agentId, 'a');
      return app;
    }

    Future<void> leave(WidgetTester tester) async {
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    }

    final send = find.byKey(FirstSessionSuggestion.sendKey);

    for (final engine in ['claude', 'codex', 'opencode']) {
      testWidgets('a new $engine session is offered its first task', (
        tester,
      ) async {
        await tour(tester, fresh(engine));
        expect(find.text(OnboardingCopy.micPickUp), findsNothing);
        expect(find.text(firstTaskIdeas.first), findsOneWidget);
        expect(send, findsOneWidget);
        await leave(tester);
      });
    }

    /// Codex titles its terminal with the folder, a long one cut short, and the computer names the
    /// agent by it: the folder Desktop's setup makes, under `harnesses`, is one.
    Map<String, dynamic> inLongFolder({
      String? mode = 'auto',
      String parent = '/Users/me/harnesses/',
    }) => {
      ...fresh('codex'),
      'name': 'make-a-small-web-page...',
      'permissionMode': mode,
      'project': {
        'name': 'make-a-small-web-page-that',
        'cwd': '${parent}make-a-small-web-page-that',
      },
    };

    for (final parent in ['/Users/me/harnesses/', r'C:\Users\me\harnesses\']) {
      testWidgets('a new Codex named after its long folder is offered it too: '
          '$parent', (tester) async {
        await tour(tester, inLongFolder(parent: parent));
        expect(find.text(OnboardingCopy.micPickUp), findsNothing);
        expect(find.text(firstTaskIdeas.first), findsOneWidget);
        await leave(tester);
      });
    }

    /// A new session of [engine] in the folder [cwd].
    Map<String, dynamic> freshIn(String cwd, [String engine = 'claude']) => {
      ...fresh(engine),
      'project': {'name': cwd.split(RegExp(r'[/\\]')).last, 'cwd': cwd},
    };

    /// Claude Code's prompt with [words] in it, written as the session writes output.
    Future<void> drawPrompt(
      WidgetTester tester,
      AppNotifier app, [
      String words = '',
    ]) async {
      final session = app.paneOfAgent('m', 'a')!.session!;
      session.outputTicks.value++;
      session.terminal.write(
        '\x1b[H\x1b[2J${'─' * 60}\r\n❯\u00a0$words\r\n${'─' * 60}'
        '\x1b[2;${3 + words.length}H',
      );
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump(const Duration(milliseconds: 100));
    }

    const setupFolder = '/Users/me/harnesses/make-a-small-web-page-that';

    group("in the empty folder Desktop's setup makes", () {
      testWidgets("Desktop's own task is offered, typed, back once the prompt "
          'is emptied, and sent once', (tester) async {
        final conn = _FolderConn(() async => {'files': <String>[]});
        final app = await tour(tester, freshIn(setupFolder), conn: conn);
        expect(conn.asked, [setupFolder]);
        expect(find.text(starterTask), findsOneWidget);
        expect(find.text(firstTaskIdeas.first), findsNothing);

        await drawPrompt(tester, app);
        expect(typed.toString(), starterTask);
        await drawPrompt(tester, app, 'Fix the footer');
        expect(find.text('Fix the footer'), findsOneWidget);
        await drawPrompt(tester, app);
        expect(find.text(starterTask), findsOneWidget);

        await tester.tap(send);
        for (var i = 0; i < 4; i++) {
          await tester.runAsync(() => Future<void>.delayed(Duration.zero));
          await tester.pump();
        }
        expect(messages, [starterTask]);
        expect(send, findsNothing);
        expect(conn.asked, hasLength(1));
        await leave(tester);
      });

      for (final (folder, engine) in [
        ('$setupFolder-2', 'codex'),
        ('$setupFolder-14', 'claude'),
        (r'C:\Users\me\harnesses\make-a-small-web-page-that', 'opencode'),
      ]) {
        testWidgets('so too in $folder, with $engine', (tester) async {
          final conn = _FolderConn(() async => {'files': <String>[]});
          await tour(tester, freshIn(folder, engine), conn: conn);
          expect(conn.asked, [folder]);
          expect(find.text(starterTask), findsOneWidget);
          await leave(tester);
        });
      }

      testWidgets('nothing is offered or typed before the computer has '
          'answered, and then it stands', (tester) async {
        final answer = Completer<Map<String, dynamic>>();
        final conn = _FolderConn(() => answer.future);
        final app = await tour(tester, freshIn(setupFolder), conn: conn);
        await drawPrompt(tester, app);
        expect(conn.asked, [setupFolder]);
        expect(send, findsNothing);
        expect(find.text(OnboardingCopy.micSayWhat), findsNothing);
        expect(typed.toString(), isEmpty);

        answer.complete({'files': <String>[]});
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(find.text(OnboardingCopy.micSayWhat), findsOneWidget);
        expect(find.text(starterTask), findsOneWidget);
        expect(typed.toString(), starterTask);
        await leave(tester);
      });

      testWidgets('words typed before the answer are left alone, and are what '
          'is offered', (tester) async {
        final answer = Completer<Map<String, dynamic>>();
        final app = await tour(
          tester,
          freshIn(setupFolder),
          conn: _FolderConn(() => answer.future),
        );
        await drawPrompt(tester, app, 'Fix the footer');
        expect(send, findsNothing);
        answer.complete({'files': <String>[]});
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        expect(find.text('Fix the footer'), findsOneWidget);
        expect(find.text(starterTask), findsNothing);
        expect(send, findsOneWidget);
        expect(typed.toString(), isEmpty);
        await leave(tester);
      });

      testWidgets("a starter Desktop typed into OpenCode's box waits for no "
          'answer, and stands after it', (tester) async {
        final answer = Completer<Map<String, dynamic>>();
        final app = await tour(
          tester,
          freshIn(setupFolder, 'opencode'),
          conn: _FolderConn(() => answer.future),
        );
        final session = app.paneOfAgent('m', 'a')!.session!;
        Future<void> drawBox(String words) async {
          session.outputTicks.value++;
          session.terminal.write(
            '\x1b[H\x1b[2J       ┃\r\n       ┃  $words\r\n       ┃'
            '\x1b[2;${11 + words.length}H',
          );
          await tester.runAsync(() => Future<void>.delayed(Duration.zero));
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 100));
        }

        const starter = 'make a clock';
        final keyBar = find.byKey(const ValueKey('terminal-key-esc'));
        expect(keyBar, findsNothing);
        await drawBox(starter);
        expect(find.text(starter), findsOneWidget);
        expect(send, findsOneWidget);
        expect(keyBar, findsOneWidget);

        // Changed there meanwhile, it is still the starter that an emptied box offers.
        await drawBox('make a');
        answer.complete({'files': <String>[]});
        await tester.pump();
        await drawBox('');
        expect(find.text(starter), findsOneWidget);
        expect(find.text(starterTask), findsNothing);
        expect(typed.toString(), isEmpty);
        await leave(tester);
      });

      testWidgets('a conversation begun before the answer gets no task', (
        tester,
      ) async {
        final answer = Completer<Map<String, dynamic>>();
        final app = await tour(
          tester,
          freshIn(setupFolder),
          conn: _FolderConn(() => answer.future),
        );
        await app.handleEventForTest('m', {
          'type': 'agent_synced',
          'payload': {
            'agent': {
              ...freshIn(setupFolder),
              'sessionId': 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
              'updatedAt': '2026-12-24T09:31:02.118Z',
            },
          },
        });
        answer.complete({'files': <String>[]});
        await drawPrompt(tester, app);
        expect(send, findsNothing);
        expect(typed.toString(), isEmpty);
        await leave(tester);
      });
    });

    final cannotTell = <String, Future<Map<String, dynamic>> Function()>{
      'a file in it': () async => {
        'files': ['notes.md'],
      },
      'an error for an answer': () async => {
        'error': 'FORBIDDEN',
        'files': <String>[],
      },
      'an answer that names no files': () async => {},
      'a request the computer does not know': () async =>
          throw const WsRequestFailure(
            responseType: 'project_preview_result',
            code: 'UNSUPPORTED',
          ),
      'no answer': () => Completer<Map<String, dynamic>>().future,
    };
    for (final MapEntry(key: what, value: answer) in cannotTell.entries) {
      testWidgets("Desktop's setup's folder, with $what: the first idea, and "
          'never the web page', (tester) async {
        final conn = _FolderConn(answer);
        final app = await tour(tester, freshIn(setupFolder), conn: conn);
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(conn.asked, [setupFolder]);
        expect(find.text(firstTaskIdeas.first), findsOneWidget);
        expect(find.text(starterTask), findsNothing);
        await drawPrompt(tester, app);
        expect(typed.toString(), firstTaskIdeas.first);
        await leave(tester);
      });
    }

    for (final folder in [
      '/Users/me/work/make-a-small-web-page-that',
      '/Users/me/harnesses/work/make-a-small-web-page-that',
      '$setupFolder/src',
      '$setupFolder-1',
      '$setupFolder-02',
      '$setupFolder-old',
      '/Users/me/harnesses/my-make-a-small-web-page-that',
      '/Users/me/harnesses/work',
    ]) {
      testWidgets('another folder is not asked about: $folder', (tester) async {
        final conn = _FolderConn(() async => {'files': <String>[]});
        await tour(tester, freshIn(folder), conn: conn);
        expect(conn.asked, isEmpty);
        expect(find.text(firstTaskIdeas.first), findsOneWidget);
        expect(find.text(starterTask), findsNothing);
        await leave(tester);
      });
    }

    testWidgets('the task goes once a conversation begins on the computer', (
      tester,
    ) async {
      final app = await tour(tester, fresh('claude'));
      expect(send, findsOneWidget);
      await app.handleEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            ...fresh('claude'),
            'sessionId': 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
            'updatedAt': '2026-12-24T09:31:02.118Z',
          },
        },
      });
      await tester.pump();
      expect(send, findsNothing);
      expect(find.text(OnboardingCopy.micSayWhat), findsNothing);

      // Its prompt, empty again, gets nothing typed into it.
      final session = app.paneOfAgent('m', 'a')!.session!;
      session.outputTicks.value++;
      session.terminal.write(
        '────────────\r\n❯\u00a0\r\n────────────\x1b[2;3H',
      );
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump(const Duration(milliseconds: 100));
      expect(typed.toString(), isEmpty);
      await leave(tester);
    });

    for (final words in ['', 'my own words']) {
      testWidgets(
        words.isEmpty
            ? 'at the prompt a new Claude Code draws, the task is typed, unsent'
            : 'words already at that prompt are left alone',
        (tester) async {
          final app = await tour(tester, fresh('claude'));
          final session = app.paneOfAgent('m', 'a')!.session!;
          session.outputTicks.value++;
          session.terminal.write(
            '\x1b[H\x1b[2J────────────\r\n❯\u00a0$words\r\n────────────'
            '\x1b[2;${3 + words.length}H',
          );
          await tester.runAsync(() => Future<void>.delayed(Duration.zero));
          await tester.pump(const Duration(milliseconds: 100));
          expect(typed.toString(), words.isEmpty ? firstTaskIdeas.first : '');
          expect(messages, isEmpty);
          // The task the page offers is what the prompt holds.
          expect(
            find.text(words.isEmpty ? firstTaskIdeas.first : words),
            findsOneWidget,
          );
          await leave(tester);
        },
      );
    }

    /// Each differs from a new session in what the computer sends for it, and in that alone.
    final past = <String, Map<String, dynamic>>{
      'a conversation resumed': {
        ...fresh('claude'),
        'sessionId': 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      },
      'its first message just sent': {
        ...fresh('claude'),
        'sessionId': 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
        'updatedAt': '2026-12-24T09:29:29.901Z',
      },
      'activity since it was made, its conversation not known': {
        ...fresh('codex'),
        'updatedAt': '2026-12-24T09:31:02.118Z',
      },
      'an outside conversation being taken in, not verified yet': {
        ...fresh('claude'),
        'project': null,
        'launch': {'state': 'held', 'service': 'search'},
      },
      'one being taken in under its own title': {
        ...fresh('claude'),
        'name': 'Fix login',
      },
      'an engine found running in a terminal': {
        ...fresh('codex'),
        'name': 'work · 11f3',
      },
      'a Codex found running in a long folder': inLongFolder(mode: null),
      // The computer reads the mode off the command line of one it finds: `codex resume --last` with
      // a flag has a past, and no conversation known until its next message.
      'a Codex found there, its mode read off its flags': inLongFolder(
        mode: 'full',
      ),
      'a Codex found with the flag Harness starts one with': inLongFolder(
        parent: '/Users/me/work/',
      ),
      'an engine started by hand in a Harness terminal': {
        ...fresh('claude'),
        'name': 'Terminal harness 12-24 9:29',
      },
      'a fork': {
        ...fresh('claude'),
        'name': 'Claude harness 12-24 9:29 - fork',
      },
      'an older computer that does not say when it was made': {
        ...fresh('claude')..remove('createdAt'),
      },
    };
    for (final MapEntry(key: what, value: frame) in past.entries) {
      testWidgets('may have a past: $what', (tester) async {
        await tour(tester, frame);
        expect(find.text(OnboardingCopy.micPickUp), findsOneWidget);
        expect(send, findsNothing);
        expect(find.text(firstTaskIdeas.first), findsNothing);
        await leave(tester);
      });
    }
  });

  group('the pick follows the agent opened', () {
    final tabs = [
      deskTab('t1', 'Desktop', ['a']),
      deskTab('t2', 'Docker', ['c', 'd']),
    ];

    /// An agent opened as a notification, Computers or Find opens one.
    Future<void> open(WidgetTester tester, String agentId) async {
      tester
          .widget<PhoneShellScope>(find.byType(PhoneShellScope))
          .onOpenAgent('m', agentId);
      await tester.pump();
      await tester.pump();
    }

    Future<void> tearDownHome(WidgetTester tester) async {
      // The record and the machines' reach run on timers: let them run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    }

    testWidgets('an agent opened outside the picked tab moves the pick to its '
        'tab', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      app.selectDeskTab('t1');
      await tester.pump();

      await open(tester, 'c');

      expect(pager(tester).agentId, 'c');
      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets("Computers' Start opens a harness in a tab, and on All the "
        'pick stays All', (tester) async {
      final app = await deskApp(PagerConn(), opensTerminals: false, tabs: tabs);
      addTearDown(app.dispose);
      // Just set up from this phone, and its harness, `a`, is already in Desktop.
      app.markMachineNew('m');
      final opened = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: PhoneShellScope(
            onMachineLinked: (_) {},
            onOpenAgent: (_, agentId) => opened.add(agentId),
            child: MachinesTab(notifier: app),
          ),
        ),
      );

      await tester.tap(find.byKey(const ValueKey('machines-start-m')));
      await tester.pump();
      await tester.pump();
      // Start reads the desk, which arms the foreground poll: put the phone away.
      app.handleAppPaused();

      expect(opened, ['a']);
      expect(app.activeDeskTabId, isNull);
      await tearDownHome(tester);
    });

    testWidgets('a tab picked while the agent on screen is elsewhere stays '
        'picked', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      expect(app.activeDeskTabId, isNull);

      app.selectDeskTab('t2');
      // Home rebuilds on the notify, with `a` (in t1) still on screen.
      await tester.pump();
      await tester.pump();

      expect(pager(tester).agentId, 'a');
      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets('the agent on screen opened again, outside the picked tab, '
        'moves the pick', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      app.selectDeskTab('t2');
      await tester.pump();
      expect(app.activeDeskTabId, 't2');

      // A notification for the agent already on screen: an open like any other.
      await open(tester, 'a');

      expect(app.activeDeskTabId, 't1');
      await tearDownHome(tester);
    });

    testWidgets('an agent still being verified moves the pick once it can be '
        'opened', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      app.selectDeskTab('t1');
      Agent c({required bool verified}) => Agent(
        id: 'c',
        name: 'c',
        engine: 'claude',
        project: const AgentProject(name: 'work', cwd: '/work'),
        terminalAvailable: verified,
      );
      final machine = app.stateOf('m')!;
      // Listed, its terminal not verified yet: in no group, so Home falls back to the picked one.
      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'c' ? c(verified: false) : agent,
      ];
      await open(tester, 'c');
      expect(pager(tester).agentId, 'c');
      expect(app.activeDeskTabId, 't1');

      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'c' ? c(verified: true) : agent,
      ];
      app.notifyListeners();
      await tester.pump();
      await tester.pump();

      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets('at launch the pick waits for the desk, then follows the agent '
        'reopened', (tester) async {
      final store = MemoryKeyValueStore()
        ..values['phone_last_tab_v1'] = 't1'
        ..values['phone_last_agent_v1'] = jsonEncode({
          'machineId': 'm',
          'agentId': 'c',
        });
      final app = pagerApp(PagerConn(), storage: store);
      addTearDown(app.dispose);
      // Nothing here is about the terminals themselves — see [deskApp].
      app.stateOf('m')!.terminalCapabilityAvailable = false;
      // The desk is there, and not read yet.
      app.api = DeskApi(tabs: tabs);
      await mountHome(tester, app);
      await tester.pump();

      expect(pager(tester).agentId, 'c');
      expect(store.values['phone_last_tab_v1'], 't1');

      await syncDesk(app);
      await tester.pump();
      await tester.pump();

      expect(app.activeDeskTabId, 't2');
      expect(store.values['phone_last_tab_v1'], 't2');
      await tearDownHome(tester);
    });
  });
}

/// A computer that says what a folder holds as [answer] does, within the request's own limit.
class _FolderConn extends PagerConn {
  _FolderConn(this.answer);

  final Future<Map<String, dynamic>> Function() answer;

  /// The folders asked about.
  final List<Object?> asked = [];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (type != 'project_preview') {
      return super.request(type, payload: payload, timeout: timeout);
    }
    asked.add(payload['path']);
    return answer().timeout(timeout);
  }
}
