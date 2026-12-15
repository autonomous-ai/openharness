import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/agent_messages/agent_messages.dart';
import 'package:harness/agent_messages/agent_messages_view.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/app_type.dart';
import 'package:harness/widgets/terminal_prompt.dart';

/// Show Agent Messages: a tab's log, newest last. Enter opens the recipient's
/// pane; Esc closes; nothing is composed or turned on here — whether agents may
/// message is the account's, in Settings ▸ Experimental (owner, 2026-10-12).
AgentMessage _message(
  String id,
  DateTime at, {
  String from = 'lead',
  List<String> to = const ['api'],
  String text = 'Review of 3f2a9c1\nmore detail',
  Map<String, (String, String?)> states = const {},
  List<String> keys = const [],
  AgentMessageFile? file,
  String tabId = 'tab',
  AgentMessageOtherTabs? otherTabs,
}) => AgentMessage(
  id: id,
  tabId: tabId,
  from: AgentMessageParty(machineId: 'studio', agentId: from, name: from),
  to: [
    for (final r in to)
      AgentMessageParty(machineId: 'laptop', agentId: r, name: r),
  ],
  text: text,
  at: at,
  statuses: [
    for (final MapEntry(:key, :value) in states.entries)
      AgentMessageStatus(
        machineId: 'laptop',
        agentId: key,
        state: AgentMessageState.parse(value.$1)!,
        reason: value.$2,
        at: at.millisecondsSinceEpoch,
      ),
  ],
  keys: keys,
  file: file,
  otherTabs: otherTabs,
);

void main() {
  late AgentMessagesController controller;

  setUp(() {
    controller = AgentMessagesController(
      read: () async => {'tabs': const []},
      request: (_, _) async => {},
      nameOf: (_, agentId) => agentId,
      tabNames: () => const {'t-app': 'app', 't-web': 'web'},
    );
  });
  tearDown(() => controller.dispose());

  Future<List<AgentMessageParty>> open(
    WidgetTester tester,
    Future<AgentMessageLog> Function() load, {
    Brightness brightness = Brightness.dark,
    String tabId = 'tab',
    String tabName = 'app',
  }) async {
    final opened = <AgentMessageParty>[];
    tester.view.physicalSize = const Size(1200, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: brightness),
        home: Builder(
          builder: (context) => TextButton(
            key: const ValueKey('open'),
            onPressed: () => showTerminalPrompt<void>(
              context,
              builder: (context) => AgentMessagesView(
                controller: controller,
                tabId: tabId,
                tabName: tabName,
                load: load,
                onClose: () => Navigator.pop(context),
                onOpen: (recipient) {
                  opened.add(recipient);
                  Navigator.pop(context);
                },
              ),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.byKey(const ValueKey('open')));
    await tester.pumpAndSettle();
    return opened;
  }

  // The view's clock, fixed: read from the real one, a run that crossed midnight
  // read today's 14:02 as yesterday's (#5419).
  final now = DateTime(2026, 12, 15, 0, 0, 1);
  final today = DateTime(2026, 12, 14, 14, 2);
  void testWidgetsToday(String description, WidgetTesterCallback body) =>
      testWidgets(
        description,
        (tester) => withClock(Clock.fixed(now), () => body(tester)),
      );

  for (final brightness in Brightness.values) {
    testWidgetsToday(
      'rows read time, sender → recipients, first line and state, '
      'newest last (${brightness.name})',
      (tester) async {
        await open(
          tester,
          () async => (
            reached: true,
            complete: true,
            messages: [
              _message(
                'm0000001',
                DateTime(2026, 10, 9, 9, 5),
                states: {'api': ('delivered', null)},
              ),
              _message(
                'm0000002',
                today,
                from: 'api',
                to: ['lead', 'web'],
                text: '\nShipped the fix\nsecond line',
                states: {
                  'lead': ('delivered', null),
                  'web': ('failed', 'web left the tab'),
                },
              ),
            ],
          ),
          brightness: brightness,
        );
        expect(find.text('app · Agent Messages'), findsOneWidget);
        expect(find.text('lead → api'), findsOneWidget);
        expect(find.text('Oct 9 09:05'), findsOneWidget);
        expect(find.text('Review of 3f2a9c1'), findsOneWidget);
        expect(find.text('more detail'), findsNothing);
        expect(find.text('delivered'), findsOneWidget);
        expect(find.text('api → lead, web'), findsOneWidget);
        expect(find.text('14:02'), findsOneWidget);
        expect(find.text('Shipped the fix'), findsOneWidget);
        expect(find.text('lead delivered · web failed'), findsOneWidget);
        expect(find.text('web: web left the tab'), findsOneWidget);
        expect(
          tester.getTopLeft(find.text('lead → api')).dy,
          lessThan(tester.getTopLeft(find.text('api → lead, web')).dy),
          reason: 'newest last',
        );
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final brightness in Brightness.values) {
    testWidgetsToday(
      'a key command\'s row reads route, keys and sent; a refused '
      'one its reason (${brightness.name})',
      (tester) async {
        await open(
          tester,
          () async => (
            reached: true,
            complete: true,
            messages: [
              _message(
                'k0000001',
                today,
                text: 'keys: 2 Enter',
                keys: ['2', 'Enter'],
                states: {'api': ('delivered', null)},
              ),
              _message(
                'k0000002',
                today,
                text: 'keys: Esc',
                keys: ['Esc'],
                states: {
                  'api': (
                    'failed',
                    'Only a harness in your account\'s tabs presses keys.',
                  ),
                },
              ),
            ],
          ),
          brightness: brightness,
        );
        expect(find.text('lead → api'), findsNWidgets(2));
        expect(find.text('keys: 2 Enter'), findsOneWidget);
        expect(find.text('sent'), findsOneWidget);
        expect(find.text('delivered'), findsNothing);
        expect(find.text('failed'), findsNothing);
        // As a failed message: a short state, and the refusal on its own line.
        final error = Theme.of(tester.element(find.text('sent')))
            .colorScheme
            .error;
        final state = find.text('not sent');
        expect(state, findsOneWidget);
        expect(
          tester.widget<Text>(state).key,
          const ValueKey('agent-message-state'),
        );
        expect(tester.widget<Text>(state).style?.color, error);
        final refused = find.text(
          'Only a harness in your account\'s tabs presses keys.',
        );
        expect(refused, findsOneWidget);
        expect(tester.widget<Text>(refused).style?.color, error);
        expect(
          tester.getTopLeft(refused).dy,
          greaterThan(tester.getTopLeft(find.text('keys: Esc')).dy),
        );
        expect(
          find.bySemanticsLabel('14:02, lead → api, keys: 2 Enter, sent'),
          findsOneWidget,
        );
        expect(
          find.bySemanticsLabel(
            '14:02, lead → api, keys: Esc, not sent, Only a harness in your account\'s tabs presses keys.',
          ),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgetsToday(
    'Enter opens the recipient of the focused row; arrows move',
    (tester) async {
      final opened = await open(
        tester,
        () async => (
          reached: true,
          complete: true,
          messages: [
            _message('m0000001', today, to: ['api']),
            _message('m0000002', today, from: 'api', to: ['lead']),
          ],
        ),
      );
      // The newest row has the keyboard when the log opens.
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(opened.map((r) => r.agentId), ['lead']);
      expect(find.text('app · Agent Messages'), findsNothing);

      await tester.tap(find.byKey(const ValueKey('open')));
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(opened.map((r) => r.agentId), ['lead', 'api']);
    },
  );

  testWidgetsToday('a message with a file shows its name and size after its first '
      'line; clicking the row opens its recipient', (tester) async {
    final opened = await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message('m0000001', today, to: ['web'], text: 'No file here'),
          _message(
            'm0000002',
            today,
            to: ['api'],
            states: {'api': ('delivered', null)},
            file: const AgentMessageFile(name: 'build.zip', size: 19293798),
          ),
        ],
      ),
    );
    final fileLine = find.byKey(const ValueKey('agent-message-file'));
    expect(fileLine, findsOneWidget);
    expect(_drawn(tester, 'build.zip'), isNotNull);
    expect(_drawn(tester, ' · 18.4 MB'), isNotNull);
    expect(
      find.descendant(
        of: find.ancestor(
          of: find.text('No file here'),
          matching: find.byType(TextButton),
        ),
        matching: find.byKey(const ValueKey('agent-message-file')),
      ),
      findsNothing,
      reason: 'a message without a file has no file line',
    );
    expect(
      tester.getTopLeft(fileLine).dy,
      greaterThan(tester.getTopLeft(find.text('Review of 3f2a9c1')).dy),
      reason: 'after the first line',
    );
    expect(
      find.bySemanticsLabel(
        '14:02, lead → api, Review of 3f2a9c1, build.zip · 18.4 MB, delivered',
      ),
      findsOneWidget,
    );

    await tester.tap(fileLine);
    await tester.pumpAndSettle();
    expect(opened.map((r) => r.agentId), ['api']);
    expect(tester.takeException(), isNull);
  });

  testWidgetsToday('a right-to-left file name draws before its size', (
    tester,
  ) async {
    // Unisolated, `דוח · 18.4 MB` draws as `18.4 · דוח MB`.
    await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message(
            'm0000001',
            today,
            file: const AgentMessageFile(name: 'דוח', size: 19293798),
          ),
        ],
      ),
    );
    final name = _drawn(tester, 'דוח')!, size = _drawn(tester, '18.4 MB')!;
    expect(size.left, greaterThanOrEqualTo(name.right));
    expect(
      find.bySemanticsLabel(
        '14:02, lead → api, Review of 3f2a9c1, '
        'דוח · 18.4 MB, queued',
      ),
      findsOneWidget,
      reason: 'the label reads without the isolating marks',
    );
  });

  testWidgetsToday('a long file name is cut, never its size', (tester) async {
    await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message(
            'm0000001',
            today,
            file: AgentMessageFile(name: '${'n' * 146}.zip', size: 19293798),
          ),
        ],
      ),
    );
    final line = tester.getRect(
      find.byKey(const ValueKey('agent-message-file')),
    );
    final size = _drawn(tester, ' · 18.4 MB');
    expect(size, isNotNull, reason: 'the size is drawn');
    // Within a pixel: glyph boxes land on fractional offsets.
    expect(size!.right, lessThanOrEqualTo(line.right + 1));
    expect(tester.takeException(), isNull);
  });

  testWidgetsToday('a message from another tab says which beside its route; a '
      'click on it opens its recipient', (tester) async {
    final opened = await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message('m0000001', today, tabId: 't-web'),
          _message(
            'm0000002',
            today,
            tabId: 't-web',
            to: ['builder'],
            otherTabs: (to: false, tabIds: ['t-app']),
          ),
        ],
      ),
      tabId: 't-web',
      tabName: 'web',
    );
    expect(find.text('web · Agent Messages'), findsOneWidget);
    // The mark follows the route in its line, in the metadata style.
    final route = find.text('lead → builder · from app');
    expect(route, findsOneWidget);
    expect(find.text('lead → api'), findsOneWidget);
    expect(
      find.textContaining('from '),
      findsOneWidget,
      reason: 'only the row between tabs',
    );
    final text = tester.widget<Text>(route);
    expect(text.maxLines, 1);
    expect(text.overflow, TextOverflow.ellipsis);
    final line = text.textSpan! as TextSpan;
    final mark = line.children!.single as TextSpan;
    expect(mark.text, ' · from app');
    expect(mark.style, isNot(line.style));
    expect(
      find.byTooltip('lead → builder · from app'),
      findsOneWidget,
      reason: 'whole on hover',
    );
    expect(
      find.bySemanticsLabel(
        '14:02, lead → builder, from app, Review of 3f2a9c1, queued',
      ),
      findsOneWidget,
    );

    await tester.tap(route);
    await tester.pumpAndSettle();
    expect(opened.map((r) => r.agentId), ['builder']);
    expect(tester.takeException(), isNull);
  });

  testWidgetsToday('a route and its tab mark that fit the line are not cut', (
    tester,
  ) async {
    await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message(
            'm0000001',
            today,
            tabId: 't-web',
            from: 'pm',
            otherTabs: (to: false, tabIds: ['t-app']),
          ),
        ],
      ),
      tabId: 't-web',
      tabName: 'web',
    );
    final route = find.textContaining('pm → api', findRichText: true).first;
    final paragraphs = {
      for (final part in [
        route,
        find.textContaining('from app', findRichText: true).first,
      ])
        tester.renderObject<RenderParagraph>(part),
    };
    final line = paragraphs
        .map((p) => p.getMaxIntrinsicWidth(double.infinity))
        .fold<double>(0, (sum, width) => sum + width);
    final room = tester
        .getSize(
          find.ancestor(of: route, matching: find.byType(Expanded)).first,
        )
        .width;
    expect(line, lessThan(room), reason: 'route and mark fit the line');
    for (final paragraph in paragraphs) {
      expect(
        paragraph.didExceedMaxLines,
        isFalse,
        reason: '"${paragraph.text.toPlainText()}" is whole',
      );
    }
    expect(tester.takeException(), isNull);
  });

  testWidgetsToday('Esc closes', (tester) async {
    final opened = await open(
      tester,
      () async => (reached: true, complete: true, messages: <AgentMessage>[]),
    );
    expect(find.text('app · Agent Messages'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('app · Agent Messages'), findsNothing);
    expect(opened, isEmpty);
  });

  testWidgetsToday(
    'an empty log says how messages come; an unreachable one says '
    'so',
    (tester) async {
      await open(
        tester,
        () async => (reached: true, complete: true, messages: <AgentMessage>[]),
      );
      expect(
        find.text(
          'No messages yet. Agents in this tab send them with `harness send`.',
        ),
        findsOneWidget,
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await open(
        tester,
        () async =>
            (reached: false, complete: false, messages: <AgentMessage>[]),
      );
      expect(
        find.textContaining('Could not read this tab’s messages'),
        findsOneWidget,
      );
    },
  );

  testWidgetsToday('a machine that did not answer is said, once', (
    tester,
  ) async {
    await open(
      tester,
      () async => (
        reached: true,
        complete: false,
        messages: [_message('m0000001', today)],
      ),
    );
    expect(
      find.text('Some machines didn’t answer; their messages may be missing.'),
      findsOneWidget,
    );
    expect(find.text('lead → api'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [_message('m0000001', today)],
      ),
    );
    expect(
      find.byKey(const ValueKey('agent-messages-incomplete')),
      findsNothing,
    );
  });

  testWidgetsToday('many recipients each with a state never overflow a row', (
    tester,
  ) async {
    final recipients = [for (var i = 0; i < 8; i++) 'worker-$i'];
    await open(
      tester,
      () async => (
        reached: true,
        complete: true,
        messages: [
          _message(
            'm0000001',
            today,
            to: recipients,
            states: {
              for (final (i, r) in recipients.indexed)
                r: (i.isEven ? 'delivered' : 'queued', null),
            },
          ),
        ],
      ),
    );
    expect(tester.takeException(), isNull);
    final state = tester.widget<Text>(
      find.byKey(const ValueKey('agent-message-state')),
    );
    expect(state.overflow, TextOverflow.ellipsis);
    expect(state.data, contains('worker-0 delivered · worker-1 queued'));
  });

  testWidgetsToday('the log has no switch: nothing here turns anything on', (
    tester,
  ) async {
    await open(
      tester,
      () async => (reached: true, complete: true, messages: <AgentMessage>[]),
    );
    expect(find.byType(Switch), findsNothing);
    expect(find.byKey(const ValueKey('agent-messages-switch')), findsNothing);
  });

  testWidgetsToday('traffic in this tab reads the log again', (tester) async {
    var reads = 0;
    await open(tester, () async {
      reads++;
      return (
        reached: true,
        complete: true,
        messages: [
          for (var i = 0; i < reads; i++)
            _message('m000000$i', today.add(Duration(minutes: i))),
        ],
      );
    });
    expect(reads, 1);
    controller.handleEvent({'tabId': 'another', 'messageId': 'm1000000'});
    await tester.pumpAndSettle();
    expect(reads, 1);
    controller.handleEvent({'tabId': 'tab', 'messageId': 'm1000001'});
    await tester.pumpAndSettle();
    expect(reads, 2);
    expect(find.text('lead → api'), findsNWidgets(2));
  });

  group('at the app\'s width of text', () {
    // The test font draws every letter an em wide; the bundled Roboto Mono
    // is wider than the app's own sans, so what fits here fits there.
    setUpAll(() async {
      final mono = rootBundle.load('assets/fonts/roboto-mono/RobotoMono.ttf');
      await (FontLoader(AppType.sansFamily)..addFont(mono)).load();
    });

    testWidgetsToday(
      'a long key refusal reads whole on the row\'s reason line',
      (tester) async {
        const unconfirmed =
            'API worker\'s computer did not answer: read it with harness show '
            'before pressing again';
        await open(
          tester,
          () async => (
            reached: true,
            complete: true,
            messages: [
              _message(
                'k0000001',
                today,
                text: 'keys: Enter',
                keys: ['Enter'],
                states: {'api': ('failed', unconfirmed)},
              ),
            ],
          ),
        );
        expect(find.text('not sent'), findsOneWidget);
        final reason = find.text(unconfirmed);
        expect(reason, findsOneWidget);
        expect(
          tester.renderObject<RenderParagraph>(reason).didExceedMaxLines,
          isFalse,
          reason: 'the whole refusal is shown',
        );
        expect(tester.takeException(), isNull);
      },
    );
  });

  test('times read as a clock today and with the day before', () {
    final now = DateTime(2026, 10, 10, 18);
    expect(agentMessageTime(DateTime(2026, 10, 10, 9, 7), now: now), '09:07');
    expect(
      agentMessageTime(DateTime(2026, 9, 30, 23, 59), now: now),
      'Sep 30 23:59',
    );
  });
}

/// Where [part] is drawn on screen, whichever paragraph of the file line
/// draws it; null when no paragraph lays it out.
Rect? _drawn(WidgetTester tester, String part) {
  for (final paragraph in tester.renderObjectList<RenderParagraph>(
    find.descendant(
      of: find.byKey(const ValueKey('agent-message-file')),
      matching: find.byType(RichText),
      matchRoot: true,
    ),
  )) {
    final start = paragraph.text.toPlainText().indexOf(part);
    if (start < 0) continue;
    final boxes = paragraph.getBoxesForSelection(
      TextSelection(baseOffset: start, extentOffset: start + part.length),
    );
    if (boxes.isEmpty) return null;
    final local = boxes
        .map((box) => box.toRect())
        .reduce((a, b) => a.expandToInclude(b));
    return local.shift(paragraph.localToGlobal(Offset.zero));
  }
  return null;
}
