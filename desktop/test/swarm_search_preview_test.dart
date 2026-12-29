import 'support/open_harness.dart';

import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/swarm_search.dart';
import 'package:harness/terminal/terminal_text.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/swarm_switcher.dart';
import 'package:harness/widgets/harness_activity_mark.dart';

import 'keymap_host_test.dart' show MemoryKeymap, key;
import 'keymap_runtime_test.dart' as configured;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;
import 'support/real_fonts.dart';

Future<void> seedPreviews(AppNotifier app) async {
  final machine = app.machineStates['m']!;
  machine.nodeOnline = true;
  machine.connectionStatus = ConnectionStatus.connected;
  machine.agents = [
    for (final (id, name, engine) in [
      ('a0', 'Checkout retries', 'codex'),
      ('a1', 'Search experience', 'claude'),
      ('a2', 'Workspace sync', 'codex'),
    ])
      Agent(
        id: id,
        sessionId: 'session-$id',
        name: name,
        engine: engine,
        terminalAvailable: true,
        lastActivityAt: DateTime.now().subtract(const Duration(minutes: 33)),
        project: AgentProject(
          name: id == 'a0' ? 'storefront' : 'workbench',
          cwd: '/work/${id == 'a0' ? 'storefront' : 'workbench'}',
          branch: 'feat/${id == 'a0' ? 'safe-retries' : 'search'}',
        ),
      ),
  ];
  Future<void> event(String id, String type, Map<String, dynamic> payload) =>
      app.handleEventForTest('m', {
        'type': type,
        'payload': {'agentId': id, 'sessionId': 'session-$id', ...payload},
      });
  await event('a0', 'turn_started', {
    'userMessage':
        'Prevent duplicate charges when a checkout request is retried.',
  });
  await event('a0', 'text_delta', {
    'content': 'Payment retries now reuse the same idempotency key.\n\n**Verified**\n- A timed-out checkout can be retried safely.\n- The original receipt is preserved.\n- All 24 payment tests pass.',
  });
  await event('a0', 'turn_ended', {});
  await event('a1', 'turn_started', {
    'userMessage': 'Show the current task and latest result when selecting a workspace. Keep keyboard navigation fast.',
  });
  await event('a1', 'text_delta', {
    'content': 'The cached preview is connected. I’m checking keyboard focus and resizing at narrow window widths.',
  });
  await event('a1', 'tool_start', {'tool': 'Read'});
  await event('a2', 'turn_started', {
    'userMessage': 'Keep shared workspaces in sync across both machines.',
  });
  await event('a2', 'commander_question', {
    'requestId': 'q',
    'questions': [
      {
        'q': 'Should a workspace reopen its last layout on another machine?',
        'options': ['Restore the layout', 'Start with one pane'],
      },
    ],
  });
}

void main() {
  setUpAll(() async {
    await loadRealFonts();
    await (FontLoader(
      'MaterialIcons',
    )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
    await (FontLoader('packages/lucide_icons_flutter/Lucide')..addFont(
          rootBundle.load('packages/lucide_icons_flutter/assets/lucide.ttf'),
        ))
        .load();
    await (FontLoader('packages/lucide_icons_flutter/Lucide400')..addFont(
          rootBundle.load(
            'packages/lucide_icons_flutter/assets/build_font/LucideVariable-w400.ttf',
          ),
        ))
        .load();
  });

  testWidgets(
    'standalone keys and replacement searches own their preview scroll',
    (tester) async {
      final app = createApp();
      await seedPreviews(app);
      await app.handleEventForTest('m', {
        'type': 'turn_started',
        'payload': {'agentId': 'a0', 'sessionId': 'session-a0'},
      });
      await app.handleEventForTest('m', {
        'type': 'text_delta',
        'payload': {
          'agentId': 'a0',
          'sessionId': 'session-a0',
          'content': List.generate(80, (i) => 'Preview line $i').join('\n'),
        },
      });
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'payload': {'agentId': 'a0', 'sessionId': 'session-a0'},
      });
      final first = SwarmSearchController(app, const [], adding: true)
        ..setQuery('Checkout retries');
      final second = SwarmSearchController(app, const [], adding: true)
        ..setQuery('Checkout retries');
      final editor = TextEditingController(text: first.query);
      final focus = FocusNode();
      addTearDown(() {
        focus.dispose();
        editor.dispose();
      });
      Future<void> show(SwarmSearchController search) => tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SwarmSearchKeys(
              search: search,
              editing: editor,
              onChoose: (_) {},
              onClose: () {},
              child: Column(
                children: [
                  TextField(
                    controller: editor,
                    focusNode: focus,
                    autofocus: true,
                  ),
                  Expanded(
                    child: SwarmSearchResults(
                      search: search,
                      terminal: true,
                      bios: true,
                      onChoose: (_) {},
                      onRefocus: focus.requestFocus,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      ScrollPosition preview() => tester
          .state<ScrollableState>(
            find
                .descendant(
                  of: find.byKey(const ValueKey('swarm-search-preview')),
                  matching: find.byType(Scrollable),
                )
                .first,
          )
          .position;
      await show(first);
      await tester.pumpAndSettle();
      final cell = terminalCellSizeOf(tester.element(find.byType(TextField)));
      await key(tester, LogicalKeyboardKey.arrowDown, shift: true);
      expect(preview().pixels, closeTo(cell.height, .01));
      await key(tester, LogicalKeyboardKey.arrowUp, shift: true);
      expect(preview().pixels, 0);
      await key(tester, LogicalKeyboardKey.pageDown);
      expect(first.resultPage.value, 1);
      expect(preview().pixels, 0);
      await key(tester, LogicalKeyboardKey.pageUp);
      expect(first.resultPage.value, 0);
      await key(tester, LogicalKeyboardKey.arrowDown, shift: true);
      expect(preview().pixels, greaterThan(0));
      await show(second);
      await tester.pumpAndSettle();
      expect(preview().pixels, 0);
      first.scrollPreview(1);
      expect(preview().pixels, 0);
      second.scrollPreview(1);
      expect(preview().pixels, closeTo(cell.height, .01));
      expect(editor.text, 'Checkout retries');
      expect(focus.hasFocus, isTrue);
      await tester.pumpWidget(const SizedBox());
      first.dispose();
      second.dispose();
      app.dispose();
    },
  );

  testWidgets('offline previews retain text without claiming to work or wait', (
    tester,
  ) async {
    final app = createApp();
    await seedPreviews(app);
    app.adoptSessionForTest(terminal('a69', []));
    await mount(tester, app);
    await openHarnessPicker(tester);
    final field = find.byKey(const ValueKey('swarm-search-input'));
    await tester.enterText(field, 'Workspace sync');
    await tester.pump();
    expect(find.text('Needs you'), findsOneWidget);
    app.machineStates['m']!.connectionStatus = ConnectionStatus.disconnected;
    app.notifyListeners();
    await tester.pump();
    expect(
      find.textContaining('Not connected', findRichText: true),
      findsOneWidget,
    );
    expect(
      find.byWidgetPredicate(
        (widget) =>
            widget is ActivityMark &&
            widget.activity == HarnessActivity.offline,
      ),
      findsOneWidget,
    );
    expect(find.text('Needs you'), findsNothing);
    expect(
      find.textContaining('Keep shared workspaces in sync'),
      findsOneWidget,
    );
    expect(find.textContaining('Saved text'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('a dialog\'s Needs you box has no empty body (#5479)', (
    tester,
  ) async {
    final app = createApp();
    await seedPreviews(app);
    // The question goes; an engine's own dialog takes its place. An older
    // daemon sends its kind alone, so the body reads Needs you (#5694).
    await app.handleEventForTest('m', {
      'type': 'commander_question_close',
      'payload': {'agentId': 'a2', 'sessionId': 'session-a2', 'requestId': 'q'},
    });
    await app.handleEventForTest('m', {
      'type': 'commander_question',
      'payload': {
        'agentId': 'a2',
        'sessionId': 'session-a2',
        'requestId': 'd_x',
        'questions': <dynamic>[],
        'dialog': 'account',
      },
    });
    app.adoptSessionForTest(terminal('a69', []));
    await mount(tester, app);
    await openHarnessPicker(tester);
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      'Workspace sync',
    );
    await tester.pump();
    Finder inPreview(Finder matching) => find.descendant(
      of: find.byKey(const ValueKey('swarm-search-preview')),
      matching: matching,
    );
    final emptyBody = inPreview(
      find.byWidgetPredicate(
        (widget) => widget is Text && widget.data?.trim() == '',
      ),
    );
    expect(find.text('Needs you'), findsOneWidget);
    expect(emptyBody, findsNothing);
    // Its project's preview lists the agent in short, with no empty excerpt.
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      '#workbench',
    );
    await tester.pump();
    expect(inPreview(find.text('2 harnesses')), findsOneWidget);
    expect(emptyBody, findsNothing);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('an agent stopped at its limit reads Needs you, as in the List '
      '(#6170)', (tester) async {
    final app = createApp();
    await seedPreviews(app);
    await app.handleEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': 'a0',
          'sessionId': 'session-a0',
          'name': 'Checkout retries',
          'engine': 'codex',
          'terminal': {'available': true},
          'accountState': {'show': 'choice', 'stop': 'stop-1'},
        },
      },
    });
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.needsInput);
    app.adoptSessionForTest(terminal('a69', []));
    await mount(tester, app);
    await openHarnessPicker(tester);
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      'Checkout retries',
    );
    await tester.pump();
    final state = find.descendant(
      of: find.byKey(const ValueKey('swarm-search-preview')),
      matching: find.textContaining('Needs you'),
    );
    expect(state, findsOneWidget);
    // The state's own part of the line, in the ink of a question that waits.
    final word = (tester.widget<Text>(state).textSpan! as TextSpan).children!
        .whereType<TextSpan>()
        .firstWhere((span) => span.text!.startsWith('Needs you'));
    expect(word.style?.color, grid.AppPalette.warn);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('a dialog\'s Needs you box reads its line (#5694)', (
    tester,
  ) async {
    final app = createApp();
    await seedPreviews(app);
    await app.handleEventForTest('m', {
      'type': 'commander_question_close',
      'payload': {'agentId': 'a2', 'sessionId': 'session-a2', 'requestId': 'q'},
    });
    await app.handleEventForTest('m', {
      'type': 'commander_question',
      'payload': {
        'agentId': 'a2',
        'sessionId': 'session-a2',
        'requestId': 'd_x',
        'questions': <dynamic>[],
        'dialog': 'trust',
        'line': 'Trust this folder?',
      },
    });
    app.adoptSessionForTest(terminal('a69', []));
    await mount(tester, app);
    await openHarnessPicker(tester);
    Finder inPreview(Finder matching) => find.descendant(
      of: find.byKey(const ValueKey('swarm-search-preview')),
      matching: matching,
    );
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      'Workspace sync',
    );
    await tester.pump();
    expect(inPreview(find.text('Needs you')), findsOneWidget);
    expect(inPreview(find.text('Trust this folder?')), findsOneWidget);
    // Its project's preview gives the agent the same words as its excerpt.
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      '#workbench',
    );
    await tester.pump();
    expect(inPreview(find.text('Trust this folder?')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
  for (final mapping in ['fallback', 'default', 'remapped']) {
    testWidgets('fzf paging moves the result list ($mapping)', (tester) async {
      final app = createApp();
      await seedPreviews(app);
      app.machineStates['m']!.agents.addAll([
        for (var i = 0; i < 60; i++)
          Agent(
            id: 'test-$i',
            name: 'Checkout test $i',
            terminalAvailable: true,
          ),
      ]);
      await app.handleEventForTest('m', {
        'type': 'text_delta',
        'payload': {
          'agentId': 'a0',
          'sessionId': 'session-a0',
          'content': List.generate(
            80,
            (i) => 'Saved checkout response line $i.',
          ).join('\n'),
        },
      });
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'payload': {'agentId': 'a0', 'sessionId': 'session-a0'},
      });
      app.adoptSessionForTest(terminal('a69', []));
      final map = MemoryKeymap();
      final remapped = mapping == 'remapped';
      if (remapped) {
        map.apply('''{"bindings":[
          {"keys":"pagedown","command":null,"when":"picker"},
          {"keys":"pageup","command":null,"when":"picker"},
          {"keys":"alt+j","command":"picker.page_down","when":"picker"},
          {"keys":"alt+k","command":"picker.page_up","when":"picker"}
        ]}''');
      }
      if (mapping == 'fallback') {
        await mount(tester, app);
      } else {
        await configured.mount(tester, app, map);
      }
      await key(tester, LogicalKeyboardKey.keyP, cmd: true);
      final field = find.byKey(const ValueKey('swarm-search-input'));
      await tester.enterText(field, 'Checkout');
      await tester.pump();
      final search = tester
          .widget<SwarmSearchResults>(find.byType(SwarmSearchResults))
          .search;
      final editor = tester.widget<TextField>(field);
      final editing = editor.controller!.value;
      final first = search.cursor;
      ScrollPosition preview() => tester
          .widget<Scrollbar>(
            find.descendant(
              of: find.byKey(const ValueKey('swarm-search-preview')),
              matching: find.byType(Scrollbar),
            ),
          )
          .controller!
          .position;
      expect(preview().maxScrollExtent, greaterThan(0));
      await key(tester, LogicalKeyboardKey.arrowDown, shift: true);
      expect(preview().pixels, greaterThan(0));
      expect(search.cursor, first);
      if (remapped) {
        await key(tester, LogicalKeyboardKey.pageDown);
        expect(search.cursor, first);
      }
      Future<void> page({bool up = false}) => key(
        tester,
        remapped
            ? (up ? LogicalKeyboardKey.keyK : LogicalKeyboardKey.keyJ)
            : (up ? LogicalKeyboardKey.pageUp : LogicalKeyboardKey.pageDown),
        alt: remapped,
      );
      await page();
      expect(search.cursor, greaterThan(first + 1));
      expect(preview().pixels, 0);
      expect(editor.controller!.value, editing);
      expect(editor.focusNode!.hasFocus, isTrue);
      await page(up: true);
      expect(search.cursor, first);
      expect(preview().pixels, 0);
      // Existing custom preview-page commands still page their own pane.
      search.page(1);
      expect(
        preview().pixels,
        greaterThan(terminalCellSizeOf(tester.element(field)).height),
      );
      search.page(-1);
      expect(preview().pixels, 0);
      final selected = search.selected!.id;
      await key(tester, LogicalKeyboardKey.slash, ctrl: true);
      expect(search.hasPreview, isFalse);
      await key(tester, LogicalKeyboardKey.arrowDown, shift: true);
      expect(search.selected!.id, selected);
      await page();
      expect(search.cursor, greaterThan(first + 1));
      for (var i = 0; i < 20; i++) {
        await page();
      }
      expect(search.cursor, search.rows.length - 1);
      for (var i = 0; i < 20; i++) {
        await page(up: true);
      }
      expect(search.cursor, 0);
      expect(editor.controller!.value, editing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      map.dispose();
    });
  }
  for (final inline in [false, true]) {
    for (final mapping in ['fallback', 'default', 'remapped']) {
      testWidgets(
        'preview line scrolling retains search input and selection (inline=$inline, $mapping)',
        (tester) async {
          final app = createApp();
          await seedPreviews(app);
          // Both session and group previews must outgrow the reading area.
          app.machineStates['m']!.agents.addAll([
            for (var i = 3; i < 8; i++)
              Agent(
                id: 'paging-$i',
                name: 'Additional agent $i',
                engine: 'codex',
                terminalAvailable: true,
              ),
          ]);
          await app.handleEventForTest('m', {
            'type': 'text_delta',
            'payload': {
              'agentId': 'a0',
              'sessionId': 'session-a0',
              'content': List.generate(
                60,
                (i) => 'Existing result line $i: the saved session details.',
              ).join('\n'),
            },
          });
          await app.handleEventForTest('m', {
            'type': 'turn_ended',
            'payload': {'agentId': 'a0', 'sessionId': 'session-a0'},
          });
          final frames = <TerminalBinaryFrame>[];
          app.adoptSessionForTest(terminal('a69', frames));
          app.newSwarm();
          final map = MemoryKeymap();
          final remapped = mapping == 'remapped';
          if (remapped) {
            map.apply('''{"bindings":[
              {"keys":"shift+up","command":null,"when":"picker"},
              {"keys":"shift+down","command":null,"when":"picker"},
              {"keys":"alt+j","command":"picker.preview_down","when":"picker"},
              {"keys":"alt+k","command":"picker.preview_up","when":"picker"}
            ]}''');
          }
          if (mapping == 'fallback') {
            await mount(tester, app);
          } else {
            await configured.mount(tester, app, map);
          }
          final field = find.byKey(
            ValueKey(inline ? 'harness-start-search' : 'swarm-search-input'),
          );
          if (inline) {
            await tester.tap(field);
          } else {
            await openHarnessPicker(tester);
          }
          await tester.enterText(field, 'Checkout retries');
          await tester.pump();
          final search = tester
              .widget<SwarmSearchResults>(find.byType(SwarmSearchResults))
              .search;
          ScrollPosition previewPosition() => tester
              .widget<Scrollbar>(
                find.descendant(
                  of: find.byKey(const ValueKey('swarm-search-preview')),
                  matching: find.byType(Scrollbar),
                ),
              )
              .controller!
              .position;
          final editor = tester.widget<EditableText>(
            find.descendant(of: field, matching: find.byType(EditableText)),
          );
          final value = editor.controller.value;
          final selected = search.selected!.id;
          final listPosition = tester
              .widget<ListView>(
                find.byKey(const ValueKey('swarm-search-result-list')),
              )
              .controller!
              .position;
          final listOffset = listPosition.pixels;
          var notifications = 0;
          search.addListener(() => notifications++);
          expect(previewPosition().maxScrollExtent, greaterThan(0));
          if (remapped) {
            await key(tester, LogicalKeyboardKey.arrowDown, shift: true);
            expect(previewPosition().pixels, 0);
          }
          Future<void> page({bool up = false, bool pump = true}) async {
            final trigger = remapped
                ? up
                      ? LogicalKeyboardKey.keyK
                      : LogicalKeyboardKey.keyJ
                : up
                ? LogicalKeyboardKey.arrowUp
                : LogicalKeyboardKey.arrowDown;
            final modifier = remapped
                ? LogicalKeyboardKey.altLeft
                : LogicalKeyboardKey.shiftLeft;
            await tester.sendKeyDownEvent(modifier);
            await tester.sendKeyEvent(trigger);
            await tester.sendKeyUpEvent(modifier);
            if (pump) await tester.pump();
          }

          await page(pump: false);
          expect(
            previewPosition().pixels,
            closeTo(
              inline
                  ? terminalCellSizeOf(tester.element(field)).height
                  : MediaQuery.textScalerOf(tester.element(field)).scale(13) *
                        1.5,
              .01,
            ),
          );
          expect(search.selected!.id, selected);
          expect(editor.controller.value, value);
          expect(editor.focusNode.hasPrimaryFocus, isTrue);
          expect(listPosition.pixels, listOffset);
          expect(notifications, 0);
          await tester.pump();
          await page(up: true);
          expect(previewPosition().pixels, 0);

          // The IME owns navigation during composition; no page or accept leaks.
          editor.controller.value = value.copyWith(
            composing: TextRange(start: 0, end: value.text.length),
          );
          await page();
          expect(previewPosition().pixels, 0);
          expect(search.selected!.id, selected);
          editor.controller.value = value;
          await page();
          expect(previewPosition().pixels, greaterThan(0));

          // Switching to a group and paging before its frame uses the new
          // viewport and never retains the previous session's reading position.
          await tester.enterText(field, 'Additional agent 3');
          await page();
          expect(search.selected!.agentId, 'paging-3');
          await page(up: true);
          expect(previewPosition().pixels, 0);
          await tester.enterText(field, 'Checkout retries');
          await tester.pump();
          expect(previewPosition().pixels, 0);
          expect(editor.focusNode.hasPrimaryFocus, isTrue);
          await tester.sendKeyEvent(LogicalKeyboardKey.enter);
          await tester.pump();
          expect(app.panes.any((pane) => pane.agentId == 'a0'), isTrue);
          expect(frames, isEmpty);
          await tester.pumpWidget(const SizedBox());
          app.dispose();
          map.dispose();
        },
      );
    }
    testWidgets(
      'existing content previews are immediate and preserve search focus (inline=$inline)',
      (tester) async {
        final app = createApp();
        await seedPreviews(app);
        app.adoptSessionForTest(
          terminal('a69', [])..terminal.write('Raw terminal noise'),
        );
        app.newSwarm();
        await mount(tester, app);
        final field = find.byKey(
          ValueKey(inline ? 'harness-start-search' : 'swarm-search-input'),
        );
        if (inline) {
          await tester.tap(field);
        } else {
          await openHarnessPicker(tester);
        }
        await tester.enterText(field, 'Checkout retries');
        await tester.pump();
        expect(
          find.byKey(const ValueKey('swarm-search-preview')),
          findsOneWidget,
        );
        expect(
          find.textContaining('Payment retries now reuse'),
          findsOneWidget,
        );
        expect(find.text('Latest response'), findsOneWidget);
        expect(find.textContaining('Raw terminal noise'), findsNothing);
        final editor = tester.widget<EditableText>(
          find.descendant(of: field, matching: find.byType(EditableText)),
        );
        expect(editor.focusNode.hasFocus, isTrue);
        final list = tester.getRect(
          find.byKey(const ValueKey('swarm-search-result-list')),
        );
        final preview = tester.getRect(
          find.byKey(const ValueKey('swarm-search-preview')),
        );
        expect(preview.left, greaterThanOrEqualTo(list.right));

        await tester.enterText(field, 'Search experience');
        await tester.pump();
        expect(find.text('Current request'), findsOneWidget);
        expect(
          find.textContaining('The cached preview is connected'),
          findsOneWidget,
        );
        expect(find.textContaining('Payment retries now reuse'), findsNothing);
        expect(editor.focusNode.hasFocus, isTrue);
        await app.handleEventForTest('m', {
          'type': 'text_delta',
          'payload': {
            'agentId': 'a1',
            'sessionId': 'session-a1',
            'content': 'The current selection updates immediately.',
          },
        });
        await tester.pump(const Duration(milliseconds: 80));
        expect(
          find.text('The current selection updates immediately.'),
          findsOneWidget,
        );
        expect(editor.focusNode.hasFocus, isTrue);

        await tester.enterText(field, 'Test host');
        await tester.pump();
        final search = tester
            .widget<SwarmSearchResults>(find.byType(SwarmSearchResults))
            .search;
        expect(
          search.rows.every((row) => row.isCreate || row.agentId != null),
          isTrue,
        );
        await tester.enterText(field, 'Workspace sync');
        await tester.pump();
        expect(
          find.text(
            'Should a workspace reopen its last layout on another machine?',
          ),
          findsOneWidget,
        );

        await tester.enterText(field, 'Checkout retries');
        await tester.pump();
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        expect(app.panes.any((pane) => pane.agentId == 'a0'), isTrue);
        expect(
          find.byKey(const ValueKey('swarm-search-preview')),
          findsNothing,
        );
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

  testWidgets(
    'earlier explanations remain readable by keyboard after a commit receipt',
    (tester) async {
      final app = createApp();
      await seedPreviews(app);
      final agent = app.machineStates['m']!.agents.first;
      final record = app.sessionPreviews.read(app.previewKey('m', agent))!;
      record.completedText =
          'I’ll commit the checkout changes.\n\nCommitted and pushed.';
      record.earlierResponses.add(
        'Retrying a checkout now reuses the original payment and receipt.',
      );
      app.adoptSessionForTest(terminal('a69', []));
      await mount(tester, app);
      await openHarnessPicker(tester);
      await tester.enterText(
        find.byKey(const ValueKey('swarm-search-input')),
        'Checkout',
      );
      await tester.pump();
      final explanation = find.text(
        'Retrying a checkout now reuses the original payment and receipt.',
      );
      expect(explanation, findsOneWidget);
      expect(find.text('Earlier in this harness'), findsOneWidget);
      final preview = tester.getRect(
        find.byKey(const ValueKey('swarm-search-preview')),
      );
      await key(tester, LogicalKeyboardKey.pageDown);
      expect(
        tester.getRect(explanation).top,
        greaterThanOrEqualTo(preview.top),
      );
      expect(tester.getRect(explanation).bottom, lessThan(preview.bottom));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  for (final size in [
    const Size(1280, 800),
    const Size(760, 650),
    const Size(400, 600),
  ]) {
    testWidgets('preview remains readable and scrollable at $size', (
      tester,
    ) async {
      final app = createApp();
      await seedPreviews(app);
      app.adoptSessionForTest(terminal('a69', []));
      await mount(tester, app);
      tester.view.physicalSize = size;
      await tester.pump();
      await openHarnessPicker(tester);
      await tester.enterText(
        find.byKey(const ValueKey('swarm-search-input')),
        'Checkout',
      );
      await tester.pump(const Duration(milliseconds: 200));
      expect(tester.takeException(), isNull);
      final preview = find.byKey(const ValueKey('swarm-search-preview'));
      expect(preview, findsOneWidget);
      if (size.width < 848) {
        expect(
          tester.getRect(preview).top,
          greaterThan(
            tester
                .getRect(find.byKey(const ValueKey('swarm-search-result-list')))
                .bottom,
          ),
        );
      } else {
        expect(
          tester.getRect(preview).left,
          greaterThan(
            tester
                .getRect(find.byKey(const ValueKey('swarm-search-result-list')))
                .left,
          ),
        );
      }
      final directory = Platform.environment['HARNESS_PREVIEW_CAPTURE_DIR'];
      if (directory != null) {
        final renderView = tester.binding.renderViews.first;
        final layer = renderView.debugLayer! as OffsetLayer;
        await tester.runAsync(() async {
          final image = await layer.toImage(Offset.zero & size);
          final data = await image.toByteData(format: ui.ImageByteFormat.png);
          await Directory(directory).create(recursive: true);
          await File('$directory/preview-${size.width.toInt()}.png')
              .writeAsBytes(data!.buffer.asUint8List());
          image.dispose();
        });
      }
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
  }
}
