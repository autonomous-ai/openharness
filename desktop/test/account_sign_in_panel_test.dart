// The sign-in panel as a person meets it: each step's words, buttons and keys,
// on this computer and another (#5661). `HARNESS_SIGN_IN_CAPTURE_DIR` writes
// what it draws.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/accounts/redirect_catcher.dart';
import 'package:harness/settings/sections/accounts/sign_in_panel.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/widgets/desktop_prompt_surface.dart';

import 'support/capture.dart';

const _claudeCodePage =
    'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789';
const _devicePage = 'https://auth.openai.com/codex/device';
const _claude = <String, dynamic>{
  'state': 'page',
  'url':
      'https://claude.com/cai/oauth/authorize?client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'
      '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state',
  'codeUrl': _claudeCodePage,
};
const _codex = <String, dynamic>{
  'state': 'page',
  'url':
      'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
      '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state',
  'codeUrl': null,
};
const _device = <String, dynamic>{
  'state': 'page',
  'url': _devicePage,
  'codeUrl': null,
  'userCode': 'ABCD-12345',
};
const _starting = <String, dynamic>{'state': 'starting'};
const _checking = <String, dynamic>{'state': 'checking'};
const _done = <String, dynamic>{'state': 'done'};

final _captureDir = Platform.environment['HARNESS_SIGN_IN_CAPTURE_DIR'];
final _boundary = GlobalKey();

class _Port implements RedirectCatcher {
  final redirect = Completer<String>();
  bool closed = false;
  @override
  Future<String> get caught => redirect.future;
  @override
  Future<void> close() async => closed = true;
}

/// The app with the panel open, and the machine it asks.
class _Desk {
  Map<String, dynamic> Function(Map<String, dynamic> payload) machine = (_) =>
      _starting;
  final asked = <Map<String, dynamic>>[];
  final opened = <String>[];
  final ports = <_Port>[];
  bool opens = true;

  /// What the clipboard holds, and whether it takes anything.
  String? clipboard;
  bool clipboardWorks = true;

  /// What the panel answered, once it has closed.
  bool? signedIn;

  int get cancels => asked.where((payload) => payload['cancel'] == true).length;

  Future<void> show(
    WidgetTester tester, {
    String engine = 'claude',
    bool here = false,
    bool portTaken = false,
    String machineName = 'Mac Studio',
    String? accountName,
    Size size = const Size(1280, 800),
    Brightness brightness = Brightness.dark,
    double textScale = 1,
  }) async {
    final before = grid.AppTheme.brightness.value;
    grid.AppTheme.brightness.value = brightness;
    addTearDown(() => grid.AppTheme.brightness.value = before);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method != 'Clipboard.setData') return null;
        if (!clipboardWorks) throw PlatformException(code: 'clipboard');
        clipboard = (call.arguments as Map)['text'] as String;
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    // Whatever a test leaves open closes with it, its timers too.
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    late BuildContext home;
    await tester.pumpWidget(
      RepaintBoundary(
        key: _boundary,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: grid.buildAppTheme(brightness: brightness),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(textScaler: TextScaler.linear(textScale)),
            child: child!,
          ),
          home: Builder(
            builder: (context) {
              home = context;
              return const Scaffold();
            },
          ),
        ),
      ),
    );
    unawaited(
      showSignInPanel(
        home,
        machineName: machineName,
        accountName: accountName,
        signIn: AccountSignIn(
          engine: engine,
          accountId: 'account-b',
          here: here,
          ask: (payload) async {
            asked.add(payload);
            return machine(payload);
          },
          listen: (_) async {
            if (portTaken) return null;
            ports.add(_Port());
            return ports.last;
          },
          open: (page) async {
            opened.add('$page');
            return opens;
          },
        ),
      ).then((answer) => signedIn = answer),
    );
    await tester.pump();
    await tester.pump();
  }
}

/// Codex by its one-time code where the port is taken.
Map<String, dynamic> _codexByCode(Map<String, dynamic> payload) =>
    payload['device'] == true ? _device : _codex;

final _anyButton = find.byWidgetPredicate(
  (widget) => widget is ButtonStyleButton,
);

Finder _button(String label) =>
    find.ancestor(of: find.text(label), matching: _anyButton);

List<String> _buttons(WidgetTester tester) => [
  for (final text in tester.widgetList<Text>(
    find.descendant(of: _anyButton, matching: find.byType(Text)),
  ))
    text.data!,
];

Future<void> _press(WidgetTester tester, String label) async {
  await tester.tap(_button(label));
  await tester.pump();
  await tester.pump();
}

Future<void> _key(WidgetTester tester, LogicalKeyboardKey key) async {
  await tester.sendKeyEvent(key);
  await tester.pump();
  await tester.pump();
}

Future<void> _look(WidgetTester tester) async {
  await tester.pump(AccountSignIn.lookEvery);
  await tester.pump();
}

void main() {
  setUpAll(() => loadCaptureFonts(_captureDir));

  testWidgets('opening: what it does, and Cancel', (tester) async {
    final desk = _Desk();
    await desk.show(tester);
    expect(find.text('Add Claude Code account · Mac Studio'), findsOneWidget);
    expect(find.text('Opening the sign-in page…'), findsOneWidget);
    expect(_buttons(tester), ['Cancel']);

    await _press(tester, 'Cancel');
    expect(find.byType(SignInPanel), findsNothing);
    expect(desk.signedIn, isFalse);
    expect(desk.cancels, 1);
  });

  testWidgets(
    'browser: the page is open, again by a click, and done closes it',
    (tester) async {
      final desk = _Desk()..machine = (_) => _claude;
      await desk.show(tester);
      expect(find.text('Sign in with your browser'), findsOneWidget);
      expect(find.text('Use the account you want to add.'), findsOneWidget);
      expect(find.text('Waiting for Mac Studio…'), findsOneWidget);
      expect(_buttons(tester), ['Open again', 'Copy link', 'Cancel']);
      expect(desk.opened, hasLength(1));
      await _press(tester, 'Open again');
      expect(desk.opened, hasLength(2));

      desk.machine = (_) => _done;
      await _look(tester);
      expect(find.byType(SignInPanel), findsNothing);
      expect(desk.signedIn, isTrue);
      expect(desk.cancels, 0);
    },
  );

  testWidgets('Copy link says it copied, and the field is ready for the code', (
    tester,
  ) async {
    final desk = _Desk()..machine = (_) => _claude;
    await desk.show(tester);
    await _press(tester, 'Copy link');
    expect(desk.clipboard, _claudeCodePage);
    expect(find.text('Paste the code from the page'), findsOneWidget);
    expect(_buttons(tester), ['Copied', 'Cancel']);

    // Typed with no click on the field first.
    tester.testTextInput.enterText('made-up-code#the-state');
    desk.machine = (_) => _checking;
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump();
    await tester.pump();
    expect(desk.asked.last['code'], 'made-up-code#the-state');
    expect(find.text('Finishing…'), findsOneWidget);
  });

  testWidgets('a clipboard that takes nothing says so', (tester) async {
    final desk = _Desk()
      ..machine = ((_) => _claude)
      ..clipboardWorks = false;
    await desk.show(tester);
    await _press(tester, 'Copy link');
    expect(_buttons(tester), ['Couldn’t copy. Try again', 'Cancel']);
    desk.clipboardWorks = true;
    await _press(tester, 'Couldn’t copy. Try again');
    expect(_buttons(tester), ['Copied', 'Cancel']);
  });

  testWidgets(
    'code, the port taken: the field is focused, and Enter sends it',
    (tester) async {
      final desk = _Desk()..machine = (_) => _claude;
      await desk.show(tester, portTaken: true);
      await tester.pump();
      expect(find.text('Paste the code from the page'), findsOneWidget);
      expect(find.text('Waiting for Mac Studio…'), findsOneWidget);
      expect(_buttons(tester), ['Cancel']);
      bool focused() => tester
          .widget<EditableText>(find.byType(EditableText))
          .focusNode
          .hasPrimaryFocus;
      expect(focused(), isTrue);

      // An empty field sends nothing and stays ready.
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pump();
      expect(focused(), isTrue);
      expect(desk.asked.any((payload) => payload.containsKey('code')), isFalse);

      desk.machine = (_) => const {
        'error': 'SIGN_IN_FAILED',
        'detail': 'Claude did not take it. Try again.',
      };
      tester.testTextInput.enterText('wrong');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pump();
      await tester.pump();
      expect(find.text('Claude did not take it. Try again.'), findsOneWidget);

      // Anew, its field is empty and ready.
      desk.machine = (_) => _claude;
      await _press(tester, 'Try again');
      await tester.pump();
      expect(focused(), isTrue);
      expect(find.text('wrong'), findsNothing);
    },
  );

  testWidgets('device: the code, its Copy, and the page by a click', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final desk = _Desk()..machine = _codexByCode;
    await desk.show(tester, engine: 'codex', portTaken: true);
    expect(find.text('Add Codex account · Mac Studio'), findsOneWidget);
    expect(find.text('Open the page and enter this code'), findsOneWidget);
    expect(find.text('Waiting for Mac Studio…'), findsOneWidget);
    expect(_buttons(tester), ['Copy', 'Open page', 'Cancel']);
    expect(desk.opened, isEmpty);

    // Read across a desk, and by VoiceOver letter by letter.
    expect(tester.getSize(find.text('ABCD-12345')).height, greaterThan(36));
    expect(find.bySemanticsLabel('A B C D, 1 2 3 4 5'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('ABCD')), findsNothing);

    await _press(tester, 'Copy');
    expect(desk.clipboard, 'ABCD-12345');
    expect(_buttons(tester), ['Copied', 'Open page', 'Cancel']);
    await _press(tester, 'Open page');
    expect(desk.opened, [_devicePage]);
    semantics.dispose();
  });

  testWidgets('device, when the link was asked for: it is there to copy', (
    tester,
  ) async {
    final desk = _Desk()..machine = _codexByCode;
    await desk.show(tester, engine: 'codex');
    await _press(tester, 'Copy link');
    expect(_buttons(tester), ['Copy', 'Open page', 'Copy link', 'Cancel']);
    await _press(tester, 'Copy link');
    expect(desk.clipboard, _devicePage);
    expect(_buttons(tester), ['Copy', 'Open page', 'Copied', 'Cancel']);
  });

  testWidgets('a browser that does not open says so, and the link is there', (
    tester,
  ) async {
    for (final (engine, portTaken) in [
      ('claude', false),
      ('claude', true),
      ('codex', true),
    ]) {
      final desk = _Desk()
        ..machine = (engine == 'codex' ? _codexByCode : (_) => _claude)
        ..opens = false;
      await desk.show(tester, engine: engine, portTaken: portTaken);
      if (engine == 'codex') await _press(tester, 'Open page');
      expect(
        find.text('Could not open the browser. Copy the link.'),
        findsOneWidget,
      );
      expect(_button('Copy link'), findsOneWidget);
      await _press(tester, 'Cancel');
    }
  });

  testWidgets('finishing: Close leaves it to the machine', (tester) async {
    final desk = _Desk()..machine = (_) => _claude;
    await desk.show(tester);
    desk.machine = (_) => _checking;
    desk.ports.single.redirect.complete('http://localhost:4567/callback?x');
    await tester.pump();
    await tester.pump();
    expect(find.text('Finishing…'), findsOneWidget);
    expect(_buttons(tester), ['Close']);

    await _press(tester, 'Close');
    expect(find.byType(SignInPanel), findsNothing);
    expect(desk.signedIn, isFalse);
    expect(desk.cancels, 0);
  });

  group('failed', () {
    for (final (failure, line) in [
      (
        {
          'error': 'SIGN_IN_FAILED',
          'detail': 'Claude did not take it. Try again.',
        },
        'Claude did not take it. Try again.',
      ),
      (
        {
          'error': 'ENGINE_UNAVAILABLE',
          'detail': 'Claude Code isn\'t installed on this computer.',
        },
        'Claude Code isn\'t installed on Mac Studio.',
      ),
      (
        {'error': 'ENGINE_LAUNCH_REFUSED'},
        'Harness can\'t start Claude Code on Mac Studio.',
      ),
      ({'error': 'SIGN_IN_EXPIRED'}, 'The sign-in ended on Mac Studio.'),
      ({'error': 'SIGN_IN_FAILED'}, 'The sign-in ended on Mac Studio.'),
      ({'error': 'SIGN_IN_BUSY'}, 'Too many sign-ins. Wait a minute.'),
      ({'error': 'INVALID_REQUEST'}, 'Update Harness on Mac Studio.'),
      ({'error': 'UNSUPPORTED'}, 'Update Harness on Mac Studio.'),
    ]) {
      testWidgets('$failure', (tester) async {
        final desk = _Desk()..machine = (_) => failure;
        await desk.show(tester);
        expect(find.text(line), findsOneWidget);
        expect(_buttons(tester), ['Close', 'Try again']);

        desk.machine = (_) => _claude;
        await _press(tester, 'Try again');
        expect(find.text(line), findsNothing);
        expect(find.text('Sign in with your browser'), findsOneWidget);
      });
    }

    testWidgets('an account removed meanwhile has nothing to try again', (
      tester,
    ) async {
      final desk = _Desk()..machine = (_) => _claude;
      await desk.show(tester);
      desk.machine = (_) => const {'error': 'ACCOUNT_NOT_FOUND'};
      await _look(tester);
      expect(find.text('That account was removed.'), findsOneWidget);
      expect(_buttons(tester), ['Close']);
      await _press(tester, 'Close');
      expect(find.byType(SignInPanel), findsNothing);
      expect(desk.signedIn, isFalse);
    });

    // A login another added account has: its folder is taken away, so there is nothing to try again (#5899).
    testWidgets(
      'a login another added account has: said so, with nothing to try again',
      (tester) async {
        final desk = _Desk()..machine = (_) => _claude;
        await desk.show(tester);
        desk.machine = (_) => const {
          'error': 'ALREADY_ADDED',
          'detail': 'This account is already added.',
        };
        await _look(tester);
        expect(find.text('This account is already added.'), findsOneWidget);
        expect(_buttons(tester), ['Close']);
        await _press(tester, 'Close');
        expect(find.byType(SignInPanel), findsNothing);
        expect(desk.signedIn, isFalse);
      },
    );

    testWidgets('no answer', (tester) async {
      final desk = _Desk()..machine = (_) => const {'error': 'UNAVAILABLE'};
      await desk.show(tester);
      await tester.pump(AccountSignIn.opensWithin);
      await tester.pump();
      expect(find.text('Mac Studio isn\'t reachable.'), findsOneWidget);
      final cancels = desk.cancels;
      await _press(tester, 'Close');
      expect(find.byType(SignInPanel), findsNothing);
      expect(desk.signedIn, isFalse);
      // Told once that nobody will try again.
      expect(desk.cancels, cancels + 1);
      expect(desk.asked.last['left'], isTrue);
    });
  });

  testWidgets(
    'Escape is Cancel at every step, also after its control is gone',
    (tester) async {
      for (final (name, engine, portTaken, reach)
          in <(String, String, bool, Future<void> Function(_Desk))>[
            ('opening', 'claude', false, (desk) async {}),
            (
              'browser',
              'claude',
              false,
              (desk) async {
                desk.machine = (_) => _claude;
                await _look(tester);
              },
            ),
            (
              'code, by the keyboard',
              'claude',
              false,
              (desk) async {
                desk.machine = (_) => _claude;
                await _look(tester);
                await _key(tester, LogicalKeyboardKey.tab);
                await _key(tester, LogicalKeyboardKey.tab);
                await _key(tester, LogicalKeyboardKey.enter);
                expect(find.byType(TextField), findsOneWidget);
              },
            ),
            (
              'device',
              'codex',
              false,
              (desk) async {
                desk.machine = _codexByCode;
                await _look(tester);
                await _key(tester, LogicalKeyboardKey.tab);
                await _key(tester, LogicalKeyboardKey.tab);
                await _key(tester, LogicalKeyboardKey.enter);
                expect(find.text('Open page'), findsOneWidget);
              },
            ),
          ]) {
        final desk = _Desk();
        await desk.show(tester, engine: engine, portTaken: portTaken);
        await reach(desk);
        await _key(tester, LogicalKeyboardKey.escape);
        expect(find.byType(SignInPanel), findsNothing, reason: name);
        expect(desk.signedIn, isFalse, reason: name);
        expect(desk.cancels, 1, reason: name);
        expect(
          [for (final port in desk.ports) port.closed],
          everyElement(isTrue),
          reason: name,
        );
      }
    },
  );

  testWidgets(
    'a click outside, as on the way back from the browser, keeps it',
    (tester) async {
      final desk = _Desk()..machine = (_) => _claude;
      await desk.show(tester);
      await tester.tapAt(const Offset(5, 5));
      await tester.pump();
      expect(find.byType(SignInPanel), findsOneWidget);
      expect(desk.cancels, 0);
    },
  );

  testWidgets('a screen that goes takes its sign-in with it', (tester) async {
    final desk = _Desk()..machine = (_) => _claude;
    await desk.show(tester);
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
    expect(desk.cancels, 1);
    expect(desk.ports.single.closed, isTrue);
  });

  testWidgets('this computer is named too, and an account signed in again', (
    tester,
  ) async {
    final desk = _Desk()..machine = (_) => _claude;
    await desk.show(tester, here: true, machineName: 'MacBook Pro');
    expect(find.text('Add Claude Code account · MacBook Pro'), findsOneWidget);
    expect(find.text('Waiting for MacBook Pro…'), findsOneWidget);
    expect(desk.ports, isEmpty);
    await _press(tester, 'Cancel');

    final again = _Desk()..machine = (_) => _claude;
    await again.show(tester, accountName: 'Work');
    expect(find.text('Sign in to Work · Mac Studio'), findsOneWidget);
  });

  final looks =
      <
        (
          String,
          String,
          bool,
          Map<String, dynamic> Function(Map<String, dynamic>),
        )
      >[
        ('browser', 'claude', false, (_) => _claude),
        ('code', 'claude', true, (_) => _claude),
        ('device', 'codex', true, _codexByCode),
        (
          'failed',
          'claude',
          false,
          (_) => const {'error': 'ENGINE_UNAVAILABLE'},
        ),
      ];
  for (final brightness in Brightness.values) {
    for (final (size, scale) in [
      (const Size(1280, 800), 1.0),
      (const Size(1280, 800), 2.0),
      (const Size(420, 480), 2.0),
    ]) {
      for (final (step, engine, portTaken, machine) in looks) {
        final name =
            'sign-in-$step-${brightness.name}-${size.width.toInt()}-${scale}x';
        testWidgets('$name lays out', (tester) async {
          final desk = _Desk()
            ..machine = machine
            ..opens = false;
          await desk.show(
            tester,
            engine: engine,
            portTaken: portTaken,
            size: size,
            brightness: brightness,
            textScale: scale,
            machineName: size.width < 1000
                ? 'The Mac Studio in the back room'
                : 'Mac Studio',
          );
          await tester.pump();
          expect(tester.takeException(), isNull);
          final window = Offset.zero & size;
          for (final button in _buttons(tester).where(
            (label) => const {'Cancel', 'Close', 'Try again'}.contains(label),
          )) {
            final rect = tester.getRect(_button(button));
            expect(window.contains(rect.topLeft), isTrue, reason: button);
            expect(window.contains(rect.bottomRight), isTrue, reason: button);
          }
          if (step == 'code') {
            // Focused, it comes into view.
            await tester.pump(const Duration(milliseconds: 300));
            await tester.pump(const Duration(milliseconds: 300));
            final body = tester.getRect(find.byType(DesktopPromptScrollBody));
            final field = tester.getRect(find.byType(EditableText));
            expect(field.top, greaterThanOrEqualTo(body.top));
            expect(field.bottom, lessThanOrEqualTo(body.bottom));
          }
          if (step == 'device') {
            expect(
              tester.getRect(find.byType(FittedBox)).width,
              lessThanOrEqualTo(size.width),
            );
          }
          await captureBoundary(
            tester,
            _boundary.currentContext!.findRenderObject()!
                as RenderRepaintBoundary,
            _captureDir,
            name,
          );
        });
      }
    }
  }
}
