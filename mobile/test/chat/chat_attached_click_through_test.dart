import 'dart:async';
import 'dart:io';
import 'dart:math' show max, min;
import 'dart:ui' as ui;

import 'package:file_selector/file_selector.dart' show XFile;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart'
    show RenderParagraph, RenderRepaintBoundary;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_attached.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/command_list.dart';
import 'package:harness_mobile/phone/media_preview_page.dart';
import 'package:harness_mobile/phone/terminal_file_send.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:xterm/xterm.dart' show TerminalKey;

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../picture_loads.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_attached_phone.dart';
import 'chat_fixture.dart'
    show answer, chatEvent, phoneSystems, setLook, smallestPhone;

const _words = 'Fix the button';
const _refused = 'Claude Code is asking for permission. Answer it first.';
const _answerFirst = "Answer the agent's question first.";

/// [phone]'s agent `a` asks; the returned call answers it.
VoidCallback _asks(AttachPhone phone) {
  final blocked = phone.app.stateOf('m')!.blockedAgents;
  blocked['a'] = PendingQuestion(
    machineId: 'm',
    agentId: 'a',
    requestId: 'q',
    answerKey: 'q',
    prompt: 'Proceed?',
    options: const [],
    multi: false,
    since: DateTime.now(),
  );
  return () => blocked.remove('a');
}

const _fileNotSent = 'a.md. Not sent, try again';

typedef _Step = Future<void> Function(AttachPhone phone);

const Phone _iPhone15 = (
  size: Size(393, 852),
  top: 59,
  bottom: 34,
  keyboard: 336,
);
const Phone _iPhone15OnItsSide = (
  size: Size(852, 393),
  top: 0,
  bottom: 21,
  keyboard: 209,
);

final _arrow = find.byIcon(LucideIcons.rotateCcw);

/// The message box as it is drawn.
final _card = find
    .ancestor(of: find.byType(TextField), matching: find.byType(DecoratedBox))
    .first;

/// The cross as it is drawn has the top right corner of [item] in it, and is no larger than it has to be.
void _expectOnCorner(WidgetTester tester, Finder item) {
  final cross = tester.getRect(
    find
        .ancestor(
          of: find.byIcon(LucideIcons.x),
          matching: find.byType(Material),
        )
        .first,
  );
  expect(cross.contains(tester.getRect(item).topRight), isTrue);
  expect(cross.shortestSide, lessThanOrEqualTo(24));
}

/// Every color drawn over and under the words in [field], whose own room is there: 10 points of it.
Future<Set<int>> _colorsAround(
  WidgetTester tester,
  GlobalKey boundary,
  Rect field,
) async => (await tester.runAsync(() async {
  final image =
      await (boundary.currentContext!.findRenderObject()!
              as RenderRepaintBoundary)
          .toImage();
  final pixels = (await image.toByteData(
    format: ui.ImageByteFormat.rawStraightRgba,
  ))!;
  final width = image.width;
  image.dispose();
  return {
    for (final top in [field.top.ceil(), field.bottom.floor() - 8])
      for (var y = top; y < top + 8; y++)
        for (var x = field.left.ceil(); x < field.right.floor(); x++)
          Color.fromARGB(
            pixels.getUint8(4 * (y * width + x) + 3),
            pixels.getUint8(4 * (y * width + x)),
            pixels.getUint8(4 * (y * width + x) + 1),
            pixels.getUint8(4 * (y * width + x) + 2),
          ).toARGB32(),
  };
}))!;

/// The row of pictures and files, as far as it is in sight.
Finder _row(AttachPhone phone) => find
    .ancestor(of: phone.presses.first, matching: find.byType(Scrollable))
    .first;

/// A picture or a file picked in the chat, seen in the message box until it has gone (#6162).
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<AttachPhone> open(
    WidgetTester tester, {
    Phone size = largePhone,
  }) async {
    final phone = AttachPhone(tester, size: size);
    await phone.open();
    return phone;
  }

  group('a picture', () {
    testWidgets('is in the box as soon as it is picked, turns on its way, and '
        'stands there once it is pasted', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      expect(phone.shown, [onItsWay]);
      expect(phone.spinners, findsOneWidget);

      await phone.begins(1);
      await phone.accepts();
      expect(phone.shown, [onItsWay]);
      await phone.pastes();
      expect(phone.shown, [there]);
      expect(phone.spinners, findsNothing);
      expect(find.text('Not sent'), findsNothing);
      expect(phone.remove, findsNothing);
      expect(phone.messages, isEmpty);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets('nothing picked is nothing shown', (tester) async {
      final phone = await open(tester);
      await phone.attach('Photos');
      expect(phone.shown, isEmpty);
      phone.picker = () async =>
          throw PlatformException(code: 'camera_access_denied');
      await phone.attach('Camera');
      expect(phone.shown, isEmpty);
      expect(
        find.text('Allow camera access in Settings to send a photo.'),
        findsOneWidget,
      );
      await phone.close();
    });

    for (final (what, get, label) in <(String, _Step, String)>[
      ('on its way', (_) async {}, onItsWay),
      (
        'there',
        (phone) async {
          await phone.accepts();
          await phone.pastes();
        },
        there,
      ),
      (
        'that nobody can say of',
        (phone) async {
          await phone.accepts();
          await phone.fails();
        },
        unknown,
      ),
    ]) {
      testWidgets('one $what opens large at a tap, and is not sent again', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.pickPicture('wide.png');
        await phone.begins(1);
        await get(phone);
        await tester.tap(phone.item(label));
        await frames(tester);
        expect(
          tester.widget<MediaPreviewPage>(find.byType(MediaPreviewPage)).path,
          endsWith('/wide.png'),
        );
        await picturesLoaded(tester);
        await tester.tap(find.byKey(const ValueKey('tty-back')));
        await frames(tester);
        await frames(tester);
        expect(find.byType(MediaPreviewPage), findsNothing);
        expect(phone.shown, [label]);
        await phone.beginsNoMoreThan(1);
        await phone.close();
      });
    }

    testWidgets('one that surely never got there says so, and goes again at a '
        'tap', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.refuses();
      expect(phone.shown, [notSent]);
      expect(phone.spinners, findsNothing);
      final said = find.text('Not sent');
      expect(
        tester.widget<Text>(said).style!.color,
        Theme.of(tester.element(said)).colorScheme.error,
      );

      await tester.tap(phone.item(notSent));
      await tester.pump();
      expect(phone.shown, [onItsWay]);
      expect(find.byType(MediaPreviewPage), findsNothing);
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there]);
      await phone.close();
    });

    testWidgets('one that was not sent has the arrow where the spinner stood, '
        'and a cross on its corner that takes it off', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      expect(
        tester.getCenter(phone.spinners),
        tester.getCenter(phone.item(onItsWay)),
      );
      expect(_arrow, findsNothing);
      expect(phone.remove, findsNothing);
      await phone.refuses();
      expect(tester.getCenter(_arrow), tester.getCenter(phone.item(notSent)));
      _expectOnCorner(tester, phone.item(notSent));

      await tester.tap(phone.remove);
      await tester.pump();
      expect(phone.shown, isEmpty);
      await phone.beginsNoMoreThan(1);
      await phone.close();
    });

    testWidgets('one that nobody can say of has the line of today under it, '
        'the same cross, and no arrow', (tester) async {
      final phone = await open(tester);
      await phone.putUnknown();
      expect(phone.shown, [unknown]);
      expect(phone.spinners, findsNothing);
      expect(_arrow, findsNothing);
      expect(phone.tryAgain, findsNothing);
      expect(
        tester.getRect(find.text(pictureLeft)).top,
        greaterThanOrEqualTo(tester.getRect(phone.item(unknown)).bottom),
      );
      _expectOnCorner(tester, phone.item(unknown));

      // Every frame but a resize, which is the keyboard's.
      List<String> told() => [
        for (final (type, _) in phone.conn.frames)
          if (type != 'terminal_resize') type,
      ];
      final sent = told();
      await tester.tap(phone.remove);
      await tester.pump(const Duration(seconds: 2));
      expect(phone.shown, isEmpty);
      expect(find.text(pictureLeft), findsNothing);
      expect(told(), sent, reason: 'nobody is told');
      await phone.close();
    });

    testWidgets('its buttons are read aloud as what they do', (tester) async {
      final semantics = tester.ensureSemantics();
      final phone = await open(tester);
      await phone.putNotSent();
      await phone.putUnknown();
      final read = [
        for (final node in tester.semantics.simulatedAccessibilityTraversal())
          if (node.label.startsWith('Picture') ||
              const ['Try again', 'Remove'].contains(node.label))
            node.label,
      ];
      expect(read, [notSent, 'Try again', 'Remove', unknown, 'Remove']);
      for (final button in [phone.tryAgain, phone.remove.first]) {
        expect(
          tester.getSemantics(button),
          isSemantics(isButton: true, hasTapAction: true),
        );
      }
      tester.semantics.tap(find.semantics.byLabel('Try again'));
      await tester.pump(const Duration(seconds: 1));
      await phone.begins(3);
      expect(phone.shown, [onItsWay, unknown]);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('that one was not sent, and what is said of one nobody can say '
        'of, are told as they come, each once', (tester) async {
      final semantics = tester.ensureSemantics();
      final phone = await open(tester);
      void told(Finder what, {required bool asItComes}) => expect(
        tester.getSemantics(what),
        isSemantics(isLiveRegion: asItComes),
      );
      await phone.pickPicture();
      told(phone.item(onItsWay), asItComes: false);
      await phone.begins(1);
      await phone.refuses();
      told(phone.item(notSent), asItComes: true);
      await phone.putUnknown();
      told(find.text(pictureLeft), asItComes: true);
      told(phone.item(unknown), asItComes: false);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('one whose copy the phone no longer has says so, and stays', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await picturesLoaded(tester);
      await phone.begins(1);
      await phone.refuses();
      phone.file('photo.png').deleteSync();
      await tester.tap(phone.item(notSent));
      await phone.until(
        () => find.text('Could not read photo.png').evaluate().isNotEmpty,
        'it is said',
      );
      expect(phone.shown, [notSent]);
      expect(phone.uploads, hasLength(1));
      await phone.close();
    });

    testWidgets('one that is no picture says so, and is not sent', (
      tester,
    ) async {
      final phone = await open(tester);
      final path = phone.file('broken.png', [1, 2, 3]).path;
      phone.picker = () async => path;
      await phone.attach('Photos');
      expect(phone.shown, [onItsWay]);
      await phone.until(() => phone.shown.single == notSent, 'it is known');
      await frames(tester);
      expect(
        find.text("That file isn't an image this phone can read."),
        findsOneWidget,
      );
      expect(phone.uploads, isEmpty);
      await phone.close();
    });

    testWidgets('a terminal that another app has is taken back by the pick', (
      tester,
    ) async {
      final phone = await open(tester);
      phone.session().status = TerminalSessionStatus.takenOver;
      await phone.pickPicture();
      expect(phone.shown, [onItsWay]);
      await phone.beginsNoMoreThan(0);
      await goLive(phone.session());
      phone.session().status = TerminalSessionStatus.controlling;
      await tester.pump(const Duration(milliseconds: 200));
      await phone.begins(1);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there]);
      await phone.close();
    });
  });

  group('several', () {
    testWidgets('one picked while another is on its way waits its turn, and '
        'begins a second after that was pasted', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture('one.png');
      await phone.begins(1);
      await phone.pickPicture('two.png');
      expect(phone.shown, [onItsWay, onItsWay]);
      await phone.beginsNoMoreThan(1);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there, onItsWay]);

      await tester.pump(const Duration(milliseconds: 999));
      await phone.beginsNoMoreThan(1);
      await tester.pump(const Duration(milliseconds: 1));
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there, there]);
      await phone.close();
    });

    testWidgets('one that was not sent keeps no other waiting', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture('one.png');
      await phone.begins(1);
      await phone.pickPicture('two.png');
      await phone.refuses();
      expect(phone.shown, [notSent, onItsWay]);
      await phone.begins(2);
      await phone.close();
    });

    /// The line breaks with the first of three on its way.
    Future<AttachPhone> broken(WidgetTester tester) async {
      final phone = await open(tester);
      await phone.pickPicture('one.png');
      await phone.begins(1);
      await phone.pickPicture('two.png');
      await phone.pickPicture('three.png');
      phone.session().transportLost('gone');
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.shown, [notSent, onItsWay, onItsWay]);
      return phone;
    }

    testWidgets('the one whose turn comes in a short break waits for the '
        'terminal, and goes', (tester) async {
      final phone = await broken(tester);
      await phone.beginsNoMoreThan(1);
      await tester.pump(const Duration(seconds: 5));
      expect(phone.shown, [notSent, onItsWay, onItsWay]);

      await goLive(phone.session());
      phone.session().status = TerminalSessionStatus.controlling;
      await tester.pump(const Duration(milliseconds: 200));
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [notSent, there, onItsWay]);
      await phone.close();
    });

    testWidgets('it was not sent once the terminal is not back in 6 s, and a '
        'terminal that another app has is not taken by its turn', (
      tester,
    ) async {
      final phone = await broken(tester);
      phone.session().status = TerminalSessionStatus.takenOver;
      int opens() => [
        for (final (type, _) in phone.conn.frames)
          if (type == 'terminal_open') type,
      ].length;
      final before = opens();
      await phone.waitsInVain([notSent, onItsWay, onItsWay]);
      expect(phone.shown, [notSent, notSent, onItsWay]);
      expect(opens(), before);
      await phone.close();
    });

    testWidgets('up to 10, the newest in sight', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture('0.png');
      await phone.begins(1);
      await phone.accepts();
      for (var i = 1; i < 10; i++) {
        await phone.pickPicture('$i.png');
      }
      expect(phone.shown, List.filled(10, onItsWay));
      final row = phone.item(onItsWay);
      expect(tester.getRect(row.first).left, lessThan(0));
      expect(
        tester.getRect(row.last).right,
        lessThanOrEqualTo(largePhone.size.width),
      );

      await tester.tap(find.byTooltip('Attach'));
      await frames(tester);
      expect(find.text('Up to 10 at a time.'), findsOneWidget);
      expect(find.text('Photos'), findsNothing);
      expect(phone.shown, hasLength(10));
      await phone.close();
    });

    testWidgets('pictures and files stand in one row, in the order they were '
        'picked, and the box is no higher for more of them', (tester) async {
      final phone = await open(tester);
      final empty = tester.getSize(find.byType(ChatComposer)).height;
      await phone.pickPicture('one.png');
      final one = tester.getSize(find.byType(ChatComposer)).height;
      await phone.pickFile('two.md');
      await phone.pickPicture('three.png');
      await phone.pickFile('four.md');
      expect(phone.shown, [
        onItsWay,
        'two.md. On its way',
        onItsWay,
        'four.md. On its way',
      ]);
      final row = [
        for (var i = 0; i < 4; i++) tester.getRect(phone.presses.at(i)),
      ];
      for (final (i, item) in row.indexed) {
        expect(item.top, row.first.top);
        expect(item.height, row.first.height, reason: 'a card is as high');
        if (i > 0) expect(item.left, greaterThan(row[i - 1].right));
      }
      expect(tester.getSize(find.byType(ChatComposer)).height, one);
      expect(one - empty, inInclusiveRange(row.first.height, 80));
      await phone.close();
    });

    /// Six, of which the first is being uploaded and out of sight, and the last in sight.
    Future<AttachPhone> six(WidgetTester tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.pickPicture('0.png');
      await phone.begins(1);
      for (var i = 1; i < 6; i++) {
        await phone.pickPicture('$i.png');
      }
      final row = tester.getRect(_row(phone));
      expect(
        tester.getRect(phone.item(onItsWay).first).right,
        lessThan(row.left),
      );
      return phone;
    }

    testWidgets('one that fails out of sight is brought into view, cross and '
        'all, and one picked then too', (tester) async {
      final phone = await six(tester);
      await phone.refuses();
      await frames(tester);
      final row = tester.getRect(_row(phone));
      final cross = tester.getRect(phone.remove);
      expect(tester.getRect(phone.item(notSent)).left, row.left);
      expect(cross.right, lessThanOrEqualTo(row.right));

      await phone.pickPicture('6.png');
      final last = tester.getRect(phone.item(onItsWay).last);
      expect(last.left, greaterThan(row.left));
      expect(last.right, lessThanOrEqualTo(row.right));
      await phone.close();
    });

    testWidgets('one that nobody can say of is brought into view as well', (
      tester,
    ) async {
      final phone = await six(tester);
      await phone.accepts();
      await phone.fails();
      await frames(tester);
      expect(
        tester.getRect(phone.item(unknown)).left,
        tester.getRect(_row(phone)).left,
      );
      await phone.close();
    });

    testWidgets('nothing moves under a finger that scrolls: what failed '
        'meanwhile comes into view once it has let go', (tester) async {
      final phone = await six(tester);
      final finger = await tester.startGesture(tester.getCenter(_row(phone)));
      await finger.moveBy(const Offset(30, 0));
      await finger.moveBy(const Offset(30, 0));
      await tester.pump();
      List<Rect> places() => [
        tester.getRect(find.byType(ChatComposer)),
        for (var i = 0; i < 6; i++) tester.getRect(phone.presses.at(i)),
      ];
      final were = places();
      await phone.refuses();
      await frames(tester);
      expect(places(), were);
      expect(phone.remove, findsNothing);

      await finger.moveBy(const Offset(-20, 0));
      await tester.pump();
      expect(
        tester.getRect(phone.presses.last).left,
        were.last.left - 20,
        reason: 'the finger still has it',
      );

      await finger.up();
      await frames(tester, count: 8);
      expect(phone.shown.first, notSent);
      expect(
        tester.getRect(phone.item(notSent)).left,
        tester.getRect(_row(phone)).left,
      );
      await phone.close();
    });

    /// Two not sent, and after them a file that is there and one on its way, which put those two out of sight.
    Future<AttachPhone> newer(WidgetTester tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.putNotSent();
      await phone.putNotSent();
      await phone.pickFile('a-long-name-of-the-one-before.md');
      await phone.pickFile('a-long-name-of-the-newest.md');
      await phone.begins(3);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      await phone.begins(4);
      await phone.accepts();
      await frames(tester);
      expect(phone.shown, [
        notSent,
        notSent,
        'a-long-name-of-the-one-before.md',
        'a-long-name-of-the-newest.md. On its way',
      ]);
      expect(
        tester.getRect(phone.item(notSent).last).right,
        lessThan(tester.getRect(_row(phone)).left),
      );
      return phone;
    }

    void expectNotSentInSight(AttachPhone phone) => expect(
      phone.tester.getRect(phone.item(notSent).last).left,
      phone.tester.getRect(_row(phone)).left,
    );

    testWidgets('the last one not sent comes back into view once nothing is on '
        'its way any more, and that once', (tester) async {
      final phone = await newer(tester);
      await phone.pastes();
      await frames(tester);
      expectNotSentInSight(phone);

      await tester.drag(_row(phone), const Offset(-200, 0));
      await frames(tester);
      final scrolled = tester.getRect(phone.presses.last).left;
      await phone.type(_words);
      await tester.pump(const Duration(seconds: 1));
      await frames(tester);
      expect(tester.getRect(phone.presses.last).left, scrolled);

      await phone.tapSend();
      expect(phone.sentTexts, [_words]);
      expect(phone.shown, [notSent, notSent]);
      await phone.close();
    });

    for (final (what, by) in [
      ('rests on the row', Offset.zero),
      ('scrolls it', const Offset(30, 0)),
    ]) {
      testWidgets('it waits for a finger that $what', (tester) async {
        final phone = await newer(tester);
        final finger = await tester.startGesture(tester.getCenter(_row(phone)));
        await finger.moveBy(by);
        await finger.moveBy(by);
        await tester.pump();
        final last = tester.getRect(phone.presses.last);
        await phone.pastes();
        await frames(tester);
        expect(tester.getRect(phone.presses.last), last);

        await finger.up();
        await frames(tester, count: 8);
        expectNotSentInSight(phone);
        await phone.close();
      });
    }

    testWidgets('it is in view as well in a chat opened again after that', (
      tester,
    ) async {
      final phone = await newer(tester);
      await phone.show('b');
      await phone.pastes();
      await phone.show('a');
      expectNotSentInSight(phone);
      await phone.close();
    });

    testWidgets('and in one swiped back to, but not while one is on its way', (
      tester,
    ) async {
      final phone = await newer(tester);
      await phone.showPager();
      double newest() => tester.getRect(phone.presses.last).left;
      final atEnd = newest();
      await phone.swipe(back: false);
      expect(phone.shown, isEmpty, reason: "the other agent's box");
      await phone.swipe(back: true);
      expect(newest(), atEnd);

      await phone.pastes();
      await frames(tester);
      expectNotSentInSight(phone);
      await tester.drag(_row(phone), const Offset(-200, 0));
      await frames(tester);
      expect(newest(), atEnd);
      await phone.swipe(back: false);
      await phone.swipe(back: true);
      expectNotSentInSight(phone);
      await phone.close();
    });
  });

  group('a finger', () {
    testWidgets('has 44 points each way for each picture, file and cross, and '
        'none is over another', (tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.putNotSent();
      await phone.putNotSent();
      await phone.putNotSent(file: 'a.md');
      await phone.putUnknown();
      await phone.putNotSent();
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('on-its-way.png');
      final row = tester.getRect(_row(phone));
      final position = tester.state<ScrollableState>(_row(phone)).position;
      final count = phone.presses.evaluate().length;
      expect(count, 11, reason: 'six, and the crosses of five');

      // The largest square of its own each has, wherever the row is scrolled to: a point has one that it presses.
      final squares = List.filled(count, 0);
      final (from, to) = (position.minScrollExtent, position.maxScrollExtent);
      expect(to - from, greaterThan(row.width));
      for (var at = from; ; at += 100) {
        position.jumpTo(at < to ? at : to);
        await tester.pump();
        var above = <(int?, int)>[];
        for (var y = row.top - 8; y < row.bottom + 8; y++) {
          final line = <(int?, int)>[];
          for (var x = row.left - 8; x < row.right + 8; x++) {
            final i = line.length;
            final pressed = phone.pressedAt(Offset(x + .5, y + .5));
            var side = 1;
            if (i > 0 && above.isNotEmpty) {
              final around = [above[i - 1], above[i], line[i - 1]];
              if (around.every((other) => other.$1 == pressed)) {
                side += around.map((other) => other.$2).reduce(min);
              }
            }
            line.add((pressed, side));
            if (pressed != null) squares[pressed] = max(squares[pressed], side);
          }
          above = line;
        }
        if (at >= to) break;
      }
      expect(squares, everyElement(greaterThanOrEqualTo(44)));
      await phone.close();
    });

    /// A picture and a file beside it, both not sent, on the narrowest phone.
    Future<AttachPhone> two(WidgetTester tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.putNotSent();
      await phone.putNotSent(file: 'a.md');
      await tester.pump(const Duration(seconds: 1));
      expect(phone.shown, [notSent, _fileNotSent]);
      return phone;
    }

    for (final (whose, i, left) in [
      ('the picture\'s cross', 0, [_fileNotSent]),
      ('the cross at the row\'s end', 1, [notSent]),
    ]) {
      for (final (where, at) in [
        ('left', const Alignment(-.95, 0)),
        ('top left', const Alignment(-.95, -.95)),
        ('top', const Alignment(0, -.95)),
        ('top right', const Alignment(.95, -.95)),
        ('right', const Alignment(.95, 0)),
        ('bottom right', const Alignment(.95, .95)),
        ('bottom', const Alignment(0, .95)),
        ('bottom left', const Alignment(-.95, .95)),
      ]) {
        testWidgets('on $whose, near its $where edge, takes that one off', (
          tester,
        ) async {
          final phone = await two(tester);
          final cross = tester.getRect(phone.remove.at(i));
          expect(cross.size, const Size.square(44));
          await tester.tapAt(at.withinRect(cross));
          await tester.pump();
          expect(phone.shown, left);
          await phone.beginsNoMoreThan(2);
          await phone.close();
        });
      }
    }

    for (final (where, point, after)
        in <(String, Offset Function(Rect), List<String>)>[
          (
            'left of the cross',
            (cross) => cross.centerLeft - const Offset(1, 0),
            [onItsWay, _fileNotSent],
          ),
          (
            'under the cross, on the picture',
            (cross) => cross.bottomLeft + const Offset(4, 2),
            [onItsWay, _fileNotSent],
          ),
          (
            'under the cross, between the two',
            (cross) => cross.bottomRight + const Offset(-4, 2),
            [notSent, _fileNotSent],
          ),
        ]) {
      testWidgets('just $where, takes nothing off', (tester) async {
        final phone = await two(tester);
        await tester.tapAt(point(tester.getRect(phone.remove.first)));
        await tester.pump();
        expect(phone.shown, after);
        await phone.close();
      });
    }

    testWidgets('on the near edge of the file beside a cross tries the file '
        'again', (tester) async {
      final phone = await two(tester);
      final file = tester.getRect(phone.item(_fileNotSent));
      expect(
        file.left,
        greaterThanOrEqualTo(tester.getRect(phone.remove.first).right),
      );
      await tester.tapAt(file.centerLeft + const Offset(1, 0));
      await tester.pump();
      expect(phone.shown, [notSent, 'a.md. On its way']);
      await phone.close();
    });
  });

  group('one nobody can say of, taken out of the box, may be in the prompt '
      'still:', () {
    Future<AttachPhone> takenOut(WidgetTester tester) async {
      final phone = await open(tester);
      await phone.putUnknown();
      await tester.pump(const Duration(seconds: 1));
      await tester.tap(phone.remove);
      await tester.pump();
      expect(phone.shown, isEmpty);
      return phone;
    }

    /// [_words] go, and the computer refuses them: what is said over the box.
    Future<void> expectComesBack(AttachPhone phone, String said) async {
      await phone.type(_words);
      await phone.tapSend();
      expect(phone.sentTexts.last, _words);
      await phone.refusesMessage(_refused);
      expect(phone.boxText, _words);
      expect(find.text(said), findsOneWidget);
    }

    testWidgets('the next message that comes back says so', (tester) async {
      final phone = await takenOut(tester);
      await expectComesBack(phone, '$_refused $pictureLeft');
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('and by a terminal opened anew', (tester) async {
      final phone = await takenOut(tester);
      await phone.app.closePane(phone.app.paneOfAgent('m', 'a')!.id);
      await phone.openTerminal('a');
      await phone.show('b');
      await phone.show('a');
      await expectComesBack(phone, '$_refused $pictureLeft');
      await phone.close();
    });

    testWidgets('and after somebody else\'s, which may have left it', (
      tester,
    ) async {
      final phone = await takenOut(tester);
      await phone.hears('turn_started', {'userMessage': '[Image #1] look'});
      await expectComesBack(phone, '$_refused $pictureLeft');
      await phone.close();
    });

    testWidgets('the message after the next says nothing of it', (
      tester,
    ) async {
      final phone = await takenOut(tester);
      await phone.type('First this');
      await phone.tapSend();
      await phone.hears('turn_started', {
        'userMessage': '[Image #1] First this',
      });
      await expectComesBack(phone, _refused);
      await phone.close();
    });

    testWidgets('nor one after Enter in this phone\'s terminal', (
      tester,
    ) async {
      final phone = await takenOut(tester);
      phone.session().terminal.keyInput(TerminalKey.enter);
      await tester.pump(const Duration(milliseconds: 50));
      await expectComesBack(phone, _refused);
      await phone.close();
    });
  });

  group('Send, pressed while a picture is on its way', () {
    /// The words are in the box, and Send was pressed on them.
    Future<AttachPhone> pressed(WidgetTester tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.type(_words);
      await phone.tapSend();
      expect(phone.messages, isEmpty, reason: 'never without the picture');
      expect(phone.boxText, _words);
      expect(phone.sendTurns, findsOneWidget);
      return phone;
    }

    testWidgets('pasted: the words go a second later', (tester) async {
      final phone = await pressed(tester);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there]);
      await tester.pump(const Duration(milliseconds: 999));
      expect(phone.messages, isEmpty);
      expect(phone.sendTurns, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 1));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      expect(phone.boxText, isEmpty);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('the agent\'s terminal is gone meanwhile: the press is over at '
        'once, and the words stay', (tester) async {
      final phone = await pressed(tester);
      await phone.accepts();
      await phone.app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': agentJson('a', sessionId: 'session-a', terminal: false),
        },
      });
      await frames(tester);
      expect(phone.sendTurns, findsNothing);
      expect(phone.shown, [unknown]);
      expect(phone.boxText, _words);
      expect(phone.messages, isEmpty);
      await phone.close();
    });

    testWidgets('a screen reader hears that it waits', (tester) async {
      final semantics = tester.ensureSemantics();
      final phone = await pressed(tester);
      expect(find.semantics.byLabel('Send'), findsNothing);
      expect(
        find.semantics.byLabel('Waiting to send').evaluate().single,
        isSemantics(isButton: true, isEnabled: false),
      );
      await phone.type('$_words, please');
      expect(find.semantics.byLabel('Send'), findsOne);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('it waits for all that are on their way', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture('one.png');
      await phone.begins(1);
      await phone.pickPicture('two.png');
      await phone.type(_words);
      await phone.tapSend();
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      await phone.begins(2);
      expect(phone.messages, isEmpty);
      expect(phone.sendTurns, findsOneWidget);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    for (final (what, get, label, after)
        in <(String, _Step, String, List<String>)>[
          ('not sent', (phone) => phone.refuses(), notSent, [notSent]),
          (
            'nobody can say',
            (phone) async {
              await phone.accepts();
              await phone.fails();
            },
            unknown,
            [],
          ),
        ]) {
      testWidgets('$what: the words stay, and pressed again they go alone', (
        tester,
      ) async {
        final phone = await pressed(tester);
        await get(phone);
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.messages, isEmpty);
        expect(phone.boxText, _words);
        expect(phone.shown, [label]);
        expect(phone.sendTurns, findsNothing);

        await phone.tapSend();
        expect(phone.sentTexts, [_words]);
        expect(phone.boxText, isEmpty);
        expect(phone.shown, after);
        await phone.close();
      });
    }

    for (final (what, act) in <(String, _Step)>[
      ('typed on', (phone) => phone.type('$_words, please')),
      (
        '`+` pressed',
        (phone) async {
          await phone.tester.tap(find.byTooltip('Attach'));
          await frames(phone.tester);
          expect(find.text('Photos'), findsOneWidget);
          expect(phone.sendTurns, findsNothing);
        },
      ),
      ('the terminal shown', (phone) => phone.inMenu('Show terminal')),
      ('another agent opened', (phone) => phone.show('b')),
      (
        'swiped to the agent beside it',
        (phone) => phone.show('a', isActive: false),
      ),
      (
        'back in the list of agents',
        (phone) async {
          await phone.tester.fling(
            find.byType(ChatTranscriptView),
            const Offset(300, 0),
            1500,
          );
          await frames(phone.tester);
        },
      ),
    ]) {
      testWidgets('$what: the press is taken back, and the words are the '
          'draft they are', (tester) async {
        addTearDown(() => chatViewStore.setShowsChat('m', 'a', true));
        final phone = await pressed(tester);
        await act(phone);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.messages, isEmpty);

        await chatViewStore.setShowsChat('m', 'a', true);
        await tester.pumpWidget(const SizedBox());
        await phone.show('a');
        expect(phone.boxText, startsWith(_words));
        expect(phone.shown, [there]);
        expect(phone.sendTurns, findsNothing);
        await phone.tapSend();
        expect(phone.messages, hasLength(1));
        await phone.close();
      });
    }

    for (final (what, act) in <(String, _Step)>[
      (
        'somebody else\'s message took it',
        (phone) =>
            phone.hears('turn_started', {'userMessage': '[Image #1] look'}),
      ),
      (
        'Enter was pressed in the terminal',
        (phone) async => phone.session().terminal.keyInput(TerminalKey.enter),
      ),
      (
        'the prompt was cleared',
        (phone) async => phone.session().clearPrompt(),
      ),
    ]) {
      testWidgets('a picture beside that one leaves the box, for $what: the '
          'words stay, and never go without it unseen', (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await phone.pickPicture('two.png');
        await phone.begins(2);
        await phone.type(_words);
        await phone.tapSend();
        await act(phone);
        await tester.pump(const Duration(milliseconds: 50));
        expect(phone.shown, [onItsWay]);
        expect(phone.sendTurns, findsNothing);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.messages, isEmpty);
        expect(phone.boxText, _words);
        expect(phone.shown, [there]);
        await phone.tapSend();
        expect(phone.sentTexts, [_words]);
        await phone.close();
      });
    }

    testWidgets('a restart told twice, by its row that says starting and then '
        'by its answer, never keeps one pasted into the new engine between: '
        'it may be there, and the person decides', (tester) async {
      final phone = await open(tester);
      await phone.putThere('a.png');
      await tester.pump(const Duration(seconds: 1));
      final asked = phone.app.syncClock();
      phone.app.sentMessages.engineGone('m', 'a');
      await tester.pump();
      await phone.pickPicture('b.png');
      await tester.pump(const Duration(seconds: 1));
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      phone.app.sentMessages.engineGone('m', 'a', asked: asked);
      await tester.pump();
      expect(phone.shown, [there, unknown]);
      await phone.close();
    });

    // A restart or a switch asked on this phone, a stopped agent, a row that says starting, or another conversation:
    // what the old prompt had is in no prompt now (#6162).
    for (final (what, act) in <(String, _Step)>[
      (
        'the agent has a new engine',
        (phone) async => phone.app.sentMessages.engineGone('m', 'a'),
      ),
      (
        'the agent is in another conversation',
        (phone) async =>
            phone.app.sentMessages.inSession('m', 'a', 'session-a2'),
      ),
    ]) {
      for (final isPicture in [true, false]) {
        final one = isPicture ? 'picture' : 'file';
        Future<AttachPhone> put(WidgetTester tester) async {
          final phone = await open(tester);
          if (isPicture) {
            await phone.putThere();
          } else {
            await phone.pickFile('a.md');
            await tester.pump(const Duration(seconds: 1));
            await phone.begins(1);
            await phone.accepts();
            await phone.pastes();
          }
          await tester.pump(const Duration(seconds: 1));
          await phone.type(_words);
          await act(phone);
          await tester.pump();
          return phone;
        }

        testWidgets('$what: the $one stays in the box, and goes in again '
            'before the words at Send, which shows the wait', (tester) async {
          final phone = await put(tester);
          final was = phone.shown;
          expect(was, hasLength(1));
          expect(phone.uploads, hasLength(1));
          await phone.tapSend();
          await phone.begins(2);
          expect(phone.messages, isEmpty, reason: 'never without the $one');
          expect(phone.sendTurns, findsOneWidget);
          expect(phone.boxText, _words);
          await phone.accepts();
          await phone.pastes();
          await tester.pump(const Duration(seconds: 2));
          await tester.pump();
          expect(phone.sentTexts, [_words]);
          expect(phone.shown, isEmpty);
          await phone.close();
        });

        testWidgets('$what: the $one that does not go in again sends nothing, '
            'and all stays in the box', (tester) async {
          final phone = await put(tester);
          await phone.tapSend();
          await phone.begins(2);
          await phone.refuses();
          await tester.pump(const Duration(seconds: 2));
          await tester.pump();
          expect(phone.messages, isEmpty);
          expect(phone.sendTurns, findsNothing);
          expect(phone.boxText, _words);
          expect(phone.shown, [isPicture ? notSent : _fileNotSent]);
          await phone.close();
        });
      }

      testWidgets('$what while Send waits for another: the press is taken '
          'back, and the next Send takes both', (tester) async {
        final phone = await open(tester);
        await phone.putThere('a.png');
        await tester.pump(const Duration(seconds: 1));
        await phone.pickPicture('b.png');
        await tester.pump(const Duration(seconds: 1));
        await phone.begins(2);
        await phone.type(_words);
        await phone.tapSend();
        await act(phone);
        await tester.pump();
        expect(phone.sendTurns, findsNothing);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.messages, isEmpty, reason: 'never without a.png');
        expect(phone.boxText, _words);
        expect(phone.shown, [there, there]);
        await phone.tapSend();
        await phone.begins(3);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.sentTexts, [_words]);
        await phone.close();
      });

      testWidgets('$what: one kept is drawn as one there, and its cross takes '
          'it off, as it is in no prompt', (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await act(phone);
        await tester.pump();
        final faces = find.descendant(
          of: phone.item(there),
          matching: find.byType(Opacity),
        );
        expect(tester.widget<Opacity>(faces.first).opacity, 1);
        await tester.tap(phone.remove);
        await tester.pump();
        expect(phone.shown, isEmpty);
        await phone.type(_words);
        await phone.tapSend();
        await tester.pump(const Duration(seconds: 1));
        expect(phone.sentTexts, [_words]);
        expect(phone.uploads, hasLength(1));
        await phone.close();
      });

      testWidgets('$what: the cross of one kept is on its corner', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await act(phone);
        await tester.pump();
        _expectOnCorner(tester, phone.item(there));
        await phone.close();
      });

      testWidgets('$what: a tap on one kept opens it, and leaves it in the '
          'box', (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await act(phone);
        await tester.pump();
        await tester.tap(phone.item(there));
        await frames(tester);
        expect(phone.shown, [there]);
        expect(find.byType(MediaPreviewPage), findsOneWidget);
        await tester.tap(find.byKey(const ValueKey('tty-back')));
        await frames(tester);
        await frames(tester);
        await phone.close();
      });

      testWidgets('$what, and the agent asks: nothing goes into its question, '
          'and all stays in the box until it is answered', (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await phone.type(_words);
        await act(phone);
        final answered = _asks(phone);
        await phone.tapSend();
        await phone.beginsNoMoreThan(1);
        expect(phone.messages, isEmpty);
        expect(phone.boxText, _words);
        expect(phone.shown, [there]);
        expect(find.text(_answerFirst), findsOneWidget);

        answered();
        // The person swipes the words away from over the Send.
        ScaffoldMessenger.of(tester.element(find.byType(ChatComposer)))
            .hideCurrentSnackBar();
        await frames(tester);
        await phone.tapSend();
        await phone.begins(2);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.sentTexts, [_words]);
        await phone.close();
      });

      testWidgets('$what: one nobody can say of is never put in twice: it '
          'stays failed for the person to decide', (tester) async {
        final phone = await open(tester);
        await phone.putUnknown();
        await tester.pump(const Duration(seconds: 1));
        await phone.type(_words);
        await act(phone);
        await tester.pump();
        expect(phone.shown, [unknown]);
        await phone.tapSend();
        await phone.beginsNoMoreThan(1);
        await phone.close();
      });

      testWidgets('$what: one its message took before is never put in '
          'twice', (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        await tester.pump(const Duration(seconds: 1));
        await phone.type(_words);
        await phone.tapSend();
        await tester.pump(const Duration(seconds: 1));
        expect(phone.sentTexts, [_words]);
        await act(phone);
        await tester.pump();
        expect(phone.shown, isEmpty);
        await phone.type('And the footer');
        await phone.tapSend();
        await phone.beginsNoMoreThan(1);
        expect(phone.sentTexts, [_words, 'And the footer']);
        await phone.close();
      });

      testWidgets(
        '$what: one somebody else\'s line may have taken from the old '
        'prompt is never put in twice',
        (tester) async {
          final phone = await open(tester);
          await phone.putThere();
          await tester.pump(const Duration(seconds: 1));
          await phone.type(_words);
          await act(phone);
          await phone.hears('turn_started', {'userMessage': '[Image #1] look'});
          await tester.pump();
          expect(phone.shown, [unknown]);
          await phone.tapSend();
          await phone.beginsNoMoreThan(1);
          await phone.close();
        },
      );
    }

    // A picture never goes in while the agent is asking (#6162): it is kept, and goes at the next Send.
    for (final isPicture in [true, false]) {
      final one = isPicture ? 'picture' : 'file';
      testWidgets('a $one picked while the agent asks is kept in the box, and '
          'goes in at the next Send once it is answered', (tester) async {
        final phone = await open(tester);
        final answered = _asks(phone);
        await (isPicture ? phone.pickPicture() : phone.pickFile('a.md'));
        await phone.beginsNoMoreThan(0);
        expect(phone.shown, hasLength(1));
        expect(phone.remove, findsOneWidget);
        await phone.type(_words);
        await phone.tapSend();
        await phone.beginsNoMoreThan(0);
        expect(phone.messages, isEmpty);
        answered();
        ScaffoldMessenger.of(tester.element(find.byType(ChatComposer)))
            .hideCurrentSnackBar();
        await frames(tester);
        await phone.tapSend();
        await phone.begins(1);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.sentTexts, [_words]);
        await phone.close();
      });
    }

    testWidgets('a Send refused while the agent asks closes the keyboard, so '
        'its question shows on the smallest phone; words and picture stay, and '
        'a Send that goes keeps it open', (tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.putThere();
      await tester.pump(const Duration(seconds: 1));
      await phone.type(_words);
      phone.app.sentMessages.engineGone('m', 'a');
      await tester.pump();
      final answered = _asks(phone);
      final box = find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(EditableText),
      );
      bool typing() => tester.widget<EditableText>(box).focusNode.hasFocus;
      expect(typing(), isTrue);
      await phone.tapSend();
      await frames(tester);
      expect(typing(), isFalse);
      expect(tester.testTextInput.isVisible, isFalse);
      expect(phone.boxText, _words);
      expect(phone.shown, [there]);

      answered();
      ScaffoldMessenger.of(tester.element(find.byType(ChatComposer)))
          .hideCurrentSnackBar();
      await frames(tester);
      await tester.tap(box);
      await frames(tester);
      expect(typing(), isTrue);
      await phone.tapSend();
      await phone.begins(2);
      expect(typing(), isTrue);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      expect(typing(), isTrue);
      await phone.close();
    });

    testWidgets('a second try while the agent asks keeps it in the box, and it '
        'goes in at the next Send', (tester) async {
      final phone = await open(tester);
      await phone.putNotSent();
      await tester.pump(const Duration(seconds: 1));
      final answered = _asks(phone);
      await tester.tap(phone.tryAgain);
      await tester.pump();
      await phone.beginsNoMoreThan(1);
      expect(phone.shown, [there]);
      answered();
      await phone.type(_words);
      await phone.tapSend();
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      await phone.close();
    });

    testWidgets('the cross of one that failed before does not take it back: '
        'that one was not going with the words', (tester) async {
      final phone = await open(tester);
      await phone.putNotSent();
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('two.png');
      await phone.begins(2);
      await phone.type(_words);
      await phone.tapSend();
      await tester.tap(phone.remove);
      await tester.pump();
      expect(phone.shown, [onItsWay]);
      expect(phone.sendTurns, findsOneWidget);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('reading in the conversation, and a look at the picture, do '
        'not take it back', (tester) async {
      final phone = await pressed(tester);
      await tester.drag(find.byType(ChatTranscriptView), const Offset(0, 80));
      await frames(tester);
      await tester.tap(phone.item(onItsWay));
      await frames(tester);
      expect(find.byType(MediaPreviewPage), findsOneWidget);
      await picturesLoaded(tester);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      await phone.close();
    });

    testWidgets('signed out there meanwhile: the words stay, never typed into '
        'its sign-in', (tester) async {
      final phone = await pressed(tester);
      await phone.signsOut();
      expect(find.text('Sign in'), findsOneWidget);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(phone.messages, isEmpty);
      expect(phone.boxText, _words);
      await phone.close();
    });

    testWidgets('pressed twice, it goes once', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.type(_words);
      await tester.tap(find.byTooltip('Send'));
      await tester.tap(find.byTooltip('Send'), warnIfMissed: false);
      await tester.pump();
      await tester.tap(phone.sendTurns, warnIfMissed: false);
      expect(phone.messages, isEmpty);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 3));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      await phone.close();
    });

    testWidgets('words spoken go at once, and the picture stays on its way', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.speak('and the footer');
      expect(phone.sentTexts, ['and the footer']);
      expect(phone.shown, [onItsWay]);
      await phone.close();
    });
  });

  group('a message sent', () {
    testWidgets('takes what is in the prompt, or may be; what is on its way '
        'and what was not sent stay', (tester) async {
      final phone = await open(tester);
      await phone.putThere('there.png');
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('unknown.png');
      await phone.begins(2);
      await phone.accepts();
      await phone.fails();
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('not-sent.png');
      await phone.begins(3);
      await phone.refuses();
      await phone.pickPicture('on-its-way.png');
      await phone.begins(4);
      expect(phone.shown, [there, unknown, notSent, onItsWay]);

      await phone.speak(_words);
      expect(phone.sentTexts, [_words]);
      expect(phone.shown, [notSent, onItsWay]);
      expect(find.text(pictureLeft), findsNothing);
      await phone.close();
    });

    testWidgets('that the line did not take leaves its words and the picture '
        'in the box, and they go together at the next press', (tester) async {
      final phone = await open(tester);
      await phone.putThere();
      await tester.pump(const Duration(seconds: 1));
      await phone.type(_words);
      phone.takesMessages = false;
      await phone.tapSend();
      await frames(tester);
      expect(phone.messages, isEmpty);
      expect(phone.boxText, _words);
      expect(phone.shown, [there]);

      phone.takesMessages = true;
      await phone.tapSend();
      await frames(tester);
      expect(phone.sentTexts, [_words]);
      expect(phone.boxText, isEmpty);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('come back, its words are in the box with the line of today, '
        'and the picture is not', (tester) async {
      final phone = await open(tester);
      await phone.putThere();
      await tester.pump(const Duration(seconds: 1));
      await phone.type(_words);
      await phone.tapSend();
      expect(phone.shown, isEmpty);
      await phone.hears('message_outcome', {
        'messageId': phone.messages.single['messageId'],
        'state': 'refused',
        'message': _refused,
      });
      expect(phone.boxText, _words);
      expect(find.text('$_refused $pictureLeft'), findsOneWidget);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('come back says nothing of a picture that was cleared out of '
        'the prompt before', (tester) async {
      final phone = await open(tester);
      await phone.putThere();
      await tester.pump(const Duration(seconds: 1));
      phone.session().clearPrompt();
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.shown, isEmpty);
      await phone.type(_words);
      await phone.tapSend();
      await phone.refusesMessage(_refused);
      expect(phone.boxText, _words);
      expect(find.text(_refused), findsOneWidget);
      await phone.close();
    });

    testWidgets('by the terminal of a page opened anew says it too', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.putThere();
      await tester.pump(const Duration(seconds: 1));
      await phone.app.closePane(phone.app.paneOfAgent('m', 'a')!.id);
      await phone.openTerminal('a');
      await phone.show('b');
      await phone.show('a');
      expect(phone.shown, [there]);
      await phone.type(_words);
      await phone.tapSend();
      await phone.hears('message_outcome', {
        'messageId': phone.messages.single['messageId'],
        'state': 'refused',
        'message': _refused,
      });
      expect(find.text('$_refused $pictureLeft'), findsOneWidget);
      await phone.close();
    });
  });

  group('in the first session the first one picked takes the place of the task '
      'ready in the prompt, and stands there for', () {
    for (final (what, say) in <(String, _Step)>[
      (
        'what is typed',
        (phone) async {
          await phone.type(_words);
          await phone.tapSend();
        },
      ),
      ('what is said', (phone) => phone.speak(_words)),
    ]) {
      testWidgets(what, (tester) async {
        final phone = await open(tester);
        phone.app.firstSessionLine = (
          machineId: 'm',
          agentId: 'a',
          text: OnboardingCopy.micSayWhat,
        );
        await phone.pickPicture('one.png');
        await phone.begins(1);
        expect(phone.keys.join(), matches(RegExp('^\x0b+\x15+\$')));
        phone.keys.clear();
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 1));
        await phone.putThere('two.png');
        await tester.pump(const Duration(seconds: 1));
        expect(phone.shown, [there, there]);

        await say(phone);
        await frames(tester);
        expect(phone.sentTexts, [_words]);
        expect(phone.keys, isEmpty, reason: 'the pictures were not cleared');
        expect(phone.shown, isEmpty);
        await phone.close();
      });
    }

    testWidgets('one not sent: there is nothing to keep, and the words take '
        'the place', (tester) async {
      final phone = await open(tester);
      phone.app.firstSessionLine = (
        machineId: 'm',
        agentId: 'a',
        text: OnboardingCopy.micSayWhat,
      );
      await phone.putNotSent();
      phone.keys.clear();
      await phone.type(_words);
      await phone.tapSend();
      await frames(tester);
      expect(phone.sentTexts, [_words]);
      expect(phone.keys, isNotEmpty);
      expect(phone.shown, [notSent]);
      await phone.close();
    });
  });

  group('the chat left', () {
    testWidgets('with one on its way: it goes on, and is there on the way '
        'back', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.show('b');
      expect(phone.shown, isEmpty, reason: 'it is not of this agent');
      await phone.accepts();
      await phone.pastes();
      await phone.show('a');
      expect(phone.shown, [there]);
      await phone.close();
    });

    for (final (what, sent, label) in [
      ('before its last piece had left', false, notSent),
      ('after its last piece had left', true, unknown),
    ]) {
      testWidgets('and its terminal closed, $what: ${label.split('. ').last}', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.pickPicture('one.png');
        await phone.begins(1);
        await phone.pickPicture('two.png');
        if (sent) await phone.accepts();
        await phone.show('b');
        await phone.app.closePane(phone.app.paneOfAgent('m', 'a')!.id);
        await tester.pump(const Duration(seconds: 1));
        await phone.show('a');
        await phone.waitsInVain([label, onItsWay]);
        expect(phone.shown, [label, notSent]);
        expect(phone.uploads, hasLength(1));
        await phone.close();
      });
    }

    testWidgets('while the picker was open: the picture is the agent\'s it was '
        'picked for', (tester) async {
      final phone = await open(tester);
      final picked = Completer<String?>();
      phone.picker = () => picked.future;
      await phone.attach('Photos');
      await phone.show('b');
      picked.complete(phone.file('photo.png').path);
      await frames(tester);
      expect(phone.shown, isEmpty);
      await phone.show('a');
      expect(phone.shown, [onItsWay]);
      await phone.close();
    });

    testWidgets('and the agent deleted in the middle: nothing is left of it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      expect(phone.shown, [onItsWay]);
      await phone.show('b');
      await phone.hears('agent_deleted', {'agentId': 'a'});
      await tester.pump(const Duration(seconds: 2));
      expect(phone.shown, isEmpty);
      expect(tester.takeException(), isNull);
      await phone.close();
    });
  });

  group('somebody else sends', () {
    const marked = '[Image #1] look at this';

    for (final (what, act, after) in <(String, _Step, List<String>)>[
      (
        'a message with a mark',
        (phone) => phone.hears('turn_started', {'userMessage': marked}),
        [],
      ),
      (
        'a message with a mark, into a running turn',
        (phone) => phone.hears('user_message', {'content': marked}),
        [],
      ),
      (
        'a message without one',
        (phone) => phone.hears('turn_started', {'userMessage': 'look at this'}),
        [there],
      ),
      (
        'nothing: an older one is said again',
        (phone) =>
            phone.hears('user_message', {'content': marked}, replay: true),
        [there],
      ),
    ]) {
      testWidgets('$what: ${after.isEmpty ? 'the picture goes' : 'it stays'}', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.putThere();
        await act(phone);
        expect(phone.shown, after);
        await phone.close();
      });
    }

    testWidgets('only what was pasted goes', (tester) async {
      final phone = await open(tester);
      await phone.putThere('there.png');
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('unknown.png');
      await phone.begins(2);
      await phone.accepts();
      await phone.fails();
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('not-sent.png');
      await phone.begins(3);
      await phone.refuses();
      await phone.hears('turn_started', {'userMessage': marked});
      expect(phone.shown, [unknown, notSent]);
      await phone.close();
    });

    testWidgets('a line of this phone\'s own message is not somebody else\'s', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.putThere('one.png');
      await tester.pump(const Duration(seconds: 1));
      await phone.type(_words);
      await phone.tapSend();
      await phone.putThere('two.png');
      await phone.hears('turn_started', {'userMessage': '[Image #1] $_words'});
      expect(phone.shown, [there]);
      await tester.pump(const Duration(seconds: 1));
      await phone.hears('user_message', {'content': '[Image #1] $_words'});
      expect(phone.shown, [there]);
      await phone.close();
    });

    for (final (what, missed, after) in [
      ('one with a mark', marked, <String>[]),
      ('one without', 'look at this', [there]),
    ]) {
      testWidgets('$what while the phone\'s line was lost: it is known once '
          'the chat is read again', (tester) async {
        final phone = await open(tester);
        phone.page = [
          chatEvent('user_message', {'content': '[Image #1] an older one'}),
          answer('Seen.'),
          ...phone.page,
        ];
        await phone.drops();
        await phone.returns();
        expect(find.textContaining('an older one'), findsOneWidget);
        await phone.putThere();
        await phone.drops();
        phone.page = [
          ...phone.page,
          chatEvent('user_message', {'content': missed}),
        ];
        await phone.returns();
        expect(find.textContaining('look at this'), findsOneWidget);
        expect(phone.shown, after);
        await phone.close();
      });
    }

    testWidgets('nothing while it was lost: it stays, whatever older line the '
        'chat reads again', (tester) async {
      final phone = await open(tester);
      phone.page = [
        chatEvent('user_message', {'content': '[Image #1] an older one'}),
        answer('Seen.'),
        ...phone.page,
      ];
      await phone.drops();
      await phone.returns();
      await phone.putThere();
      await phone.drops();
      await phone.returns();
      expect(phone.shown, [there]);
      await phone.close();
    });

    testWidgets('a new conversation has nothing of what was pasted before, '
        'which the box keeps to go in again at Send', (tester) async {
      final phone = await open(tester);
      await phone.putThere('one.png');
      await phone.hears('agent_synced', {
        'agent': agentJson('a', name: 'renamed', sessionId: 'session-a'),
      });
      expect(phone.shown, [there]);
      await tester.pump(const Duration(seconds: 1));
      await phone.pickPicture('two.png');
      await phone.begins(2);
      await phone.refuses();
      await phone.hears('agent_synced', {
        'agent': agentJson('a', sessionId: 'session-new'),
      });
      expect(phone.shown, [there, notSent]);
      expect(phone.app.sentMessages.attachments('m', 'a').inPrompt, isEmpty);
      await phone.close();
    });

    testWidgets('a new conversation heard of in the middle, as Codex tells of '
        'it: the one on its way goes on, and the words wait for it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.type(_words);
      await phone.tapSend();
      await phone.hears('agent_synced', {
        'agent': agentJson('a', sessionId: 'session-new'),
      });
      expect(phone.shown, [onItsWay]);
      expect(phone.sendTurns, findsOneWidget);
      await phone.accepts();
      await phone.pastes();
      await tester.pump(const Duration(seconds: 1));
      await tester.pump();
      expect(phone.sentTexts, [_words]);
      expect(phone.shown, isEmpty);
      await phone.close();
    });
  });

  group('in this phone\'s own terminal', () {
    for (final (what, act) in <(String, void Function(TerminalSession))>[
      (
        'Enter takes it along',
        (session) => session.terminal.keyInput(TerminalKey.enter),
      ),
      ('a cleared prompt has it no more', (session) => session.clearPrompt()),
    ]) {
      testWidgets(what, (tester) async {
        final phone = await open(tester);
        await phone.putThere();
        act(phone.session());
        await tester.pump(const Duration(milliseconds: 50));
        expect(phone.shown, isEmpty);
        await phone.close();
      });
    }
  });

  group('a double tap', () {
    testWidgets('on one that was not sent sends it once, and opens nothing', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.refuses();
      await tester.tap(phone.item(notSent));
      await tester.pump(const Duration(milliseconds: 100));
      await tester.tap(phone.item(onItsWay));
      await frames(tester);
      expect(find.byType(MediaPreviewPage), findsNothing);
      await phone.begins(2);
      await phone.beginsNoMoreThan(2);
      await phone.close();
    });

    testWidgets('on a cross takes one off, not the next that comes in its '
        'place', (tester) async {
      final phone = await open(tester);
      for (final (i, name) in ['one.png', 'two.png'].indexed) {
        await phone.pickPicture(name);
        await phone.begins(i + 1);
        await phone.refuses();
      }
      final cross = tester.getCenter(phone.remove.first);
      await tester.tapAt(cross);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.tapAt(cross);
      await tester.pump();
      expect(phone.shown, [notSent]);
      // Half a second after the first, which the second put off by nothing.
      await tester.pump(const Duration(milliseconds: 450));
      await tester.tapAt(cross);
      await tester.pump();
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    for (final (what, area, after)
        in <(String, Finder Function(AttachPhone), List<String>)>[
          ('arrows', (phone) => _arrow, [onItsWay, onItsWay, onItsWay]),
          ('crosses', (phone) => phone.remove, []),
        ]) {
      testWidgets('is not three quick taps on the $what of three', (
        tester,
      ) async {
        final phone = await open(tester);
        for (var i = 0; i < 3; i++) {
          await phone.putNotSent();
        }
        await tester.pump(const Duration(seconds: 1));
        expect(phone.shown, [notSent, notSent, notSent]);
        for (var i = 0; i < 3; i++) {
          await tester.tap(area(phone).last);
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 200));
        }
        expect(phone.shown, after);
        await phone.close();
      });
    }

    for (final (name, size, count) in [
      ('two on the smallest phone', smallestPhone, 2),
      ('three on it', smallestPhone, 3),
      ('three on a wide one', largePhone, 3),
    ]) {
      for (final by in [Offset.zero, const Offset(-6, 0), const Offset(0, 6)]) {
        for (final gap in [250, 700]) {
          testWidgets('is not two taps, $gap ms apart, on the first two arrows '
              'of $name, $by off their middle: both go again', (tester) async {
            final phone = await open(tester, size: size);
            for (var i = 0; i < count; i++) {
              await phone.putNotSent();
            }
            await tester.pump(const Duration(seconds: 1));
            await tester.drag(find.byType(ChatAttached), const Offset(400, 0));
            await frames(tester);
            // Where they stood before the first tap: a thumb goes by that.
            final places = [
              for (var i = 0; i < 2; i++)
                tester.getCenter(phone.item(notSent).at(i)) + by,
            ];
            for (final place in places) {
              await tester.tapAt(place);
              await tester.pump();
              await tester.pump(Duration(milliseconds: gap));
            }
            expect(phone.shown, [
              onItsWay,
              onItsWay,
              for (var i = 2; i < count; i++) notSent,
            ]);
            expect(find.byType(MediaPreviewPage), findsNothing);
            await phone.close();
          });
        }
      }
    }

    testWidgets('is not a tap on the second arrow just as the first one, sent '
        'again, is there: nothing has moved', (tester) async {
      final phone = await open(tester, size: smallestPhone);
      await phone.putNotSent();
      await phone.putNotSent();
      await tester.pump(const Duration(seconds: 1));
      final second = tester.getCenter(phone.item(notSent).last);
      await tester.tap(phone.item(notSent).first);
      await phone.begins(3);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, [there, notSent]);
      expect(tester.getCenter(phone.item(notSent)), second);
      await tester.tapAt(second);
      await tester.pump();
      expect(phone.shown, [there, onItsWay]);
      await phone.close();
    });

    testWidgets('and a quick tap where the next cross stood take off no third '
        'one', (tester) async {
      final phone = await open(tester, size: largePhone);
      for (var i = 0; i < 3; i++) {
        await phone.putNotSent();
      }
      await tester.pump(const Duration(seconds: 1));
      final items = [...phone.app.sentMessages.attachments('m', 'a').items];
      final places = [
        for (var i = 0; i < 2; i++) tester.getCenter(phone.remove.at(i)),
      ];
      for (final place in places) {
        await tester.tapAt(place);
        await tester.pump(const Duration(milliseconds: 250));
      }
      expect(phone.app.sentMessages.attachments('m', 'a').items, [
        items[1],
        items[2],
      ]);
      await phone.close();
    });
  });

  testWidgets('a picture looked at leaves the row where it was', (
    tester,
  ) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.putNotSent();
    for (var i = 1; i < 6; i++) {
      await phone.putThere('$i.png');
      await tester.pump(const Duration(seconds: 1));
    }
    await tester.drag(find.byType(ChatAttached), const Offset(-600, 0));
    await frames(tester);
    final last = tester.getRect(phone.presses.last);
    await tester.tap(phone.presses.last);
    await frames(tester, count: 10);
    Navigator.of(tester.element(find.byType(MediaPreviewPage))).pop();
    await frames(tester, count: 10);
    expect(find.byType(MediaPreviewPage), findsNothing);
    expect(tester.getRect(phone.presses.last), last);
    await phone.close();
  });

  testWidgets('a picture closed while its page still came in hides no one not '
      'sent as the chat is swiped back to', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.putNotSent();
    for (var i = 1; i < 6; i++) {
      await phone.putThere('$i.png');
      await tester.pump(const Duration(seconds: 1));
    }
    await phone.showPager();
    await tester.drag(find.byType(ChatAttached), const Offset(-600, 0));
    await frames(tester);
    await tester.tap(phone.presses.last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    Navigator.of(
      tester.element(find.byType(MediaPreviewPage, skipOffstage: false)),
    ).pop();
    await frames(tester, count: 15);
    await phone.swipe(back: false);
    await phone.swipe(back: true);
    await frames(tester, count: 10);
    expect(
      tester.getRect(phone.item(notSent)).left,
      greaterThanOrEqualTo(tester.getRect(find.byType(ChatAttached)).left),
    );
    await phone.close();
  });

  testWidgets('a finger that rests on the row as its message goes lifts '
      'without an error', (tester) async {
    final phone = await open(tester);
    await phone.pickPicture();
    await phone.begins(1);
    await phone.type(_words);
    await phone.tapSend();
    final finger = await tester.startGesture(
      tester.getCenter(phone.item(onItsWay)),
    );
    await phone.accepts();
    await phone.pastes();
    await tester.pump(const Duration(seconds: 1));
    await frames(tester);
    expect(phone.sentTexts, [_words]);
    expect(find.byType(ChatAttached), findsNothing);
    await finger.up();
    await tester.pump();
    expect(tester.takeException(), isNull);
    await phone.close();
  });

  group('a file', () {
    testWidgets('is shown by its name, and goes as a picture does', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickFile('notes.md');
      expect(phone.shown, ['notes.md. On its way']);
      expect(find.text('notes.md'), findsOneWidget);
      expect(phone.spinners, findsOneWidget);
      await phone.begins(1);
      expect(phone.uploads.single['uploadKind'], 'file');
      expect(phone.uploads.single['filename'], 'notes.md');
      await phone.refuses();
      expect(phone.shown, ['notes.md. Not sent, try again']);
      expect(find.text('Not sent'), findsOneWidget);

      await tester.tap(phone.item('notes.md. Not sent, try again'));
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      expect(phone.shown, ['notes.md']);
      // There is no page for a file: a tap opens nothing.
      await tester.pump(const Duration(seconds: 1));
      await tester.tap(phone.item('notes.md'), warnIfMissed: false);
      await frames(tester);
      expect(find.byType(MediaPreviewPage), findsNothing);

      await phone.type('Read it');
      await phone.tapSend();
      expect(phone.sentTexts, ['Read it']);
      expect(phone.shown, isEmpty);
      await phone.close();
    });

    testWidgets('stands apart in the prompt from what comes after it: another '
        'file, and the words', (tester) async {
      final phone = await open(tester);
      for (final (i, name) in ['notes.txt', 'more.txt'].indexed) {
        await phone.pickFile(name);
        await phone.begins(i + 1);
        await phone.accepts();
        await phone.pastes();
        await tester.pump(const Duration(seconds: 1));
      }
      await phone.type('look');
      await phone.tapSend();
      expect(phone.sentTexts, ['look']);
      expect(phone.prompt, '/drops/notes.txt /drops/more.txt look');
      await phone.close();
    });

    testWidgets('has the paper clip, and in its place the spinner, then the '
        'arrow, with the cross on the card\'s corner', (tester) async {
      final phone = await open(tester);
      await phone.pickFile('a.md');
      await phone.begins(1);
      final clip = find.byIcon(LucideIcons.paperclip300);
      Offset before(Finder sign) =>
          tester.getCenter(sign) - tester.getRect(find.text('a.md')).centerLeft;
      expect(clip, findsNothing);
      final spinner = before(phone.spinners);
      expect(spinner.dx, lessThan(0));
      await phone.refuses();
      expect(before(_arrow), spinner);
      expect(clip, findsNothing);
      _expectOnCorner(tester, phone.item(_fileNotSent));
      await tester.tap(_arrow);
      await phone.begins(2);
      await phone.accepts();
      await phone.pastes();
      expect(before(clip), spinner);
      await phone.close();
    });

    testWidgets('with a name too long for two lines is cut in its middle, at '
        'any text size', (tester) async {
      final phone = await open(tester, size: smallestPhone);
      const long = 'server-log-of-last-night-with-a-long-name-🚀-2.txt';
      await phone.pickFile(long);
      for (final scale in textScales) {
        phone.textScale = scale;
        await phone.show('a');
        expect(phone.shown, ['$long. On its way']);
        final card = phone.item('$long. On its way');
        final name = find.descendant(of: card, matching: find.byType(RichText));
        final words = tester.renderObject<RenderParagraph>(name);
        final cut = words.text.toPlainText();
        final [start, end] = cut.split('…');
        expect(long, startsWith(start));
        expect(long, endsWith(end));
        expect(start, isNotEmpty);
        // At text larger than the app has, there is a line of few letters.
        expect(end, endsWith(scale <= 19 / 14 ? '2.txt' : 't'));
        expect(words.didExceedMaxLines, isFalse, reason: '×$scale');
        expect(
          tester.getRect(name).height,
          lessThanOrEqualTo(tester.getRect(card).height),
        );
      }
      await phone.close();
    });

    testWidgets('that nobody can say of has its own line', (tester) async {
      final phone = await open(tester);
      await phone.pickFile('notes.md');
      await phone.begins(1);
      await phone.accepts();
      await phone.fails();
      expect(phone.shown, ["notes.md. May still be in the agent's prompt"]);
      expect(find.text(fileLeft), findsOneWidget);
      expect(find.text(pictureLeft), findsNothing);
      await phone.close();
    });

    testWidgets('goes with somebody else\'s message that names it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickFile('my notes.md');
      await phone.begins(1);
      await phone.accepts();
      await phone.pastes();
      await phone.hears('turn_started', {'userMessage': 'see my notes.md'});
      expect(find.text('my notes.md'), findsOneWidget);
      await phone.hears('turn_started', {
        'userMessage': '/home/x/paste-drops/0a1b2c3d-my notes.md see this',
      });
      expect(find.text('my notes.md'), findsNothing);
      await phone.close();
    });

    testWidgets('too large is not sent, and says why', (tester) async {
      final phone = await open(tester);
      final big = phone.file('big.txt');
      big.openSync(mode: FileMode.append)
        ..truncateSync(terminalLocalPasteFileMaxPayloadBytes + 1)
        ..closeSync();
      pickTerminalFile = () async => XFile(big.path);
      await phone.attach('Files');
      await phone.until(
        () => phone.shown.single == 'big.txt. Not sent, try again',
        'it is known',
      );
      await frames(tester);
      expect(find.text('big.txt is larger than 20 MB'), findsOneWidget);
      expect(phone.uploads, isEmpty);
      await phone.close();
    });
  });

  testWidgets('the whole row and what is said under it stand between the title '
      'and the words, and nothing overflows: the smallest phone, any text size, '
      'the keyboard up and down', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.putUnknown();
    await phone.putNotSent();
    await phone.type('one\ntwo\nthree\nfour\nfive\nsix\nseven');

    final failures = <String>[];
    for (final scale in textScales) {
      final errors = await collectErrors(() async {
        phone.textScale = scale;
        await tester.pumpWidget(const SizedBox());
        lowerKeyboard(tester);
        await phone.show('a');
        for (final up in [false, true]) {
          if (up) raiseKeyboard(tester);
          await frames(tester);
          Rect at(Finder finder) => tester.getRect(finder);
          expect(
            at(find.byTooltip('Send')).bottom,
            lessThanOrEqualTo(
              smallestPhone.size.height - (up ? smallestPhone.keyboard : 0),
            ),
          );
          // The title floats over the top of the page. At text larger than the app has the row may be under its end.
          if (scale <= 19 / 14) {
            expect(
              at(phone.item(notSent)).top,
              greaterThanOrEqualTo(at(find.text('main')).bottom),
              reason: '×$scale, the keyboard up: $up',
            );
          }
          final said = find.text(pictureLeft);
          final line = at(
            find
                .ancestor(
                  of: said,
                  matching: find.byType(SingleChildScrollView),
                )
                .first,
          );
          expect(
            line.top,
            greaterThanOrEqualTo(at(find.text('Not sent')).bottom),
          );
          expect(at(said).top, inInclusiveRange(line.top, line.top + 4));
          // A line of it at the least, and the rest is scrolled to.
          expect(line.height, greaterThan(AppType.captionSize * scale));
          expect(
            line.bottom,
            lessThanOrEqualTo(at(find.byType(TextField)).top),
          );
        }
      });
      failures.addAll([for (final error in errors) '×$scale: $error']);
    }
    expect(failures, isEmpty, reason: failures.join('\n'));
    await phone.close();
  });

  group('the list of `/` commands has the room the box leaves it:', () {
    for (final (what, size) in [
      ('the smallest phone', smallestPhone),
      ('an iPhone SE', smallPhone),
      ('an iPhone 15', _iPhone15),
      ('a large phone', largePhone),
    ]) {
      for (final (has, act) in <(String, _Step)>[
        ('nothing', (_) async {}),
        ('a picture', (phone) => phone.putThere()),
        ('one not sent', (phone) => phone.putNotSent()),
      ]) {
        testWidgets('$what, with $has in the box', (tester) async {
          final phone = await open(tester, size: size)
            ..commands = 12;
          await act(phone);
          for (final scale in [1.0, 19 / 14]) {
            phone.textScale = scale;
            final errors = await collectErrors(() async {
              await phone.show('a');
              raiseKeyboard(tester);
              await phone.typeAt('/');
            });
            expect(errors, isEmpty, reason: '×$scale');
            Rect at(Finder finder) => tester.getRect(finder);
            expect(
              at(find.byTooltip('Send')).bottom,
              lessThanOrEqualTo(size.size.height - size.keyboard),
            );
            if (has != 'nothing') {
              expect(
                at(find.byType(TextField)).top,
                greaterThanOrEqualTo(at(phone.presses.first).bottom),
              );
            }
            // There it has no room for one command between the title and the box.
            if (size == smallestPhone && has != 'nothing') {
              expect(find.byType(CommandList), findsNothing);
              continue;
            }
            final list = at(find.byType(CommandList));
            expect(
              list.top,
              greaterThanOrEqualTo(at(find.text('main')).bottom),
            );
            expect(list.bottom, lessThan(at(_card).top));
            expect(at(find.text('/command-1')).bottom, lessThan(list.bottom));
          }
          if (find.byType(CommandList).evaluate().isNotEmpty) {
            await tester.tap(find.text('/command-1'));
            await tester.pump();
            expect(phone.boxText, '/command-1 ');
          }
          await phone.close();
        });
      }
    }
  });

  for (final brightness in Brightness.values) {
    for (final (state, get) in <(String, _Step)>[
      ('at rest', (_) async => FocusManager.instance.primaryFocus?.unfocus()),
      ('typed into', (_) async {}),
      ('signed out', (phone) => phone.signsOut()),
    ]) {
      for (final words in ['', _words]) {
        final what = words.isEmpty ? 'empty' : 'with words';
        testWidgets('the box has no frame or fill inside it, and its words '
            'begin where the pictures do: $what, $state, ${brightness.name}', (
          tester,
        ) async {
          setLook(brightness);
          final boundary = GlobalKey();
          final phone = AttachPhone(
            tester,
            brightness: brightness,
            wrap: (app) => RepaintBoundary(key: boundary, child: app),
          );
          await phone.open();
          await phone.pickPicture();
          await phone.type(words);
          await get(phone);
          await frames(tester);
          final box = find.byType(TextField);
          final field = find.descendant(
            of: box,
            matching: find.byType(EditableText),
          );
          final typing = tester.widget<EditableText>(field);
          expect(typing.focusNode.hasFocus, state == 'typed into');
          expect(typing.readOnly, state == 'signed out');
          expect(await _colorsAround(tester, boundary, tester.getRect(box)), {
            AppPalette.cardBg.toARGB32(),
          });
          final hint = find.textContaining('Ask anything');
          expect(
            tester.getRect(words.isEmpty ? hint : field).left,
            tester.getRect(phone.item(onItsWay)).left,
          );
          await phone.close();
        });
      }
    }
  }

  // Six, as ever, and fewer only where the room between the title and the keyboard ends.
  for (final (where, size, scale, alone, beside) in [
    ('the smallest phone', smallestPhone, 1.0, 6, 2),
    ('the smallest phone, the largest text', smallestPhone, 19 / 14, 4, 1),
    ('an iPhone SE', smallPhone, 1.0, 6, 6),
    ('an iPhone SE, the largest text', smallPhone, 19 / 14, 6, 4),
    ('an iPhone 15', _iPhone15, 1.0, 6, 6),
    ('a large phone, the largest text', largePhone, 19 / 14, 6, 6),
    ('an iPhone 15 on its side', _iPhone15OnItsSide, 1.0, 1, 1),
  ]) {
    for (final (what, act, lines) in <(String, _Step, int)>[
      ('alone', (_) async {}, alone),
      ('under one not sent', (phone) => phone.putNotSent(), beside),
    ]) {
      testWidgets('with the keyboard up $lines of the words\' lines show on '
          '$where, $what', (tester) async {
        final phone = await open(tester, size: _iPhone15);
        await act(phone);
        setPhone(tester, size);
        phone.textScale = scale;
        await phone.show('a');
        raiseKeyboard(tester);
        await phone.typeAt('one\ntwo\nthree\nfour\nfive\nsix\nseven');
        final box = find.byType(TextField);
        final words = tester
            .state<EditableTextState>(
              find.descendant(of: box, matching: find.byType(EditableText)),
            )
            .renderEditable;
        expect(
          words.size.height,
          closeTo(lines * words.preferredLineHeight, 3),
        );
        expect(
          tester
              .state<ScrollableState>(
                find.descendant(of: box, matching: find.byType(Scrollable)),
              )
              .axisDirection,
          AxisDirection.down,
        );
        final (cursor, height) = phone.cursor;
        expect(cursor.bottom, lessThanOrEqualTo(height + 1));
        Rect at(Finder finder) => tester.getRect(finder);
        expect(
          at(find.byTooltip('Send')).bottom,
          lessThanOrEqualTo(size.size.height - size.keyboard),
        );
        if (what != 'alone') {
          expect(
            at(find.text('Not sent')).bottom,
            lessThanOrEqualTo(at(box).top),
          );
        }
        // On its side the phone has no room for both the title and the row.
        if (size != _iPhone15OnItsSide) {
          expect(
            at(_card).top,
            greaterThanOrEqualTo(at(find.text('main')).bottom),
          );
        }
        await phone.close();
      });
    }
  }

  void expectCursorInSight(AttachPhone phone, String when) {
    final (cursor, height) = phone.cursor;
    expect(cursor.top, greaterThanOrEqualTo(-1), reason: when);
    expect(cursor.bottom, lessThanOrEqualTo(height + 1), reason: when);
  }

  testWidgets('where one line of the words shows, it is the one with the '
      'cursor: the smallest phone, the largest text', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.putNotSent();
    phone.textScale = 19 / 14;
    await phone.show('a');
    raiseKeyboard(tester);
    await frames(tester);
    const text = 'make the header like this one';
    for (var i = 1; i <= text.length; i++) {
      await phone.typeAt(text.substring(0, i));
      expectCursorInSight(phone, text.substring(0, i));
    }
    final (last, height) = phone.cursor;
    final line = tester.getSize(find.byType(TextField)).height;

    await phone.typeAt(text, 4);
    expectCursorInSight(phone, 'set back into the first line');
    await phone.typeAt('makes the header like this one', 5);
    expectCursorInSight(phone, 'typing there');
    await phone.typeAt('makes the header like this one');
    expectCursorInSight(phone, 'and at the end again');
    expect(tester.getSize(find.byType(TextField)).height, line);
    expect(height, lessThan(1.5 * last.height), reason: 'one line of them');
    await phone.close();
  }, variant: phoneSystems);

  testWidgets('the cursor\'s line stays in sight as the box gets lower: a '
      'picture fails on the smallest phone', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.pickPicture();
    await phone.begins(1);
    raiseKeyboard(tester);
    await phone.typeAt('one\ntwo\nthree');
    final (_, before) = phone.cursor;
    expectCursorInSight(phone, 'on its way');
    await phone.refuses();
    await frames(tester);
    final (_, after) = phone.cursor;
    expect(after, lessThan(before));
    expectCursorInSight(phone, 'not sent');
    await phone.close();
  }, variant: phoneSystems);

  for (final (what, size, lines) in [
    ('all of it', smallPhone, 2),
    // The rest scrolls.
    ('its end, on the smallest phone', smallestPhone, 1),
  ]) {
    testWidgets('why a message came back is still read over the box, with one '
        'not sent in it: $what', (tester) async {
      final phone = await open(tester, size: size);
      await phone.putNotSent();
      await phone.type(_words);
      await phone.tapSend();
      await phone.refusesMessage(_refused);
      raiseKeyboard(tester);
      await frames(tester);
      final said = find.text(_refused);
      final line = tester.getRect(
        find
            .ancestor(of: said, matching: find.byType(SingleChildScrollView))
            .first,
      );
      expect(tester.getRect(said).bottom, lessThanOrEqualTo(line.bottom));
      expect(
        line.height,
        greaterThanOrEqualTo(AppSpace.s + lines * AppType.captionSize),
      );
      expect(line.bottom, tester.getRect(find.byType(ChatComposer)).top);
      await phone.close();
    });
  }
}
