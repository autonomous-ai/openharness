// The sheet an account's sign-in is shown in on the phone (#5897): what each step says and offers, what a press asks of
// the computer, and how the sheet leaves. A port of the Desktop's sign-in panel at a thumb's sizes. Fakes only: the
// computer, the phone's port, its in-app browser and clipboard are the test's own.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_sign_in.dart';
import 'package:harness_mobile/accounts/redirect_catcher.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';

import 'phone_edge/edge_fixture.dart';

const _claudeClient = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const _claudePage =
    'https://claude.com/cai/oauth/authorize?client_id=$_claudeClient'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state';
const _claudeCodePage =
    'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789';
const _devicePage = 'https://auth.openai.com/codex/device';
const _redirect =
    'http://localhost:4567/callback?code=made-up-code&state=the-state';

const _starting = <String, dynamic>{'ok': true, 'state': 'starting'};
const _checking = <String, dynamic>{'ok': true, 'state': 'checking'};
const _done = <String, dynamic>{'ok': true, 'state': 'done'};
const _claude = <String, dynamic>{
  'ok': true,
  'state': 'page',
  'url': _claudePage,
  'codeUrl': _claudeCodePage,
};
const _codexPage =
    'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state';
const _codex = <String, dynamic>{
  'ok': true,
  'state': 'page',
  'url': _codexPage,
  'codeUrl': null,
};
const _device = <String, dynamic>{
  'ok': true,
  'state': 'page',
  'url': _devicePage,
  'codeUrl': null,
  'userCode': 'ABCD-12345',
};

const _machine = 'Mac Studio';

/// 64 letters: the longest an account's name is drawn at.
const _longAccount =
    'The platform team’s shared work account for the nightly releases';

/// The port on the phone, as the sign-in holds it.
class _Port implements RedirectCatcher {
  final _caught = Completer<String>();

  void catches(String redirect) => _caught.complete(redirect);

  @override
  Future<String> get caught => _caught.future;

  @override
  Future<void> close() async {}
}

/// One sign-in in its sheet, with everything it reaches: the computer, the phone's port, in-app browser and clipboard.
class _Rig {
  _Rig({
    String engine = 'claude',
    bool systemDefault = false,
    this.portTaken = false,
  }) {
    signIn = AccountSignIn(
      engine: engine,
      accountId: systemDefault ? null : 'account-b',
      folder: systemDefault ? '/w/p' : null,
      ask: (payload) async {
        asked.add(payload);
        return computer(payload);
      },
      listen: (page) async => portTaken ? null : port = _Port(),
      open: (page) async {
        opened.add('$page');
        return browser;
      },
      closeBrowser: () async {},
      copy: (text) async {
        if (copyFails) throw PlatformException(code: 'no clipboard');
        clipboard = text;
      },
    );
  }

  final bool portTaken;
  late final AccountSignIn signIn;

  /// How the computer answers.
  Map<String, dynamic> Function(Map<String, dynamic>) computer = (_) =>
      _starting;
  bool browser = true;
  bool copyFails = false;
  final asked = <Map<String, dynamic>>[];
  final opened = <String>[];
  _Port? port;
  String? clipboard;

  /// What the sheet answered; null while it is open.
  bool? answer;

  Iterable<Map<String, dynamic>> get cancels =>
      asked.where((payload) => payload['cancel'] == true);
  int get starts => asked.where((payload) => payload['start'] == true).length;

  /// Opens the sheet over a page, as a tap on the page would.
  Future<void> show(
    WidgetTester tester, {
    String? accountName = 'Work',
    double textScale = 1,
  }) async {
    // A new page, not the last one's: its sheet is gone with it.
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(
      phoneApp(
        Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () => unawaited(
                  showSignInSheet(
                    context,
                    signIn: signIn,
                    machineName: _machine,
                    accountName: accountName,
                  ).then((signedIn) => answer = signedIn),
                ),
                child: const Text('Open'),
              ),
            ),
          ),
        ),
        textScale: textScale,
      ),
    );
    await tester.tap(find.text('Open'));
    await frames(tester);
  }
}

/// Taps [finder] and lets what it set off come.
Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.tap(finder);
  await frames(tester);
}

void main() {
  setUpAll(loadRealFontsIfAsked);

  testWidgets('opening: what it says, and Cancel sends one cancel with left', (
    tester,
  ) async {
    final rig = _Rig();
    await rig.show(tester);
    expect(find.text('Sign in to Work · Mac Studio'), findsOneWidget);
    expect(find.text('Opening the sign-in page…'), findsOneWidget);
    expect(rig.starts, 1);

    await tester.tap(find.text('Cancel'));
    // At once, not by the sign-in's own end once the sheet has slid away.
    await tester.pump();
    expect(rig.cancels, hasLength(1));
    await frames(tester);
    expect(find.text('Sign in to Work · Mac Studio'), findsNothing);
    expect(rig.answer, isFalse);
    await tester.pump(const Duration(seconds: 30));
    expect(rig.cancels, hasLength(1));
    expect(rig.cancels.single['left'], isTrue);
    expect(rig.cancels.single['account'], 'account-b');
  });

  testWidgets(
    'browser: its lines, Open again opens the page again, Copy link',
    (tester) async {
      final rig = _Rig()..computer = (_) => _claude;
      await rig.show(tester);
      expect(find.text('Sign in with your browser'), findsOneWidget);
      expect(find.text('Use Work.'), findsOneWidget);
      expect(find.text('Waiting for Mac Studio…'), findsOneWidget);
      expect(rig.opened, [_claudePage]);

      await _tap(tester, find.text('Open again'));
      expect(rig.opened, [_claudePage, _claudePage]);

      // What comes back elsewhere can't be caught here: Claude's page ends on a code to paste.
      await _tap(tester, find.text('Copy link'));
      expect(rig.clipboard, _claudeCodePage);
      expect(find.text('Copied'), findsOneWidget);
      expect(find.text('Paste the code from the page'), findsOneWidget);

      await unmount(tester);
    },
  );

  testWidgets('an account being added: its title and whose to use', (
    tester,
  ) async {
    final rig = _Rig()..computer = (_) => _claude;
    await rig.show(tester, accountName: null);
    expect(find.text('Add Claude Code account · Mac Studio'), findsOneWidget);
    expect(find.text('Use the account you want to add.'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets(
    "a page that fails the check opens nothing and says whose it isn't",
    (tester) async {
      final rig = _Rig()
        ..computer = (_) => {
          ..._claude,
          'url': 'http://claude.com/oauth/authorize',
        };
      await rig.show(tester);
      expect(rig.opened, isEmpty);
      expect(
        find.text("That sign-in page isn't Claude's. Try again."),
        findsOneWidget,
      );
      expect(find.text('Try again'), findsOneWidget);
      await _tap(tester, find.text('Close'));

      // Another client: a newer Harness there may know it, so this phone is the one behind.
      final newer = _Rig()
        ..computer = (_) => {
          ..._claude,
          'url': _claudePage.replaceFirst(_claudeClient, 'another-client'),
        };
      await newer.show(tester);
      expect(newer.opened, isEmpty);
      expect(find.text('Update Harness on this phone.'), findsOneWidget);
      await unmount(tester);
    },
  );

  testWidgets(
    'code: Copy link says Copied; the pasted code goes without its spaces',
    (tester) async {
      final rig = _Rig()..computer = (_) => _claude;
      await rig.show(tester);
      await _tap(tester, find.text('Copy link'));
      expect(find.text('Copied'), findsOneWidget);

      final field = find.byType(TextField);
      expect(tester.widget<TextField>(field).autocorrect, isFalse);
      expect(tester.widget<TextField>(field).focusNode?.hasFocus, isTrue);
      rig.computer = (_) => _checking;
      await tester.enterText(field, ' made-up \ncode#the-state ');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await frames(tester);
      final sent = rig.asked.where((payload) => payload.containsKey('code'));
      expect(sent.single['code'], 'made-upcode#the-state');
      expect(find.text('Finishing…'), findsOneWidget);
      expect(find.text('Close'), findsOneWidget);
      await unmount(tester);
    },
  );

  // The page under the code field is the one way back to it once the in-app browser is closed.
  testWidgets('code: Open page opens the page that ends on a code again', (
    tester,
  ) async {
    final rig = _Rig(portTaken: true)..computer = (_) => _claude;
    await rig.show(tester);
    expect(find.text('Paste the code from the page'), findsOneWidget);
    expect(rig.opened, [_claudeCodePage]);

    await _tap(tester, find.text('Open page'));
    expect(rig.opened, [_claudeCodePage, _claudeCodePage]);
    await unmount(tester);
  });

  testWidgets('device: the code, its Copy, and Open page', (tester) async {
    final rig = _Rig(engine: 'codex', portTaken: true)
      ..computer = (payload) => payload['device'] == true ? _device : _codex;
    await rig.show(tester);
    expect(find.text('Sign in to Work · Mac Studio'), findsOneWidget);
    expect(find.text('Open the page and enter this code'), findsOneWidget);
    expect(find.text('ABCD-12345'), findsOneWidget);
    // Letter by letter, so that it is not read as a word.
    expect(find.bySemanticsLabel('A B C D, 1 2 3 4 5'), findsOneWidget);
    expect(find.text('Copy link'), findsNothing);
    expect(rig.opened, isEmpty);

    rig.copyFails = true;
    await _tap(tester, find.text('Copy'));
    expect(find.text('Couldn’t copy. Try again'), findsOneWidget);
    rig.copyFails = false;
    await _tap(tester, find.text('Couldn’t copy. Try again'));
    expect(rig.clipboard, 'ABCD-12345');
    expect(find.text('Copied'), findsOneWidget);

    await _tap(tester, find.text('Open page'));
    expect(rig.opened, [_devicePage]);
    await unmount(tester);
  });

  testWidgets('a browser that does not open says so', (tester) async {
    final rig = _Rig()
      ..computer = ((_) => _claude)
      ..browser = false;
    await rig.show(tester);
    expect(
      find.text('Could not open the browser. Copy the link.'),
      findsOneWidget,
    );
    expect(find.text('Copy link'), findsOneWidget);
    await unmount(tester);
  });

  // Codex's System default has no link to give: what comes back elsewhere can't be caught here, and only an account
  // has a one-time code.
  testWidgets(
    "Codex's System default offers no link, also when the browser does not open",
    (tester) async {
      final rig = _Rig(engine: 'codex', systemDefault: true)
        ..computer = ((_) => _codex)
        ..browser = false;
      await rig.show(tester, accountName: 'System default');
      expect(find.text('Sign in with your browser'), findsOneWidget);
      expect(find.text('Could not open the browser.'), findsOneWidget);
      expect(find.text('Copy link'), findsNothing);
      expect(find.text('Open again'), findsOneWidget);
      await unmount(tester);
    },
  );

  testWidgets('finishing: Close leaves it to the computer', (tester) async {
    final rig = _Rig()..computer = (_) => _claude;
    await rig.show(tester);
    rig.computer = (_) => _checking;
    rig.port!.catches(_redirect);
    await frames(tester);
    expect(rig.asked.last['callback'], _redirect);
    expect(find.text('Finishing…'), findsOneWidget);
    expect(find.text('Cancel'), findsNothing);

    await _tap(tester, find.text('Close'));
    expect(find.text('Finishing…'), findsNothing);
    expect(rig.answer, isFalse);
    await tester.pump(const Duration(seconds: 30));
    expect(rig.cancels, isEmpty);
  });

  testWidgets(
    'failed: each code\'s line, and Try again but where a second try ends the same',
    (tester) async {
      Future<void> fails(
        Map<String, dynamic> refusal,
        String line, {
        String? accountName = 'Work',
        bool again = true,
      }) async {
        final rig = _Rig()..computer = (_) => refusal;
        await rig.show(tester, accountName: accountName);
        expect(find.text(line), findsOneWidget, reason: '$refusal');
        expect(
          find.text('Try again'),
          again ? findsOneWidget : findsNothing,
          reason: '$refusal',
        );
        expect(find.text('Close'), findsOneWidget, reason: '$refusal');
        if (again) {
          rig.computer = (_) => _claude;
          await _tap(tester, find.text('Try again'));
          expect(rig.starts, 2, reason: '$refusal');
          expect(find.text('Sign in with your browser'), findsOneWidget);
        }
        await unmount(tester);
      }

      await fails(
        {'error': 'ACCOUNT_NOT_FOUND'},
        'That account was removed.',
        again: false,
      );
      // Its new folder was taken away there (#5899): nothing is left to sign in to again.
      await fails(
        {'error': 'ALREADY_ADDED', 'detail': 'This account is already added.'},
        'This account is already added.',
        again: false,
      );
      await fails({
        'error': 'NOT_ANSWERING',
      }, "Couldn't reach Work's folder. Try again.");
      await fails(
        {'error': 'NOT_ANSWERING'},
        "Couldn't reach that folder. Try again.",
        accountName: null,
      );
      await fails({
        'error': 'SHELL_NOT_READ',
      }, "Couldn't read your shell's setup on Mac Studio. Try again.");
      await fails({
        'error': 'ENGINE_UNAVAILABLE',
      }, "Claude Code isn't installed on Mac Studio.");
      await fails({
        'error': 'ENGINE_LAUNCH_REFUSED',
      }, "Harness can't start Claude Code on Mac Studio.");
      await fails({
        'error': 'SIGN_IN_BUSY',
      }, 'Too many sign-ins. Wait a minute.');
      for (final older in [
        'INVALID_REQUEST',
        'UNSUPPORTED',
        'UNKNOWN_TYPE',
        'E2EE_REQUIRED',
      ]) {
        await fails({'error': older}, 'Update Harness on Mac Studio.');
      }
      // Updating this phone ends the app, and the sheet with it.
      await fails(
        {'error': 'PAGE_NEWER'},
        'Update Harness on this phone.',
        again: false,
      );
      await fails({
        'error': 'SIGN_IN_FAILED',
        'detail': 'The engine said no to that.',
      }, 'The engine said no to that.');
      await fails({
        'error': 'SIGN_IN_EXPIRED',
      }, 'The sign-in ended on Mac Studio.');
    },
  );

  testWidgets("no answer: the computer isn't reachable", (tester) async {
    final rig = _Rig()..computer = (_) => const {'error': 'UNAVAILABLE'};
    await rig.show(tester);
    expect(find.text('Opening the sign-in page…'), findsOneWidget);
    await tester.pump(AccountSignIn.opensWithin);
    await frames(tester);
    expect(find.text("Mac Studio isn't reachable."), findsOneWidget);
    // The line may be back the next time.
    expect(find.text('Try again'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets(
    "Codex's System default that can't be caught sends the person to the computer, with no Try again",
    (tester) async {
      // No one-time code is there to fall back to, so a second try from this phone ends the same.
      final rig = _Rig(engine: 'codex', systemDefault: true, portTaken: true)
        ..computer = (_) => _codex;
      await rig.show(tester, accountName: 'System default');
      expect(
        find.text(
          "Couldn't sign in to Codex from this phone. Sign in on Mac Studio.",
        ),
        findsOneWidget,
      );
      expect(find.text('Try again'), findsNothing);
      expect(find.text('Close'), findsOneWidget);
      await unmount(tester);
    },
  );

  testWidgets('done closes the sheet, answering true', (tester) async {
    final rig = _Rig()..computer = (_) => _claude;
    await rig.show(tester);
    rig.computer = (_) => _done;
    rig.port!.catches(_redirect);
    await frames(tester);
    expect(find.text('Sign in to Work · Mac Studio'), findsNothing);
    expect(find.text('Open'), findsOneWidget);
    expect(rig.answer, isTrue);
    await tester.pump(const Duration(seconds: 30));
    expect(rig.cancels, isEmpty);
  });

  testWidgets('the veil and back are Cancel, once', (tester) async {
    /// [leave] tells the computer at once, not by the sign-in's own end once the sheet has slid away: one cancel, or
    /// none for one the computer is finishing, which goes on there.
    Future<void> leaves(
      String name,
      Future<void> Function() leave, {
      bool finishing = false,
    }) async {
      final rig = _Rig()..computer = (_) => _claude;
      await rig.show(tester);
      if (finishing) {
        rig.computer = (_) => _checking;
        rig.port!.catches(_redirect);
        await frames(tester);
      }
      final cancels = finishing ? 0 : 1;
      await leave();
      await tester.pump();
      expect(rig.cancels, hasLength(cancels), reason: name);
      await frames(tester);
      expect(find.text('Sign in to Work · Mac Studio'), findsNothing);
      expect(rig.answer, isFalse);
      await tester.pump(const Duration(seconds: 30));
      expect(rig.cancels, hasLength(cancels), reason: name);
      for (final cancel in rig.cancels) {
        expect(cancel['left'], isTrue, reason: name);
      }
    }

    Future<void> veil() => tester.tapAt(const Offset(10, 10));
    Future<void> back() async => tester.binding.handlePopRoute();
    Future<void> drag() => tester.fling(
      find.text('Sign in with your browser'),
      const Offset(0, 600),
      2000,
    );

    for (final (name, leave) in [
      ('veil', veil),
      ('back', back),
      ('drag', drag),
    ]) {
      await leaves(name, leave);
    }
    for (final (name, leave) in [('veil', veil), ('back', back)]) {
      await leaves(name, leave, finishing: true);
    }
  });

  testWidgets('it holds at every text size on every phone', (tester) async {
    final title = 'Sign in to $_longAccount · $_machine';
    expect(_longAccount.length, 64);

    void whole(String text) {
      final finder = find.text(text);
      expect(finder, findsOneWidget, reason: text);
      // Not cut short.
      expect(
        tester.renderObject<RenderParagraph>(finder).didExceedMaxLines,
        isFalse,
        reason: text,
      );
      final rect = tester.getRect(finder);
      final screen = tester.view.physicalSize / tester.view.devicePixelRatio;
      expect(rect.left, greaterThanOrEqualTo(0), reason: text);
      expect(rect.right, lessThanOrEqualTo(screen.width), reason: text);
    }

    await expectNoLayoutErrors(tester, (scale, _) async {
      final browser = _Rig()..computer = (_) => _claude;
      await browser.show(tester, accountName: _longAccount, textScale: scale);
      whole(title);
      expect(find.text('Copy link'), findsOneWidget);

      // The code field, with the keyboard up.
      // Below the fold on a small phone at a large text size: the sheet scrolls.
      await tapInView(tester, find.text('Copy link'));
      await frames(tester);
      raiseKeyboard(tester);
      await frames(tester);
      expect(find.byType(TextField), findsOneWidget);
      lowerKeyboard(tester);

      final device = _Rig(engine: 'codex', portTaken: true)
        ..computer = (payload) => payload['device'] == true ? _device : _codex;
      await device.show(tester, accountName: _longAccount, textScale: scale);
      whole('ABCD-12345');
      // On one line: a code broken in two reads as two.
      final code = tester.renderObject<RenderParagraph>(
        find.text('ABCD-12345'),
      );
      final lines = code
          .getBoxesForSelection(
            const TextSelection(baseOffset: 0, extentOffset: 10),
          )
          .map((box) => box.top)
          .toSet();
      expect(lines, hasLength(1));
      whole('Open page');

      final failed = _Rig()..computer = (_) => const {'error': 'NOT_ANSWERING'};
      await failed.show(tester, accountName: _longAccount, textScale: scale);
      whole("Couldn't reach $_longAccount's folder. Try again.");
      whole('Try again');
    });
  });
}
