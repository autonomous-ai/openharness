import 'dart:async';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/agent_git_context.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/terminal/terminal_text.dart';
import 'package:harness/terminal/terminal_theme_store.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/notification_inbox.dart';
import 'package:harness/widgets/workspace_notifications_button.dart';

import 'support/real_fonts.dart';
import 'swarm_attention_test.dart' show waitingQuestion;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;
import 'workspace_activity_test.dart' as activity;

/// What an entry's tooltip says.
String tooltipWords(Tooltip tooltip) =>
    tooltip.message ??
    ((tooltip.richMessage! as WidgetSpan).child as Text).data!;

/// An [entry] as it is drawn: its name, where it is, and under them what it
/// needs. With no need, where it is stands under the name.
({RenderParagraph name, RenderParagraph place, RenderParagraph? need})
entryDrawn(WidgetTester tester, Finder entry) {
  final [name, place, ...need, _] = tester
      .renderObjectList<RenderParagraph>(
        find.descendant(of: entry, matching: find.byType(RichText)),
      )
      .toList();
  return (name: name, place: place, need: need.isEmpty ? null : need.single);
}

/// What an [entry] says beside its name, in the order it is read out.
String entryWords(WidgetTester tester, Finder entry) {
  final (name: _, :place, :need) = entryDrawn(tester, entry);
  return [?need, place].map((text) => text.text.toPlainText()).join();
}

Rect drawnRect(RenderParagraph text) =>
    text.localToGlobal(Offset.zero) & text.size;

/// That [entry] shows [place], none of it cut.
void expectPlaceWhole(WidgetTester tester, Finder entry, String place) {
  final text = entryDrawn(tester, entry).place;
  expect(text.text.toPlainText(), place);
  expect(text.didExceedMaxLines, isFalse, reason: '$place is cut');
  final row = tester.getRect(entry), drawn = drawnRect(text);
  expect(drawn.left, greaterThanOrEqualTo(row.left));
  expect(drawn.right, lessThanOrEqualTo(row.right));
}

void main() {
  final capture = Platform.environment['HARNESS_NOTIFICATION_CAPTURE_DIR'];
  final bell = find.byKey(const ValueKey('workspace-notifications-button'));
  final inbox = find.byKey(const ValueKey('notification-inbox'));
  Finder row(String agent) => find.byKey(ValueKey('notification:m/$agent'));

  Future<void> captureWorkspace(WidgetTester tester, String path) async {
    final oldShadows = debugDisableShadows;
    final view = tester.binding.renderViews.first;
    void repaint(RenderObject object) {
      object.markNeedsPaint();
      object.visitChildren(repaint);
    }

    try {
      debugDisableShadows = false;
      repaint(view);
      await tester.pumpAndSettle();
      await activity.captureWorkspace(tester, path);
    } finally {
      debugDisableShadows = oldShadows;
      repaint(view);
      await tester.pump();
    }
  }

  setUpAll(() async {
    await (FontLoader('packages/lucide_icons_flutter/Lucide')..addFont(
          rootBundle.load('packages/lucide_icons_flutter/assets/lucide.ttf'),
        ))
        .load();
    if (capture != null && Platform.isMacOS) {
      for (final (family, path) in [
        ('SF Mono', '/System/Library/Fonts/SFNSMono.ttf'),
        ('.AppleSystemUIFontMonospaced', '/System/Library/Fonts/SFNSMono.ttf'),
        ('Menlo', '/System/Library/Fonts/Menlo.ttc'),
        ('Apple Symbols', '/System/Library/Fonts/Apple Symbols.ttf'),
        ('.AppleSystemUIFont', '/System/Library/Fonts/SFNS.ttf'),
        ('Roboto', '/System/Library/Fonts/Supplemental/Arial.ttf'),
      ]) {
        final bytes = ByteData.sublistView(await File(path).readAsBytes());
        await (FontLoader(family)..addFont(Future.value(bytes))).load();
      }
    } else {
      await loadRealFonts();
    }
  });

  test(
    'keeps all nine results and questions, including restored questions',
    () {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      for (var i = 0; i < 9; i++) {
        final kind = i < 2
            ? AlertKind.done
            : i < 4
            ? AlertKind.failed
            : AlertKind.needsYou;
        app.agentUnread.mark('m', 'a$i', kind);
        app.rememberOpenedHarness('m', 'a$i');
        if (i >= 4) {
          app.stateOf('m')!.blockedAgents['a$i'] = waitingQuestion('a$i');
        }
      }
      final rows = notificationInbox(app);
      expect(rows, hasLength(9));
      expect(rows.where((r) => r.kind == AlertKind.needsYou), hasLength(5));
      expect(rows.where((r) => r.kind == AlertKind.failed), hasLength(2));
      expect(rows.where((r) => r.kind == AlertKind.done), hasLength(2));
      expect(rows.every((r) => r.unavailable == null), isTrue);
      app.agentUnread.clearAll();
      expect(
        notificationInbox(app),
        hasLength(5),
        reason: 'live questions survive missing unread marks',
      );
      app.stateOf('m')!.blockedAgents.clear();
      app.agentUnread.mark('m', 'a4', AlertKind.needsYou);
      expect(
        notificationInbox(app),
        isEmpty,
        reason: 'a closed question is not actionable',
      );
    },
  );

  test('notification context follows the current checkout and omits unknown fields', () {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    final machine = app.stateOf('m')!;
    machine.agents = [
      const Agent(
        id: 'a0',
        name: 'Build notifications',
        project: AgentProject(
          name: 'old-checkout',
          cwd: '/work/old',
          root: '/work/old',
          remote: 'https://github.com/example/legacy.git',
          branch: 'old-branch',
        ),
        gitContext: AgentGitContext(
          state: 'single',
          current: AgentProject(
            name: 'generated-worktree',
            cwd: '/work/current',
            root: '/work/current',
            remote: 'https://github.com/example/openharness.git',
            branch: 'desktop-notifications',
          ),
        ),
      ),
      const Agent(id: 'a1', name: 'Choose a design'),
      const Agent(id: 'a2', name: 'No project'),
    ];
    machine.localProjects = const {
      'a1': AgentProject(
        name: 'website',
        cwd: '/work/website',
        branch: 'new-home',
      ),
    };
    machine.blockedAgents['a1'] = waitingQuestion(
      'a1',
      prompt: 'Which design?',
    );
    app.agentUnread.mark('m', 'a0', AlertKind.done);
    app.agentUnread.mark('m', 'a1', AlertKind.needsYou);
    app.agentUnread.mark('m', 'a2', AlertKind.failed);
    final rows = {for (final row in notificationInbox(app)) row.agentId: row};
    expect(rows['a0']!.title, 'Build notifications');
    expect(rows['a0']!.detail, 'Test host  openharness  desktop-notifications');
    expect(rows['a1']!.detail, 'Test host  website  new-home');
    expect(rows['a2']!.detail, 'Test host');
    machine.agents[0] = machine.agents[0].copyWith(
      gitContext: const AgentGitContext(state: 'unavailable'),
    );
    expect(
      notificationInbox(app).firstWhere((row) => row.agentId == 'a0').detail,
      'Test host  legacy  Git unavailable',
      reason: 'an unavailable checkout must not report the launch branch as current',
    );
  });

  test(
    'completed results are acknowledged independently of questions',
    () async {
      final app = createApp(connected: true)..watchedAgents = () => const [];
      addTearDown(app.dispose);
      await app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': 'a0',
        'payload': {
          'notification': {'id': 'result-a0', 'kind': 'done'},
        },
      });
      expect(app.agentUnread.kindFor('m', 'a0'), AlertKind.done);
      expect(notificationInbox(app).single.label, 'Finished');
      app.stateOf('m')!.blockedAgents['a1'] = waitingQuestion('a1');
      app.agentUnread.mark('m', 'a1', AlertKind.needsYou);
      app.markAgentSeen('m', 'a0');
      app.markAgentSeen('m', 'a1');
      expect(notificationInbox(app).single.agentId, 'a1');
      await app.handleEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': 'a1',
        'payload': {'requestId': 'question'},
      });
      expect(notificationInbox(app), isEmpty);
    },
  );

  for (final native in [false, true]) {
    testWidgets(
      'bell opens the list; a result reuses its tab and question stays pending (native=$native)',
      (tester) async {
        final updates = <Map>[];
        const channel = MethodChannel('harness/swarm_tabs');
        final messenger = tester.binding.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'update') updates.add(call.arguments as Map);
          return true;
        });
        addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
        final app = createApp(connected: true);
        final resultTab = app.activeSwarmId;
        final result = app.adoptSessionForTest(terminal('a8', []));
        app.newSwarm(name: 'Desktop');
        app.adoptSessionForTest(terminal('a0', []));
        app.agentUnread.mark('m', 'a8', AlertKind.failed);
        app.stateOf('m')!.blockedAgents['a9'] = waitingQuestion('a9');
        app.agentUnread.mark('m', 'a9', AlertKind.needsYou);
        await mount(tester, app, nativeTabs: native);
        await tester.pumpAndSettle();

        Future<void> open() async {
          if (native) {
            final done = Completer<void>();
            messenger.handlePlatformMessage(
              channel.name,
              const StandardMethodCodec().encodeMethodCall(
                const MethodCall('notificationInbox'),
              ),
              (_) => done.complete(),
            );
            await tester.pumpAndSettle();
            expect(done.isCompleted, isTrue);
          } else {
            await tester.tap(bell);
            await tester.pumpAndSettle();
          }
        }

        // A Mac draws no bell and no menu-bar count (#5341): Window →
        // Notifications… opens the list.
        if (!native) {
          expect(tester.widget<WorkspaceNotificationsButton>(bell).count, 2);
        }
        await open();
        expect(inbox, findsOneWidget);
        expect(
          app.agentUnread.count,
          2,
          reason: 'opening the list does not acknowledge its entries',
        );
        await tester.tap(row('a8'));
        await tester.pumpAndSettle();
        expect(inbox, findsNothing);
        expect(app.activeSwarmId, resultTab);
        expect(app.focusedPane, same(result));
        expect(app.allPanes.where((p) => p.agentId == 'a8'), hasLength(1));
        expect(app.agentUnread.kindFor('m', 'a8'), isNull);
        await open();
        await tester.tap(row('a9'));
        await tester.pumpAndSettle();
        expect(inbox, findsNothing);
        expect(app.focusedPane?.agentId, 'a9');
        expect(app.agentUnread.kindFor('m', 'a9'), isNull);
        expect(app.questionFor('m', 'a9'), isNotNull);
        expect(notificationInbox(app), isEmpty);
        await open();
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        expect(inbox, findsNothing);
        expect(app.agentUnread.count, 0);
        await tester.pump(const Duration(milliseconds: 350));
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

  // What an agent's entry needs of the person, in one line before where it is
  // (#5745), on this computer, `m`, or on another.
  group('an entry says what it needs', () {
    Future<void> ask(
      AppNotifier app,
      String agent, {
      String machine = 'm',
      String id = 'q',
      String? words,
      String? dialog,
      String? line,
    }) => app.handleMachineEventForTest(machine, {
      'type': 'commander_question',
      'agentId': agent,
      'payload': {
        'requestId': id,
        'questions': [
          if (words != null)
            {
              'q': words,
              'options': ['Yes', 'No'],
            },
        ],
        'dialog': ?dialog,
        'line': ?line,
      },
    });

    Future<void> close(
      AppNotifier app,
      String agent, {
      String machine = 'm',
      String id = 'q',
    }) => app.handleMachineEventForTest(machine, {
      'type': 'commander_question_close',
      'agentId': agent,
      'payload': {'requestId': id},
    });

    void addComputer(AppNotifier app, Machine machine) {
      app.machines = [...app.machines, machine];
      app.machineStates[machine.machineId] = MachineState(machine)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = const [
          Agent(
            id: 'b0',
            name: 'Over there',
            engine: 'claude',
            terminalAvailable: true,
          ),
        ];
    }

    /// What the open list's entry of [agent] says, which its tooltip and a
    /// screen reader have whole.
    String said(WidgetTester tester, String agent, {String machine = 'm'}) {
      final entry = find.byKey(ValueKey('notification:$machine/$agent'));
      final title = tester
          .widget<Text>(
            find.descendant(of: entry, matching: find.byType(Text)).first,
          )
          .data!;
      final line = entryWords(tester, entry);
      final [...need, where] = line.split(' · ');
      expect(
        tooltipWords(
          tester.widget(
            find.descendant(of: entry, matching: find.byType(Tooltip)).first,
          ),
        ),
        [title, where, ...need].join('\n'),
      );
      expect(
        tester
            .widget<Semantics>(
              find.ancestor(of: entry, matching: find.byType(Semantics)).first,
            )
            .properties
            .label,
        allOf(startsWith('$title, '), endsWith(', $line')),
      );
      return line;
    }

    testWidgets('clicked through: an agent asks, the bell\'s list says what, '
        'and a click opens its pane', (tester) async {
      final app = createApp(connected: true);
      app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      await ask(app, 'a9', words: 'Which port should the server use?');
      await tester.pumpAndSettle();
      await tester.tap(bell);
      await tester.pumpAndSettle();
      expect(
        said(tester, 'a9'),
        'Which port should the server use? · Test host',
      );
      await tester.tap(
        find.textContaining('Which port should the server use?'),
      );
      await tester.pumpAndSettle();
      expect(inbox, findsNothing);
      expect(app.focusedPane?.agentId, 'a9');
      // Looking is not answering.
      expect(app.questionFor('m', 'a9'), isNotNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    // #6147: a dropped line, or the daemon's restart, says it again.
    testWidgets('clicked through: marked read, a request stays read over a '
        'dropped line and a restart', (tester) async {
      final app = createApp(connected: true);
      app.adoptSessionForTest(terminal('a0', []));
      final alerted = <String?>{};
      app.agentUnread.addListener(() {
        if (app.agentUnread.readTokenFor('m', 'a9') case final token?) {
          alerted.add(token);
        }
      });
      await mount(tester, app);

      /// The line drops; back, the daemon has read [open] of its questions, and
      /// the request is on the agent's screen as before.
      Future<void> lineDrops({required List<String> open}) async {
        app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        await tester.pumpAndSettle();
        app.stateOf('m')!
          ..nodeOnline = true
          ..connectionStatus = ConnectionStatus.connected;
        await app.handleMachineEventForTest('m', {
          'type': 'commander_questions_open',
          'payload': {'requestIds': open},
        });
        await ask(app, 'a9', words: 'Which port should the server use?');
        await tester.pumpAndSettle();
      }

      int waiting() => tester.widget<WorkspaceNotificationsButton>(bell).count;

      await ask(app, 'a9', words: 'Which port should the server use?');
      await tester.pumpAndSettle();
      expect(waiting(), 1);
      await lineDrops(open: ['q']);
      expect(waiting(), 1);
      expect(alerted, hasLength(1));

      await tester.tap(bell);
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(TextButton, 'Mark read'));
      await tester.pumpAndSettle();
      expect(row('a9'), findsNothing);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      for (final open in [
        ['q'],
        <String>[],
      ]) {
        await lineDrops(open: open);
        expect(waiting(), 0);
        expect(alerted, hasLength(1));
      }
      expect(app.questionFor('m', 'a9'), isNotNull);

      // Answered, and asked again in the same words: that one is news.
      await close(app, 'a9');
      await ask(app, 'a9', words: 'Which port should the server use?');
      await tester.pumpAndSettle();
      expect(waiting(), 1);
      expect(alerted, hasLength(2));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    testWidgets('each need, wherever its agent is, and for as long as it is '
        'open', (tester) async {
      final app = createApp(connected: true);
      app.stateOf('m')!.localProjects = const {
        'a0': AgentProject(name: 'harness', cwd: '/work/h', branch: 'main'),
      };
      addComputer(
        app,
        const Machine(
          machineId: 'b',
          authMode: MachineAuthMode.remote,
          name: 'MacBook Pro',
        ),
      );
      addComputer(
        app,
        const Machine(
          machineId: 'c',
          authMode: MachineAuthMode.remote,
          name: 'Dell',
          machineShare: MachineShare(
            ownerName: 'Grace',
            ownerEmail: 'grace@example.invalid',
            via: 'email',
            added: true,
          ),
        ),
      );
      await ask(app, 'a0', words: 'Which port should the server use?');
      await ask(app, 'a1', dialog: 'trust', line: 'Trust this folder?');
      await ask(app, 'a2', dialog: 'trust');
      app.agentUnread.mark('m', 'a3', AlertKind.done);
      app.agentUnread.mark('m', 'a4', AlertKind.failed);
      await ask(app, 'b0', machine: 'b', words: 'Delete the old table?');
      await ask(app, 'b0', machine: 'c', words: 'Publish the notes?');
      await mount(tester, app);
      await tester.tap(bell);
      await tester.pumpAndSettle();
      expect(
        said(tester, 'a0'),
        'Which port should the server use? · Test host  harness  main',
      );
      expect(said(tester, 'a1'), 'Trust this folder? · Test host');
      expect(said(tester, 'a2'), 'Needs you · Test host');
      expect(said(tester, 'a3'), 'Test host');
      expect(said(tester, 'a4'), 'Test host');
      expect(
        said(tester, 'b0', machine: 'b'),
        startsWith('Delete the old table? · MacBook Pro'),
      );
      expect(
        said(tester, 'b0', machine: 'c'),
        startsWith('Publish the notes? · Dell'),
      );

      // The next question takes its place; one answered on another device
      // leaves with its entry.
      await close(app, 'a0');
      await ask(app, 'a0', id: 'next', words: 'Run the tests now?');
      await close(app, 'b0', machine: 'b');
      await tester.pumpAndSettle();
      expect(
        said(tester, 'a0'),
        'Run the tests now? · Test host  harness  main',
      );
      expect(find.byKey(const ValueKey('notification:b/b0')), findsNothing);
      // A late close of the first takes nothing of the next.
      await close(app, 'a0');
      await tester.pumpAndSettle();
      expect(
        said(tester, 'a0'),
        'Run the tests now? · Test host  harness  main',
      );
      expect(find.textContaining('Delete the old table?'), findsNothing);
      // A result that came after the question leaves where alone.
      app.agentUnread.mark('m', 'a1', AlertKind.done);
      expect(said(tester, 'a1'), 'Trust this folder? · Test host');
      await close(app, 'a1');
      await tester.pumpAndSettle();
      expect(said(tester, 'a1'), 'Test host');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    testWidgets('in one line, cut at its end', (tester) async {
      final app = createApp(connected: true);
      await ask(
        app,
        'a0',
        words: 'Two ways to go:\n\n  1.  Keep the cache\r\n\t2. Drop it\u2028Which?',
      );
      final long = 'Should the server keep the old sessions? ' * 8;
      await ask(app, 'a1', words: long);
      final machine = app.stateOf('m')!;
      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'a1'
              ? const Agent(
                  id: 'a1',
                  name: 'Keep the sessions of the old server for a week',
                  terminalAvailable: true,
                  project: AgentProject(
                    name: 'harness',
                    cwd: '/work/h',
                    branch: 'main',
                  ),
                )
              : agent,
      ];
      await mount(tester, app);
      await tester.tap(bell);
      await tester.pumpAndSettle();
      expect(
        said(tester, 'a0'),
        'Two ways to go: 1. Keep the cache 2. Drop it Which? · Test host',
      );
      final line = said(tester, 'a1');
      expect(line, '${long.trim()} · Test host  harness  main');
      final (:name, place: _, :need) = entryDrawn(tester, row('a1'));
      expect(need!.didExceedMaxLines, isTrue);
      expect(need.overflow, TextOverflow.ellipsis);
      // Its long name ends in `…`, before the whole place.
      expect(name.didExceedMaxLines, isTrue);
      expect(name.overflow, TextOverflow.ellipsis);
      expectPlaceWhole(tester, row('a1'), ' · Test host  harness  main');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    // The place always shows, and the need has a line of its own (#5745).
    for (final (width, scale) in const [
      (440.0, 1.0),
      (440.0, 2.0),
      (320.0, 1.0),
    ]) {
      testWidgets('under its name and its place, $width wide with text at '
          '$scale', (tester) async {
        final app = createApp(connected: true);
        addTearDown(app.dispose);
        const long =
            'Which port should the server use when the old one is '
            'taken by another service on this computer?';
        const longName =
            'Move the photographs of the observatory to the new '
            'server';
        const longPlace = AgentProject(
          name: 'the-website-of-the-observatory',
          cwd: '/work/site',
          branch: 'a-new-home-for-the-photographs',
        );
        app.stateOf('m')!
          ..agents = [
            for (final (i, name) in const [
              'Agent 0',
              longName,
              longName,
              'Agent 3',
              'Agent 4',
            ].indexed)
              Agent(id: 'a$i', name: name, terminalAvailable: true),
          ]
          ..localProjects = const {
            'a1': AgentProject(name: 'web', cwd: '/work/web'),
            'a2': longPlace,
            'a3': longPlace,
          };
        await ask(app, 'a0', words: long);
        await ask(app, 'a1', words: 'Go?');
        await ask(app, 'a2', words: long);
        await ask(app, 'a3', words: 'Go?');
        app.agentUnread.mark('m', 'a4', AlertKind.done);
        await tester.pumpWidget(
          MaterialApp(
            theme: grid.buildAppTheme(brightness: Brightness.dark),
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: TextScaler.linear(scale)),
              child: child!,
            ),
            home: Scaffold(
              body: Align(
                alignment: Alignment.topLeft,
                child: SizedBox(
                  width: width,
                  child: NotificationInbox(
                    app: app,
                    onOpen: (_) async => false,
                    onClose: () {},
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);

        // What a line has, between the row's left and the mark.
        final left = tester.getRect(row('a0')).left + 12;
        final room = tester
            .getSize(
              find
                  .descendant(of: row('a0'), matching: find.byType(Tooltip))
                  .first,
            )
            .width;
        // The most that a letter which did not fit leaves empty.
        final letter = 16 * scale;
        final end = inInclusiveRange(left + room - letter, left + room + .01);
        double baseline(RenderParagraph text) =>
            drawnRect(text).top +
            text.getDryBaseline(text.constraints, TextBaseline.alphabetic)!;

        // With no need, where it is stands under the name.
        final quiet = entryDrawn(tester, row('a4'));
        expect(quiet.need, isNull);
        expect(quiet.place.text.toPlainText(), 'Test host');
        expect(drawnRect(quiet.place).left, left);
        expect(
          drawnRect(quiet.place).top,
          greaterThanOrEqualTo(drawnRect(quiet.name).bottom),
        );

        /// [agent]'s entry: the place right after the name and on its
        /// baseline, the need under both.
        ({RenderParagraph name, RenderParagraph place, RenderParagraph need})
        drawn(String agent) {
          final (:name, :place, :need) = entryDrawn(tester, row(agent));
          expect(need, isNotNull);
          expect(place.text.toPlainText(), startsWith(' · Test host'));
          expect(drawnRect(name).left, left);
          expect(
            drawnRect(place).left,
            moreOrLessEquals(drawnRect(name).right, epsilon: .01),
          );
          expect(
            baseline(place),
            moreOrLessEquals(baseline(name), epsilon: .01),
          );
          expect(place.text.style, quiet.place.text.style);
          expect(name.text.style, quiet.name.text.style);
          expect(need!.text.style, quiet.place.text.style);
          expect(drawnRect(need).left, left);
          // As tall as one with no need, its lines where that one has them.
          final entry = tester.getRect(row(agent));
          final other = tester.getRect(row('a4'));
          expect(entry.height, other.height);
          for (final (its, others) in [
            (name, quiet.name),
            (need, quiet.place),
          ]) {
            expect(
              drawnRect(its).top - entry.top,
              moreOrLessEquals(drawnRect(others).top - other.top, epsilon: 1),
            );
          }
          for (final text in [name, place, need]) {
            expect(text.overflow, TextOverflow.ellipsis);
          }
          return (name: name, place: place, need: need);
        }

        // A long question has its whole line; a short name is directly
        // followed by its place.
        var (:name, :place, :need) = drawn('a0');
        expect(need.text.toPlainText(), long);
        expect(need.didExceedMaxLines, isTrue);
        expect(drawnRect(need).right, end);
        expect(name.didExceedMaxLines, isFalse);
        expectPlaceWhole(tester, row('a0'), ' · Test host');

        // A long name is cut before its place.
        (:name, :place, :need) = drawn('a1');
        expect(name.didExceedMaxLines, isTrue);
        expectPlaceWhole(tester, row('a1'), ' · Test host  web');
        expect(drawnRect(place).right, end);
        expect(need.didExceedMaxLines, isFalse);

        // A long place leaves a long name a third of the line.
        (:name, :place, :need) = drawn('a2');
        expect(name.didExceedMaxLines, isTrue);
        expect(place.didExceedMaxLines, isTrue);
        expect(name.size.width, greaterThan(room / 3 - letter));
        expect(place.size.width, greaterThan(room * 2 / 3 - letter));
        expect(drawnRect(place).right, end);

        // And has all that a short one leaves.
        (:name, :place, :need) = drawn('a3');
        expect(name.didExceedMaxLines, isFalse);
        expect(place.didExceedMaxLines, isTrue);
        expect(drawnRect(place).right, end);

        // Read once, and whole.
        expect(
          find.bySemanticsLabel('Agent 0, Needs input, $long · Test host'),
          findsOneWidget,
        );
        expect(
          find.bySemanticsLabel(RegExp('Which port.*Test host\$')),
          findsOneWidget,
        );
        expect(find.bySemanticsLabel(RegExp('^Which port|^ ·')), findsNothing);
      });
    }

    test('with nothing in its words that redraws a line', () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      for (final (words, shown) in [
        // What turns the direction would turn the computer's name too.
        ('\u202Egnihtyreve eteled?', 'gnihtyreve eteled?'),
        ('a\u2066b\u2069\u200E\u200F\u061Cc', 'abc'),
        ('Go\u0085on\x1B[1m \x07\x00now?', 'Go on[1m now?'),
        ('Keep \u202A\n it?', 'Keep it?'),
        ('Is 👩‍💻 می‌خواهم right?', 'Is 👩‍💻 می‌خواهم right?'),
        ('\u200B', 'Needs you'),
        ('\u202E \u200D', 'Needs you'),
      ]) {
        await ask(app, 'a0', id: words, words: words);
        expect(notificationInbox(app).single.need, shown);
        // The dial is given them as they came.
        expect(app.questionFor('m', 'a0')!.line, words);
      }
    });

    // The bell counts entries each time the workspace is drawn.
    test('made one line once, and no more of it than is read out', () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      await ask(app, 'a0', words: 'Keep  the 長い one? ' * 1000);
      final need = notificationInbox(app).single.need!;
      expect(need, startsWith('Keep the 長い one? Keep the'));
      expect(need, endsWith('…'));
      expect(need.length, inInclusiveRange(1500, 2001));
      expect(notificationInbox(app).single.need, same(need));
    });

    // The pane has the rest; a screen reader is told all of it.
    testWidgets('a very long one fits its tooltip, in whole lines', (
      tester,
    ) async {
      final app = createApp(connected: true);
      app.adoptSessionForTest(terminal('a9', []));
      final long = '長い質問です👩‍💻' * 2000;
      await ask(app, 'a0', words: long);
      await mount(tester, app);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      for (final (size, scale) in const [
        (Size(1280, 800), 1.0),
        (Size(1280, 800), 2.0),
        (Size(880, 560), 1.0),
        (Size(880, 560), 2.0),
        (Size(640, 480), 1.0),
      ]) {
        tester.view.physicalSize = size;
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        await tester.pumpAndSettle();
        await tester.tap(bell);
        await tester.pumpAndSettle();
        final entry = entryDrawn(tester, row('a0')).need!;
        expect(entry.text.toPlainText(), startsWith('長い質問です'));
        expect(
          entry.size.height,
          entry.getMaxIntrinsicHeight(entry.size.width),
          reason: 'the entry has its one line whole, at twice the size too',
        );
        final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
        await mouse.addPointer(location: Offset.zero);
        await mouse.moveTo(tester.getCenter(row('a0')));
        await tester.pump(const Duration(seconds: 1));
        await tester.pumpAndSettle();
        final tip = find.textContaining('Agent 0\n', findRichText: true);
        expect(tip, findsOneWidget);
        final drawn = tester.renderObject<RenderParagraph>(tip);
        // Where its agent is comes before what can be cut.
        const start = 'Agent 0\nTest host\n';
        expect(drawn.text.toPlainText(), startsWith('$start長い質問です'));
        expect(
          drawn
              .getBoxesForSelection(
                const TextSelection(baseOffset: 0, extentOffset: start.length),
              )
              .map((box) => box.bottom),
          everyElement(lessThanOrEqualTo(drawn.size.height)),
        );
        // No line is sliced, and the last one shown ends with `…`.
        expect(drawn.didExceedMaxLines, isTrue);
        expect(drawn.overflow, TextOverflow.ellipsis);
        expect(
          drawn.size.height,
          drawn.getMaxIntrinsicHeight(drawn.size.width),
        );
        final box = tester.getRect(
          find.ancestor(of: tip, matching: find.byType(DecoratedBox)).first,
        );
        expect(box.height, lessThanOrEqualTo(size.height / 3));
        expect(box.width, lessThanOrEqualTo(420));
        expect(box.top, greaterThanOrEqualTo(0));
        expect(box.bottom, lessThanOrEqualTo(size.height));
        if (scale == 1) {
          final line = find
              .descendant(
                of: row('a0'),
                matching: find.textContaining('長い質問です'),
              )
              .first;
          expect(box.overlaps(tester.getRect(line)), isFalse);
        }
        expect(tester.takeException(), isNull);
        expect(
          tester
              .widget<Semantics>(
                find
                    .ancestor(of: row('a0'), matching: find.byType(Semantics))
                    .first,
              )
              .properties
              .label,
          contains(long.substring(0, 1900)),
        );
        await mouse.removePointer();
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
      }
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
  });

  // The menu bar's Mark all read, moved into the view (#5341): opening the
  // inbox or reading one row clears only that row.
  testWidgets('Mark read reads every row, and an empty list offers none', (
    tester,
  ) async {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    app.agentUnread.mark('m', 'a0', AlertKind.failed);
    app.agentUnread.mark('m', 'a1', AlertKind.done);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => unawaited(
                showNotificationInbox(
                  context,
                  app: app,
                  onOpen: (_) async => false,
                ),
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    expect(app.agentUnread.count, 2, reason: 'opening reads nothing');
    await tester.tap(find.widgetWithText(TextButton, 'Mark read'));
    await tester.pumpAndSettle();
    expect(app.agentUnread.count, 0);
    expect(row('a0'), findsNothing);
    expect(inbox, findsOneWidget, reason: 'the inbox stays open');
    expect(find.text('Mark read'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  // As the menu bar's Mark all read did: what was drawn, not what arrived since.
  testWidgets('Mark read leaves a result that arrived after the list was '
      'drawn, and keeps the keyboard', (tester) async {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    app.agentUnread.mark('m', 'a0', AlertKind.done);
    app.agentUnread.mark('m', 'a1', AlertKind.done);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => unawaited(
                showNotificationInbox(
                  context,
                  app: app,
                  onOpen: (_) async => false,
                ),
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    // A newer result for a0, and a first one for a2, before the next frame
    // draws them.
    app.agentUnread.mark('m', 'a0', AlertKind.failed);
    app.agentUnread.mark('m', 'a2', AlertKind.done);
    await tester.tap(find.widgetWithText(TextButton, 'Mark read'));
    await tester.pumpAndSettle();
    expect(app.agentUnread.kindFor('m', 'a0'), AlertKind.failed);
    expect(app.agentUnread.kindFor('m', 'a1'), isNull);
    expect(app.agentUnread.kindFor('m', 'a2'), AlertKind.done);

    // From the keyboard: Mark read takes the last rows and itself away, and
    // the keys stay in the list.
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
    expect(
      FocusManager.instance.primaryFocus?.debugLabel,
      isNot('Notifications'),
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(app.agentUnread.count, 0);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'Notifications');
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'unavailable rows remain, navigation failure retains unread, and new rows append',
    (tester) async {
      final app = createApp(connected: true);
      app.agentUnread.mark('m', 'a0', AlertKind.failed);
      app.agentUnread.mark('m', 'a1', AlertKind.done);
      var attempts = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () => unawaited(
                  showNotificationInbox(
                    context,
                    app: app,
                    onOpen: (_) async {
                      attempts++;
                      return false;
                    },
                  ),
                ),
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      final top = tester.getTopLeft(row('a1'));
      app.agentUnread.mark('m', 'a2', AlertKind.done);
      await tester.pump();
      expect(
        tester.getTopLeft(row('a1')),
        top,
        reason: 'arrivals cannot move a row under the pointer',
      );
      expect(
        tester.getTopLeft(row('a2')).dy,
        greaterThan(tester.getTopLeft(row('a0')).dy),
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(attempts, 1);
      expect(
        find.text('Could not open this harness. Try again.'),
        findsOneWidget,
      );
      expect(app.agentUnread.kindFor('m', 'a0'), AlertKind.failed);
      app.stateOf('m')!.nodeOnline = false;
      app.agentUnread.mark('m', 'a3', AlertKind.done);
      await tester.pump();
      expect(find.text('⊘'), findsWidgets);
      expect(find.byTooltip('Failed · Offline'), findsOneWidget);
      await tester.tap(row('a0'));
      await tester.pump();
      expect(attempts, 1, reason: 'offline notification cannot navigate');
      // Mark read, then the close control.
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(
        inbox,
        findsNothing,
        reason: 'the close control remains keyboard accessible',
      );
      expect(app.agentUnread.count, 4);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  testWidgets('nine notifications fit the toolbar popup and narrow windows', (
    tester,
  ) async {
    final app = createApp(connected: true);
    app.renameSwarm(app.activeSwarmId, 'desktop');
    app.adoptSessionForTest(terminal('a69', [])..agentName = 'Desktop polish');
    final machine = app.stateOf('m')!;
    const names = [
      'Authentication',
      'Documentation',
      'Reconnect tests',
      'Linux build',
      'Desktop layout',
      'Search results',
      'Device firmware',
      'API integration',
      'Release notes',
    ];
    machine.agents = [
      ...machine.agents.where(
        (a) => !names.asMap().containsKey(int.tryParse(a.id.substring(1))),
      ),
      for (var i = 0; i < names.length; i++)
        Agent(
          id: 'a$i',
          name: names[i],
          engine: 'codex',
          terminalAvailable: true,
          project: AgentProject(
            name: 'preview-$i',
            cwd: '/work/preview-$i',
            root: '/work/preview-$i',
            remote: 'https://github.com/example/openharness.git',
            branch: names[i].toLowerCase().replaceAll(' ', '-'),
          ),
        ),
    ];
    for (var i = 0; i < 9; i++) {
      final kind = i < 2
          ? AlertKind.done
          : i < 4
          ? AlertKind.failed
          : AlertKind.needsYou;
      app.agentUnread.mark('m', 'a$i', kind);
      if (i >= 4) {
        machine.blockedAgents['a$i'] = waitingQuestion(
          'a$i',
          prompt: 'Which approach should I use?',
        );
      }
    }
    await mount(tester, app);
    await tester.tap(bell);
    await tester.pumpAndSettle();
    expect(find.text('Notifications'), findsOneWidget);
    expect(
      find.descendant(of: inbox, matching: find.text('9')),
      findsOneWidget,
    );
    expect(find.byTooltip('Close notifications'), findsOneWidget);
    expect(tester.getSize(inbox).width, 440);
    expect(find.byTooltip('Needs input'), findsWidgets);
    expect(find.byTooltip('Failed'), findsWidgets);
    expect(
      entryWords(tester, row('a8')),
      'Which approach should I use? · Test host  openharness  release-notes',
    );
    expect(tester.takeException(), isNull);
    if (capture != null) {
      await tester.runAsync(() => Directory(capture).create(recursive: true));
      await captureWorkspace(tester, '$capture/desktop-notifications.png');
    }
    tester.view.physicalSize = const Size(640, 480);
    terminalThemeStore.value = TerminalThemeChoice.tango;
    await tester.pump();
    expect(tester.takeException(), isNull);
    // Keyboard navigation scrolls all the way to the last result.
    for (var i = 0; i < 9; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
    }
    await tester.pumpAndSettle();
    expect(row('a0').hitTestable(), findsOneWidget);
    if (capture != null) {
      await captureWorkspace(
        tester,
        '$capture/desktop-notifications-narrow.png',
      );
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    terminalThemeStore.value = TerminalThemeChoice.matchApp;
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  for (final brightness in Brightness.values) {
    testWidgets(
      'desktop inbox fits enlarged text and live states in ${brightness.name}',
      (tester) async {
        final app = createApp(connected: true);
        addTearDown(app.dispose);
        final oldBrightness = grid.AppTheme.brightness.value;
        final oldFont = terminalFontStore.value;
        addTearDown(() {
          grid.AppTheme.brightness.value = oldBrightness;
          terminalFontStore.value = oldFont;
        });
        grid.AppTheme.brightness.value = brightness;
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(480, 420);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.view.resetPhysicalSize);
        final machine = app.stateOf('m')!;
        machine.agents = const [
          Agent(
            id: 'a0',
            name: 'Review the long onboarding flow for the product website',
            terminalAvailable: true,
            project: AgentProject(
              name: 'product-website',
              cwd: '/work/product-website',
              branch: 'onboarding-review',
            ),
          ),
          Agent(
            id: 'a1',
            name: 'Choose a homepage direction',
            terminalAvailable: true,
            project: AgentProject(
              name: 'website',
              cwd: '/work/website',
              branch: 'new-home',
            ),
          ),
        ];
        app.agentUnread.mark('m', 'a0', AlertKind.done);
        machine.blockedAgents['a1'] = waitingQuestion('a1');
        app.agentUnread.mark('m', 'a1', AlertKind.needsYou);
        await tester.pumpWidget(
          MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: grid.buildAppTheme(brightness: brightness),
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: const TextScaler.linear(1.6)),
              child: child!,
            ),
            home: Builder(
              builder: (context) => Scaffold(
                body: TextButton(
                  onPressed: () => unawaited(
                    showNotificationInbox(
                      context,
                      app: app,
                      topInset: 40,
                      onOpen: (_) async => false,
                    ),
                  ),
                  child: const Text('Open inbox'),
                ),
              ),
            ),
          ),
        );
        await tester.tap(find.text('Open inbox'));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(tester.getRect(inbox).right, 464);
        expect(tester.getRect(inbox).top, 56);
        expect(tester.getSize(inbox).width, 440);
        // A titlebar dropdown: the shared menu surface is its one rim, with
        // no Dialog route around it.
        expect(find.byKey(const ValueKey('pane-menu-surface')), findsOneWidget);
        expect(find.byType(DesktopDialogSurface), findsNothing);
        expect(find.byType(Dialog), findsNothing);
        expect(app.agentUnread.count, 2);
        final title = tester.widget<Text>(
          find.text('Choose a homepage direction'),
        );
        expect(title.style!.fontFamily, grid.AppType.sansFamily);
        final header = tester.widget<Text>(find.text('Notifications'));
        expect(header.style!.fontFamily, grid.AppType.sansFamily);
        final before = tester.getSize(inbox);
        final rowBefore = tester.getSize(row('a0'));
        terminalFontStore.value = oldFont.copyWith(fontSize: 30);
        await tester.pumpAndSettle();
        expect(tester.getSize(inbox), before);
        expect(tester.getSize(row('a0')), rowBefore);

        if (capture != null) {
          await tester.runAsync(
            () => Directory(capture).create(recursive: true),
          );
          await captureWorkspace(
            tester,
            '$capture/desktop-notifications-${brightness.name}-enlarged.png',
          );
        }
        await tester.tap(row('a0'));
        await tester.pumpAndSettle();
        expect(
          find.text('Could not open this harness. Try again.'),
          findsOneWidget,
        );
        expect(app.agentUnread.count, 2);
        expect(tester.takeException(), isNull);
        if (capture != null) {
          await captureWorkspace(
            tester,
            '$capture/desktop-notifications-${brightness.name}-error.png',
          );
        }
        machine.blockedAgents.clear();
        app.agentUnread.clearAll();
        await tester.pumpAndSettle();
        // An empty list shows nothing: the heading and its close alone,
        // which a screen reader hears as none.
        expect(find.text('No notifications'), findsNothing);
        expect(
          find.descendant(of: inbox, matching: find.byType(Divider)),
          findsNothing,
        );
        expect(find.text('Notifications'), findsOneWidget);
        // Nothing under the heading: the popover ends with its padding.
        expect(
          tester.getRect(inbox).bottom -
              tester.getRect(find.byTooltip('Close notifications')).bottom,
          lessThanOrEqualTo(24),
        );
        final semantics = tester.ensureSemantics();
        expect(find.bySemanticsLabel('Notifications, none'), findsOneWidget);
        semantics.dispose();
        expect(
          find.text('Could not open this harness. Try again.'),
          findsNothing,
        );
        expect(find.byTooltip('Close notifications'), findsOneWidget);
        expect(tester.takeException(), isNull);
        if (capture != null) {
          await captureWorkspace(
            tester,
            '$capture/desktop-notifications-${brightness.name}-empty.png',
          );
        }
        // A new one arriving is not under the last one's failure.
        app.agentUnread.mark('m', 'a0', AlertKind.done);
        await tester.pumpAndSettle();
        expect(row('a0'), findsOneWidget);
        expect(
          find.text('Could not open this harness. Try again.'),
          findsNothing,
        );
        await tester.tap(find.byTooltip('Close notifications'));
        await tester.pumpAndSettle();
        expect(inbox, findsNothing);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
}
