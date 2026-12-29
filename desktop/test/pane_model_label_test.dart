// A pane's header names its model's version and effort (#6271): "Opus 5.6 · High", "GPT-6.2 Sol · High". The name comes
// from the agent frame's `modelId`, else from `selectedModel` as before; the effort is the one the engine said, never
// "Auto". A local model shows its name alone, and a narrow pane drops the effort, then the name to its family, before it
// cuts.

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/workspace_status.dart';

import 'support/real_fonts.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;
import 'workspace_status_test.dart' show captureControls;

final _header = find.byKey(const ValueKey(('pane-model', 'm', 'a0')));

Future<AppNotifier> _pane(
  WidgetTester tester,
  String engine,
  Map<String, Object?> frame,
) async {
  final app = createApp();
  addTearDown(app.dispose);
  app.machineStates['m']!.nodeOnline = true;
  app.machineStates['m']!.agents = [
    Agent.fromJson({
      'id': 'a0',
      'engine': engine,
      'terminal': {'available': true},
      ...frame,
    }),
  ];
  app.adoptSessionForTest(terminal('a0', []));
  await mount(tester, app);
  return app;
}

/// What the header's model control shows now.
String _shown(WidgetTester tester) => tester
    .widget<Text>(find.descendant(of: _header, matching: find.byType(Text)))
    .data!;

void main() {
  setUpAll(loadRealFonts);

  for (final (name, engine, frame, label)
      in <(String, String, Map<String, Object?>, String)>[
        (
          'Claude Code',
          'claude',
          {
            'selectedModel': 'runtime-v1:a0:claude:opus@high',
            'modelId': 'claude-opus-5-6',
          },
          'Opus 5.6 · High',
        ),
        (
          'Codex, its effort from the catalog where it runs on auto',
          'codex',
          {
            'selectedModel': 'runtime-v1:a0:codex:gpt-6.2-sol@auto',
            'modelEffort': 'high',
          },
          'GPT-6.2 Sol · High',
        ),
        (
          'a local model, by its name alone',
          'claude',
          {
            'selectedModel': 'runtime-v1:a0:claude:opus@high',
            'modelId': 'claude-opus-5-6',
            'grid': {'model': 'Qwen-35B'},
          },
          'Qwen-35B',
        ),
        (
          'an effort nobody knows, without "Auto"',
          'claude',
          {
            'selectedModel': 'runtime-v1:a0:claude:opus@auto',
            'modelId': 'claude-opus-5-6',
          },
          'Opus 5.6',
        ),
        (
          'an older CLI, its name as before',
          'claude',
          {'selectedModel': 'runtime-v1:a0:claude:opus@high'},
          'Opus · High',
        ),
        // The test's terminal is a Codex one, whose maker names the header.
        ('nothing named yet', 'codex', {}, 'OpenAI'),
      ]) {
    testWidgets('the header names $name, and opens the models', (tester) async {
      final app = await _pane(tester, engine, frame);
      expect(_shown(tester), label);
      await captureControls(
        tester,
        'pane-model-${label.replaceAll(RegExp(r'[^A-Za-z0-9.]+'), '-')}',
        height: 120,
      );
      await tester.tap(_header);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('swarm-search-input')), findsOneWidget);
      expect(app.focusedPane?.agentId, 'a0');
      await tester.pumpWidget(const SizedBox());
    });
  }

  // #6412: changed in the terminal, on the phone or on a dial, the machine says it once and the open header follows.
  testWidgets('the header follows a level changed elsewhere, with no click', (
    tester,
  ) async {
    final app = await _pane(tester, 'claude', {
      'selectedModel': 'runtime-v1:a0:claude:opus@medium',
      'modelId': 'claude-opus-5-6',
    });
    expect(_shown(tester), 'Opus 5.6 · Medium');
    for (final (effort, label) in [
      ('max', 'Opus 5.6 · Max'),
      ('ultracode', 'Opus 5.6 · Ultracode'),
      ('auto', 'Opus 5.6'),
    ]) {
      await app.handleEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            'id': 'a0',
            'engine': 'claude',
            'terminal': {'available': true},
            'selectedModel': 'runtime-v1:a0:claude:opus@$effort',
            'modelId': 'claude-opus-5-6',
          },
        },
      });
      await tester.pump();
      expect(_shown(tester), label);
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the status bar\'s detail names the model as the header does', (
    tester,
  ) async {
    final app = await _pane(tester, 'claude', {
      'selectedModel': 'runtime-v1:a0:claude:opus@high',
      'modelId': 'claude-opus-5-6',
    });
    final detail = WorkspacePaneContext.focused(app)!.detail.split('\n');
    expect(detail, contains('Opus 5.6 · High'));
    expect(detail, isNot(contains('Opus 5.6')));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a narrow pane cuts a local model\'s name, never to a family', (
    tester,
  ) async {
    await _pane(tester, 'claude', {
      'selectedModel': 'runtime-v1:a0:claude:opus@high',
      'modelId': 'claude-opus-5-6',
      'grid': {'model': 'Opus 5'},
    });
    final seen = <String>[];
    for (var width = 1280.0; width >= 160; width -= 10) {
      tester.view.physicalSize = Size(width, 800);
      await tester.pump();
      expect(tester.takeException(), isNull, reason: '$width');
      final shown = _shown(tester);
      if (seen.isEmpty || seen.last != shown) seen.add(shown);
    }
    expect(seen, ['Opus 5']);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  });

  for (final (engine, frame, steps)
      in <(String, Map<String, Object?>, List<String>)>[
        (
          'claude',
          {
            'selectedModel': 'runtime-v1:a0:claude:opus@high',
            'modelId': 'claude-opus-5-6',
          },
          ['Opus 5.6 · High', 'Opus 5.6', 'Opus'],
        ),
        (
          'codex',
          {
            'selectedModel': 'runtime-v1:a0:codex:gpt-6.2-sol@auto',
            'modelEffort': 'high',
          },
          ['GPT-6.2 Sol · High', 'GPT-6.2 Sol', 'GPT-6.2'],
        ),
      ]) {
    testWidgets(
      'a narrow pane drops the effort first, then the name to its family, before it cuts (${steps.first})',
      (tester) async {
        await _pane(tester, engine, frame);
        final seen = <String>[];
        var cut = false;
        for (var width = 1280.0; width >= 160; width -= 10) {
          tester.view.physicalSize = Size(width, 800);
          await tester.pump();
          expect(tester.takeException(), isNull, reason: '$width');
          final shown = _shown(tester);
          final paragraph = tester.renderObject<RenderParagraph>(
            find.descendant(of: _header, matching: find.byType(RichText)),
          );
          // Only the family is ever cut: the effort and the name show whole, or not at all.
          if (paragraph.didExceedMaxLines) {
            expect(shown, steps.last, reason: '$width');
            cut = true;
          }
          if (seen.isEmpty || seen.last != shown) {
            seen.add(shown);
            await captureControls(
              tester,
              'pane-model-narrow-$engine-${seen.length}',
              height: 120,
            );
          }
        }
        expect(seen, steps);
        expect(
          cut,
          isTrue,
          reason: 'the family is cut once even it has no room',
        );
        // Its tooltip still says it all once the effort and the name are gone.
        expect(
          find.byTooltip(RegExp(RegExp.escape(steps.first))),
          findsOneWidget,
        );
        await tester.pumpWidget(const SizedBox());
        // A width change settles the terminal's size after a quiet moment.
        await tester.pump(const Duration(seconds: 1));
      },
    );
  }
}
