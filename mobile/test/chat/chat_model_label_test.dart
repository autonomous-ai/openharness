/// The chat's model chip and the Model sheet it opens name the model's version and effort by the Desktop's one rule
/// (#6271): `Opus 5.6 · High` from the frame's `modelId` and `modelEffort`, never `Auto`; an older CLI's frame as
/// before; short of room, the effort goes first. With HARNESS_PHONE_PICTURES set, the chip and the sheet are drawn,
/// light and dark.
library;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/agent_settings_sheet.dart';
import 'package:harness_mobile/phone/agent_model_rows.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import '../support/window_picture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'chat_fixture.dart' show setLook, smallestPhone;
import 'chat_phone.dart';

final _chip = find.bySemanticsLabel(RegExp('^Model, '));

/// What the chip shows now.
String _chipText(WidgetTester tester) => tester
    .widget<Text>(find.descendant(of: _chip, matching: find.byType(Text)))
    .data!;

/// Agent `a`'s chat, its frame saying [frame].
Future<ChatPhone> _chat(
  WidgetTester tester,
  Map<String, dynamic> frame, {
  Brightness brightness = Brightness.dark,
}) async {
  final phone = ChatPhone(tester)..brightness = brightness;
  await phone.open();
  await phone.hear('agent_synced', {
    'agent': agentJson('a', sessionId: phone.sessionId, extra: frame),
  });
  await frames(tester);
  return phone;
}

/// [text] in the Model sheet, not on the chip under it.
Finder _inSheet(String text) => find.descendant(
  of: find.byType(AgentSettingsSheet),
  matching: find.text(text),
);

Future<void> _openSheet(WidgetTester tester) async {
  await tester.tap(_chip);
  await frames(tester);
}

void main() {
  setUpAll(() async {
    await loadRealFonts();
    await loadSansWithBold('ModelLabelBold');
  });
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  for (final brightness in Brightness.values) {
    testWidgets(
      'the chip names the model and its effort, and its sheet the same, ${brightness.name}',
      (tester) async {
        setLook(brightness);
        final phone = await _chat(tester, {
          'modelId': 'claude-opus-5-6',
          'modelEffort': 'high',
        }, brightness: brightness);
        expect(_chipText(tester), 'Opus 5.6 · High');
        await takePicture(tester, 'phone-model-chip-${brightness.name}');

        await _openSheet(tester);
        expect(_inSheet('Opus 5.6 · High'), findsOneWidget);
        await takePicture(tester, 'phone-model-sheet-${brightness.name}');
        await phone.close();
      },
    );
  }

  for (final (name, frame, chip, sheet)
      in <(String, Map<String, dynamic>, String, String?)>[
        (
          'an auto effort shows none',
          {'modelId': 'claude-opus-5-6', 'modelEffort': 'auto'},
          'Opus 5.6',
          'Opus 5.6',
        ),
        (
          'auto in selectedModel, without Auto',
          {
            'selectedModel': 'runtime-v1:a:claude:opus@auto',
            'modelId': 'claude-opus-5-6',
          },
          'Opus 5.6',
          'Opus 5.6',
        ),
        (
          'an older CLI names its model from selectedModel by the same rule',
          {'selectedModel': 'runtime-v1:a:claude:opus@high'},
          'Opus · High',
          'Opus · High',
        ),
        ('nothing named yet', <String, dynamic>{}, 'Claude', null),
      ]) {
    testWidgets('$name: the chip, then its sheet', (tester) async {
      final phone = await _chat(tester, frame);
      expect(_chipText(tester), chip);
      // VoiceOver and TalkBack hear what the chip says.
      expect(find.bySemanticsLabel('Model, $chip'), findsOneWidget);
      await _openSheet(tester);
      if (sheet != null) {
        expect(_inSheet(sheet), findsOneWidget);
      }
      expect(find.textContaining('· Auto'), findsNothing);
      await phone.close();
    });
  }

  testWidgets('short of room, the effort goes first and the name stays whole', (
    tester,
  ) async {
    final phone = await _chat(tester, {
      'modelId': 'claude-opus-5-6',
      'modelEffort': 'high',
    });
    setPhone(tester, smallestPhone);
    phone.textScale = 1.3;
    await phone.show();
    expect(_chipText(tester), 'Opus 5.6');
    // Its name for VoiceOver and TalkBack stays whole.
    expect(find.bySemanticsLabel('Model, Opus 5.6 · High'), findsOneWidget);
    await phone.close();
  });

  // Phone 107's simulator look: the chip kept Sonnet after a switch to Opus until the chat was opened again.
  testWidgets(
    'the chat\'s chip follows a model change while the chat stays open',
    (tester) async {
      final phone = await _chat(tester, {
        'modelId': 'claude-sonnet-5-6',
        'modelEffort': 'low',
      });
      expect(_chipText(tester), 'Sonnet 5.6 · Low');

      Future<void> runs(Map<String, dynamic> frame) async {
        await phone.hear('agent_synced', {
          'agent': agentJson('a', sessionId: phone.sessionId, extra: frame),
        });
        await frames(tester);
      }

      await runs({'modelId': 'claude-opus-5-6', 'modelEffort': 'low'});
      expect(_chipText(tester), 'Opus 5.6 · Low');
      expect(find.bySemanticsLabel('Model, Opus 5.6 · Low'), findsOneWidget);
      // An effort alone.
      await runs({'modelId': 'claude-opus-5-6', 'modelEffort': 'high'});
      expect(_chipText(tester), 'Opus 5.6 · High');
      // A local model alone.
      await runs({
        'modelId': 'claude-opus-5-6',
        'modelEffort': 'high',
        'grid': {'model': 'Qwen-35B'},
      });
      expect(_chipText(tester), 'Claude Qwen-35B');
      // An engine the app has no name for, named by its computer: its name alone.
      await runs({'engine': 'goose', 'engineDisplayName': 'Goose'});
      expect(_chipText(tester), 'Goose');
      await runs({'engine': 'goose', 'engineDisplayName': 'Goose Agent'});
      expect(_chipText(tester), 'Goose Agent');
      await phone.close();
    },
  );

  // Leader01's mend (#6271): the engine's word stays wherever the model doesn't say it.
  testWidgets(
    'the chip on Claude Code with a Claude model names the model alone',
    (tester) async {
      final phone = await _chat(tester, {
        'modelId': 'claude-opus-5-6',
        'modelEffort': 'high',
      });
      expect(_chipText(tester), 'Opus 5.6 · High');
      expect(find.bySemanticsLabel('Model, Opus 5.6 · High'), findsOneWidget);
      await phone.close();
    },
  );

  testWidgets(
    'the chip on OpenCode, or on Claude Code with a local model, puts the engine\'s word first',
    (tester) async {
      setLook(Brightness.light);
      final phone = await _chat(tester, {
        'engine': 'opencode',
        'modelId': 'big-pickle',
        'modelEffort': 'high',
      }, brightness: Brightness.light);
      expect(_chipText(tester), 'OpenCode big-pickle · High');
      expect(
        find.bySemanticsLabel('Model, OpenCode big-pickle · High'),
        findsOneWidget,
      );
      await takePicture(tester, 'phone-model-chip-opencode-light');
      await phone.close();

      final local = await _chat(tester, {
        'modelId': 'claude-opus-5-6',
        'modelEffort': 'high',
        'grid': {'model': 'Qwen-35B'},
      });
      expect(_chipText(tester), 'Claude Qwen-35B');
      expect(find.bySemanticsLabel('Model, Claude Qwen-35B'), findsOneWidget);
      // The sheet stays as it is: the model alone.
      await _openSheet(tester);
      expect(_inSheet('Qwen-35B'), findsOneWidget);
      await local.close();
    },
  );

  testWidgets('the chip with no model known names the engine alone', (
    tester,
  ) async {
    final phone = await _chat(tester, {'engine': 'opencode'});
    expect(_chipText(tester), 'OpenCode');
    expect(find.bySemanticsLabel('Model, OpenCode'), findsOneWidget);
    await phone.close();
  });

  testWidgets(
    'short of room the chip drops the effort, then cuts the name, and keeps the engine\'s word',
    (tester) async {
      final phone = await _chat(tester, {
        'engine': 'opencode',
        'modelId': 'big-pickle',
        'modelEffort': 'high',
      });
      setPhone(tester, smallPhone);
      await phone.show();
      _whole(tester, 'OpenCode big-pickle');

      setPhone(tester, smallestPhone);
      await phone.show();
      expect(_chipText(tester), 'OpenCode big-pickle');
      final paragraph = tester.renderObject<RenderParagraph>(
        find.descendant(of: _chip, matching: find.byType(Text)),
      );
      expect(paragraph.didExceedMaxLines, isTrue, reason: 'the name is cut');
      // The cut is at the end: the engine's word, and more, is drawn.
      final word = TextPainter(
        text: TextSpan(text: 'OpenCode …', style: paragraph.text.style),
        textDirection: TextDirection.ltr,
        textScaler: paragraph.textScaler,
      )..layout();
      expect(paragraph.size.width, greaterThan(word.width));
      word.dispose();
      expect(
        find.bySemanticsLabel('Model, OpenCode big-pickle · High'),
        findsOneWidget,
      );
      await phone.close();
    },
  );

  testWidgets(
    'the sheet\'s heading, short of room, drops the effort and keeps the name whole',
    (tester) async {
      Future<void> heading(double width) => tester.pumpWidget(
        phoneApp(
          Align(
            alignment: Alignment.topLeft,
            child: SizedBox(
              width: width,
              child: const ModelSectionHeading(
                caption: 'Model',
                detail: 'Opus 5.6 · High',
                detailShort: 'Opus 5.6',
                first: true,
              ),
            ),
          ),
        ),
      );
      await heading(400);
      final whole = tester.getSize(find.text('Opus 5.6 · High')).width;
      await heading(kModelRowInset * 2 + whole - 1);
      expect(find.text('Opus 5.6 · High'), findsNothing);
      _whole(tester, 'Opus 5.6');
    },
  );

  testWidgets('with Bold Text on, the effort is dropped, never cut', (
    tester,
  ) async {
    const style = TextStyle(fontFamily: 'ModelLabelBold', fontSize: 17);
    Future<void> label(double width, {required bool bold}) => tester.pumpWidget(
      MaterialApp(
        // On a Material, whose text style is the app's, not the bold error style text without one falls back to.
        home: Material(
          child: MediaQuery(
            data: MediaQueryData(boldText: bold),
            child: Align(
              alignment: Alignment.topLeft,
              child: SizedBox(
                width: width,
                // As the chip holds it: as wide as its words, up to the room it has.
                child: const Align(
                  alignment: Alignment.centerLeft,
                  child: ModelLabelText(
                    'Opus 5.6 · High',
                    short: 'Opus 5.6',
                    style: style,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await label(400, bold: false);
    final regular = tester.getSize(find.text('Opus 5.6 · High')).width;
    // Room for the label's regular letters, not its bold ones.
    await label(regular + 1, bold: false);
    _whole(tester, 'Opus 5.6 · High');
    await label(regular + 1, bold: true);
    expect(find.text('Opus 5.6 · High'), findsNothing);
    _whole(tester, 'Opus 5.6');
  });
}

/// [text] is on the screen, and not cut.
void _whole(WidgetTester tester, String text) {
  expect(find.text(text), findsOneWidget);
  expect(
    tester.renderObject<RenderParagraph>(find.text(text)).didExceedMaxLines,
    isFalse,
    reason: '$text is cut',
  );
}
