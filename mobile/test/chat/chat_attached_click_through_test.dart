import 'dart:async';
import 'dart:io';

import 'package:file_selector/file_selector.dart' show XFile;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/engine_availability.dart';
import 'package:harness_mobile/phone/media_preview_page.dart';
import 'package:harness_mobile/phone/terminal_file_send.dart';
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart' show TerminalKey;

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../picture_loads.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_attached_phone.dart';
import 'chat_fixture.dart' show answer, chatEvent, smallestPhone;

const _words = 'Fix the button';
const _refused = 'Claude Code is asking for permission. Answer it first.';

typedef _Step = Future<void> Function(AttachPhone phone);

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

    testWidgets('its cross takes it off, a finger wide and beside it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.refuses();
      final cross = tester.getRect(phone.remove);
      expect(cross.width, greaterThanOrEqualTo(44));
      expect(cross.height, greaterThanOrEqualTo(44));
      expect(
        cross.overlaps(tester.getRect(phone.item(notSent))),
        isFalse,
        reason: 'a near miss opens nothing',
      );

      await tester.tap(phone.remove);
      await tester.pump();
      expect(phone.shown, isEmpty);
      await phone.beginsNoMoreThan(1);
      await phone.close();
    });

    testWidgets('one that nobody can say of has the line of today under it, '
        'and no cross', (tester) async {
      final phone = await open(tester);
      await phone.pickPicture();
      await phone.begins(1);
      await phone.accepts();
      await phone.fails();
      expect(phone.shown, [unknown]);
      expect(phone.spinners, findsNothing);
      expect(phone.remove, findsNothing);
      expect(
        tester.getRect(find.text(pictureLeft)).top,
        greaterThanOrEqualTo(tester.getRect(phone.item(unknown)).bottom),
      );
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
      phone.app.stateOf('m')!.engines.replace([
        const EngineAvailability(
          engine: 'claude',
          installed: true,
          signedIn: false,
        ),
      ]);
      phone.app.notifyListeners();
      await frames(tester);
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
      await tester.tap(find.byTooltip('Send'), warnIfMissed: false);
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
        await phone.until(
          () => !phone.shown.contains(onItsWay),
          'the one that waited had its turn',
        );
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

    testWidgets('a new conversation has nothing of what was pasted before', (
      tester,
    ) async {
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
      await tester.pump(const Duration(milliseconds: 600));
      await tester.tapAt(cross);
      await tester.pump();
      expect(phone.shown, isEmpty);
      await phone.close();
    });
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

  testWidgets('no more than a row of pictures and three lines of files, and '
      'nothing overflows: the smallest phone, any text size, the keyboard up '
      'and down', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    for (final (i, name) in ['one.png', 'two.png'].indexed) {
      await phone.pickPicture(name);
      await phone.begins(i + 1);
      i == 0 ? await phone.refuses() : await phone.accepts();
    }
    await phone.fails();
    const long = 'a-long-name-of-a-file-number';
    for (var i = 0; i < 5; i++) {
      await phone.pickFile('$long-$i.md');
    }
    expect(phone.shown, hasLength(7));
    await phone.type('one\ntwo\nthree\nfour\nfive\nsix\nseven');

    final failures = <String>[];
    for (final scale in textScales) {
      final errors = await collectErrors(() async {
        phone.textScale = scale;
        await tester.pumpWidget(const SizedBox());
        await phone.show('a');
        double top(int file) => tester.getRect(find.text('$long-$file.md')).top;
        final files = find.ancestor(
          of: find.text('$long-4.md'),
          matching: find.byType(SingleChildScrollView),
        );
        expect(
          tester.getRect(files.first).height,
          moreOrLessEquals(3 * (top(1) - top(0)), epsilon: 1),
        );

        raiseKeyboard(tester);
        await frames(tester);
        final glass = smallestPhone.size.height - smallestPhone.keyboard;
        expect(
          tester.getRect(find.byTooltip('Send')).bottom,
          lessThanOrEqualTo(glass),
        );
        // Nor does it go under the title, which floats over the top of the page.
        expect(
          tester.getRect(find.byType(ChatComposer)).top,
          greaterThanOrEqualTo(smallestPhone.top + 72),
        );
        // With less room its end is in sight, and the rest is scrolled to.
        final words = tester.getRect(find.byType(TextField)).top;
        expect(
          tester.getRect(find.text(pictureLeft)).bottom,
          lessThanOrEqualTo(words),
        );
        await Scrollable.ensureVisible(
          tester.element(phone.item(notSent)),
          // From the end up: its top at the top.
          alignment: 1,
        );
        await tester.pump();
        final picture = tester.getRect(phone.item(notSent));
        expect(picture.top, greaterThanOrEqualTo(smallestPhone.top + 72));
        expect(picture.top, lessThan(words));
        lowerKeyboard(tester);
        await frames(tester);
      });
      failures.addAll([for (final error in errors) '×$scale: $error']);
    }
    expect(failures, isEmpty, reason: failures.join('\n'));
    await phone.close();
  });

  testWidgets('why a message came back is still read over the box, however '
      'much is in it', (tester) async {
    final phone = await open(tester, size: smallestPhone);
    await phone.pickPicture();
    await phone.begins(1);
    await phone.refuses();
    for (var i = 0; i < 3; i++) {
      await phone.pickFile('notes-$i.md');
      await phone.begins(i + 2);
      await phone.refuses();
    }
    await phone.type(_words);
    await phone.tapSend();
    await phone.hears('message_outcome', {
      'messageId': phone.messages.single['messageId'],
      'state': 'refused',
      'message': _refused,
    });
    raiseKeyboard(tester);
    await frames(tester);
    final line = find.ancestor(
      of: find.text(_refused),
      matching: find.byType(SingleChildScrollView),
    );
    // Two lines of it, and the rest scrolls.
    expect(
      tester.getSize(line.first).height,
      greaterThanOrEqualTo(2 * AppSpace.s + 2.5 * AppType.captionSize),
    );
    await phone.close();
  });
}
