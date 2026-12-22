// An account signed in on one of the person's computers from the phone, and a chat's System default: what is asked of
// the computer, what is opened and caught on the phone, and what is left once it is over (#5897). A port of the
// Desktop's test/account_sign_in_test.dart but where the phone differs: the login never runs on it, its in-app browser
// closes on the catch, a page refused as maybe newer says the phone is behind, and System default goes by its engine.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_sign_in.dart';
import 'package:harness_mobile/accounts/redirect_catcher.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/log_stream.dart';
import 'package:harness_mobile/logging/log_stream_sinks.dart';

const _back = 'http://localhost:4567/callback';
const _claudeClient = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const _claudePage =
    'https://claude.com/cai/oauth/authorize?client_id=$_claudeClient'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state';
const _claudeCodePage =
    'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789';
const _codexPage =
    'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state';
const _devicePage = 'https://auth.openai.com/codex/device';
const _redirect = '$_back?code=made-up-code&state=the-state';

/// The harness's folder a chat's System default sign-in trusts once done.
const _folder = '/w/p';

const _starting = <String, dynamic>{'ok': true, 'state': 'starting'};
const _checking = <String, dynamic>{'ok': true, 'state': 'checking'};
const _done = <String, dynamic>{'ok': true, 'state': 'done'};
const _claude = <String, dynamic>{
  'ok': true,
  'state': 'page',
  'url': _claudePage,
  'codeUrl': _claudeCodePage,
};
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
const _expired = <String, dynamic>{
  'error': 'SIGN_IN_EXPIRED',
  'detail': 'The sign-in stopped on this computer.',
};
const _away = <String, dynamic>{'error': 'UNAVAILABLE'};

/// The port on the phone, as the sign-in holds it.
class _Port implements RedirectCatcher {
  final _caught = Completer<String>();
  bool closed = false;

  void catches(String redirect) => _caught.complete(redirect);

  @override
  Future<String> get caught => _caught.future;

  @override
  Future<void> close() async => closed = true;
}

/// One sign-in, with everything it reaches: the computer, the phone's port, in-app browser and clipboard. [did] holds
/// them in their order. [systemDefault]: a chat's, by its engine and folder, with no account.
class _Phone {
  _Phone(
    this.async, {
    String engine = 'claude',
    bool systemDefault = false,
    this.portTaken = false,
    bool followed = false,
  }) {
    signIn = AccountSignIn(
      engine: engine,
      accountId: systemDefault ? null : 'account-b',
      folder: systemDefault ? _folder : null,
      ask: (payload) async {
        asked.add(payload);
        did.add('ask');
        return computer(payload);
      },
      listen: (page) async {
        did.add('listen $page');
        if (portTaken) return null;
        final port = _Port();
        ports.add(port);
        return port;
      },
      open: (page) async {
        did.add('open $page');
        return browser();
      },
      closeBrowser: () async => did.add('close'),
      copy: (text) async => clipboard = text,
      onOver: followed
          ? () {
              over++;
              overAt = signIn.step;
            }
          : null,
    );
  }

  final FakeAsync async;
  final bool portTaken;

  /// How often it was told that it is over.
  int over = 0;

  /// Its step as it was told so.
  SignInStep? overAt;
  late final AccountSignIn signIn;

  /// How the computer answers.
  FutureOr<Map<String, dynamic>> Function(Map<String, dynamic>) computer = (
    _,
  ) => _starting;
  FutureOr<bool> Function() browser = () => true;
  final asked = <Map<String, dynamic>>[];
  final did = <String>[];
  final ports = <_Port>[];
  String? clipboard;

  List<String> get opened => [
    for (final act in did)
      if (act.startsWith('open ')) act.substring(5),
  ];
  Iterable<Map<String, dynamic>> get cancels =>
      asked.where((payload) => payload['cancel'] == true);
  List<Object?> get starts => [
    for (final payload in asked)
      if (payload.containsKey('start')) payload['operationId'],
  ];

  void answers(Map<String, dynamic> answer) => computer = (_) => answer;

  /// Started, and the computer has answered [page].
  void startsWith(Map<String, dynamic> page) {
    answers(page);
    unawaited(signIn.start());
    async.flushMicrotasks();
  }

  bool _left = false;

  /// The sheet goes, once.
  void leave() {
    if (_left) return;
    _left = true;
    signIn.dispose();
    async.flushMicrotasks();
  }

  void look() => async.elapse(AccountSignIn.lookEvery);

  /// Over: no port, no timer, and nothing more asked.
  void expectOver() {
    expect(async.pendingTimers, isEmpty);
    expect([for (final port in ports) port.closed], everyElement(isTrue));
    final before = asked.length;
    async.elapse(const Duration(hours: 1));
    expect(asked, hasLength(before));
  }
}

void _phone(
  String name,
  void Function(_Phone phone) body, {
  String engine = 'claude',
  bool systemDefault = false,
  bool portTaken = false,
  bool followed = false,
}) => test(name, () {
  fakeAsync((async) {
    final phone = _Phone(
      async,
      engine: engine,
      systemDefault: systemDefault,
      portTaken: portTaken,
      followed: followed,
    );
    body(phone);
    phone.leave();
    expect(async.pendingTimers, isEmpty);
  });
});

/// A port free on both loopbacks, where the catcher listens.
Future<int> _freePort() async {
  while (true) {
    final first = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    try {
      await (await ServerSocket.bind(
        InternetAddress.loopbackIPv6,
        first.port,
        v6Only: true,
      )).close();
      return first.port;
    } on SocketException {
      // Taken on the other one: another port.
    } finally {
      await first.close();
    }
  }
}

void main() {
  group('another computer', () {
    _phone('the port waits before the page opens, and the redirect ends it', (
      phone,
    ) {
      unawaited(phone.signIn.start());
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.opening);
      expect(phone.opened, isEmpty);

      phone.answers(_claude);
      phone.look();
      expect(phone.did, [
        'ask',
        'ask',
        'listen $_claudePage',
        'open $_claudePage',
      ]);
      expect(phone.signIn.step, SignInStep.browser);

      phone.answers(_checking);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.finishing);
      expect(phone.ports.single.closed, isTrue);
      expect(phone.asked.last['callback'], _redirect);

      phone.answers(_done);
      phone.look();
      expect(phone.signIn.step, SignInStep.done);
      expect(phone.asked.last.containsKey('callback'), isFalse);
      expect(phone.cancels, isEmpty);
      phone.expectOver();
    });

    _phone(
      'every request names the account and no engine, and the first alone starts',
      (phone) {
        unawaited(phone.signIn.start());
        phone.async.flushMicrotasks();
        phone.look();
        phone.answers(_claude);
        phone.look();
        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        phone.look();
        unawaited(phone.signIn.cancel());
        phone.async.flushMicrotasks();

        final id = phone.asked.first['operationId'];
        // The daemon takes `[A-Za-z0-9_.:-]{1,128}`; its log tells the phone's by the name.
        expect(id, matches(RegExp(r'^phone-[0-9a-f]{32}$')));
        for (final payload in phone.asked) {
          expect(payload['account'], 'account-b');
          expect(payload['operationId'], id);
          expect(payload.containsKey('engine'), isFalse);
          expect(payload.containsKey('folder'), isFalse);
          expect(payload.containsKey('device'), isFalse);
        }
        expect(phone.asked.first['start'], isTrue);
        expect(
          phone.asked.skip(1).where((payload) => payload.containsKey('start')),
          isEmpty,
        );
      },
    );

    _phone(
      'Codex opens on the phone, though it opened on its computer',
      engine: 'codex',
      (phone) {
        phone.startsWith({..._codex, 'opened': true});
        expect(phone.did.skip(1), ['listen $_codexPage', 'open $_codexPage']);
        expect(phone.signIn.step, SignInStep.browser);
      },
    );

    _phone(
      'the caught redirect closes the in-app browser once, then is sent as callback',
      (phone) {
        phone.startsWith(_claude);
        expect(phone.did, contains('open $_claudePage'));
        expect(phone.did, isNot(contains('close')));
        final before = phone.did.length;

        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        expect(phone.did.skip(before), ['close', 'ask']);
        expect(phone.asked.last['callback'], _redirect);

        phone.look();
        phone.answers(_done);
        phone.look();
        expect(phone.signIn.step, SignInStep.done);
        expect(phone.did.where((act) => act == 'close'), hasLength(1));
      },
    );
  });

  group('a taken port', () {
    _phone(
      'Claude Code: the page with a code opens, and the field takes it',
      portTaken: true,
      (phone) {
        phone.startsWith(_claude);
        expect(phone.opened, [_claudeCodePage]);
        expect(phone.signIn.step, SignInStep.code);
        expect(phone.signIn.offersLink, isFalse);

        unawaited(phone.signIn.submitCode('  \n'));
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.code);

        phone.answers(_checking);
        unawaited(phone.signIn.submitCode(' made-up\n-code#the-state '));
        phone.async.flushMicrotasks();
        expect(phone.asked.last['code'], 'made-up-code#the-state');
        expect(phone.signIn.step, SignInStep.finishing);
        phone.answers(_done);
        phone.look();
        expect(phone.signIn.step, SignInStep.done);
      },
    );

    _phone(
      'Codex: a second start by a one-time code, and no page opens',
      engine: 'codex',
      portTaken: true,
      (phone) {
        phone.computer = (payload) =>
            payload['device'] == true ? _device : _codex;
        unawaited(phone.signIn.start());
        phone.async.flushMicrotasks();

        expect(phone.signIn.step, SignInStep.device);
        expect(phone.signIn.userCode, 'ABCD-12345');
        expect(phone.signIn.offersLink, isFalse);
        expect(phone.opened, isEmpty);
        expect(phone.clipboard, isNull);
        expect(phone.starts, hasLength(2));
        expect(phone.starts.toSet(), hasLength(2));
        expect(phone.asked.last['start'], isTrue);
        expect(phone.asked.last['device'], isTrue);
        expect(phone.cancels, isEmpty);

        phone.answers(_device);
        phone.look();
        expect(phone.asked.last, {
          'operationId': phone.starts.last,
          'account': 'account-b',
        });
        unawaited(phone.signIn.openPage());
        phone.async.flushMicrotasks();
        expect(phone.opened, [_devicePage]);

        phone.answers(_done);
        phone.look();
        expect(phone.signIn.step, SignInStep.done);
        expect(phone.signIn.userCode, isNull);
        phone.expectOver();
      },
    );
  });

  _phone('the code was sent: a redirect after it is not', (phone) {
    phone.startsWith(_claude);
    unawaited(phone.signIn.copyLink());
    phone.async.flushMicrotasks();
    phone.answers(_checking);
    unawaited(phone.signIn.submitCode('made-up-code'));
    phone.async.flushMicrotasks();
    expect(phone.ports.single.closed, isTrue);
    phone.ports.single.catches(_redirect);
    phone.async.flushMicrotasks();
    expect(
      phone.asked.where((payload) => payload.containsKey('callback')),
      isEmpty,
    );
  });

  group('Copy link', () {
    _phone('Claude Code: the page with a code, and its field', (phone) {
      phone.startsWith(_claude);
      expect(phone.signIn.offersLink, isTrue);
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();

      expect(phone.clipboard, _claudeCodePage);
      expect(phone.signIn.step, SignInStep.code);
      expect(phone.signIn.note, SignInNote.copied);
      expect(phone.signIn.offersLink, isTrue);
      expect(phone.opened, [_claudePage]);
      expect(phone.starts, hasLength(1));
      // The page that is open on the phone still returns to it.
      expect(phone.ports.single.closed, isFalse);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      expect(phone.asked.last['callback'], _redirect);
      expect(phone.signIn.step, SignInStep.finishing);
    });

    _phone('Codex: starts again by a one-time code', engine: 'codex', (phone) {
      phone.startsWith(_codex);
      final opened = phone.opened.length;
      phone.computer = (payload) =>
          payload['device'] == true ? _device : _starting;
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();

      expect(phone.signIn.step, SignInStep.device);
      expect([for (final port in phone.ports) port.closed], [true]);
      expect(phone.opened, hasLength(opened));
      expect(phone.clipboard, isNull);
      expect(phone.starts.toSet(), hasLength(2));
      // The link asked for is there to copy, by a tap.
      expect(phone.signIn.offersLink, isTrue);
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();
      expect(phone.clipboard, _devicePage);
      expect(phone.signIn.note, SignInNote.copied);
      expect(phone.signIn.step, SignInStep.device);
    });
  });

  group('the line', () {
    _phone(
      'dropped while the browser is open: the redirect goes until it is answered',
      (phone) {
        phone.startsWith(_claude);
        phone.answers(_away);
        phone.look();
        phone.async.elapse(const Duration(minutes: 5));
        expect(phone.signIn.step, SignInStep.browser);

        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        phone.look();
        phone.computer = (_) => throw const SocketException('gone');
        phone.look();
        expect(phone.signIn.step, SignInStep.finishing);
        phone.answers(_checking);
        phone.look();
        phone.look();
        phone.look();

        final sent = [
          for (final payload in phone.asked)
            if (payload.containsKey('callback')) payload['callback'],
        ];
        expect(sent, List.filled(4, _redirect));
        expect(phone.asked.last.containsKey('callback'), isFalse);
        expect(phone.starts, hasLength(1));
      },
    );

    // Android pauses the app under its in-app browser, and iOS may lose its socket (#5897 Review Focus 1).
    _phone(
      'a redirect caught while the line is down is sent again until it is answered',
      (phone) {
        phone.startsWith(_claude);
        final answers = [_away, _away, _checking, _done];
        final sentAt = <Duration>[];
        phone.computer = (payload) {
          if (payload.containsKey('callback')) {
            sentAt.add(phone.async.elapsed);
          }
          return answers.length > 1 ? answers.removeAt(0) : answers.single;
        };
        final caughtAt = phone.async.elapsed;
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        for (var i = 0; i < 3; i++) {
          phone.look();
        }

        expect(sentAt, [
          caughtAt,
          caughtAt + AccountSignIn.lookEvery,
          caughtAt + AccountSignIn.lookEvery * 2,
        ]);
        expect(phone.signIn.step, SignInStep.done);
        expect(phone.cancels, isEmpty);
        phone.expectOver();
      },
    );

    _phone('the redirect does not wait for a look with no answer', (phone) {
      phone.startsWith(_claude);
      final slow = Completer<Map<String, dynamic>>();
      phone.computer = (_) => slow.future;
      phone.look();
      phone.answers(_checking);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      expect(phone.asked.last['callback'], _redirect);

      // The look's answer is from before it.
      slow.complete(_expired);
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.finishing);
    });

    _phone('a redirect nobody takes for 2 minutes: failed', (phone) {
      phone.startsWith(_claude);
      phone.answers(_away);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      phone.async.elapse(
        AccountSignIn.takesWithin - const Duration(seconds: 1),
      );
      expect(phone.signIn.step, SignInStep.finishing);
      phone.async.elapse(const Duration(seconds: 1));
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'UNAVAILABLE');
      phone.expectOver();
    });

    _phone(
      'a service starting again is asked again, and its login that is gone is not started again',
      (phone) {
        phone.startsWith(_claude);
        phone.answers({'error': 'SERVICE_UNAVAILABLE'});
        phone.look();
        phone.look();
        expect(phone.signIn.step, SignInStep.browser);

        phone.answers(_expired);
        phone.look();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, 'SIGN_IN_EXPIRED');
        expect(phone.starts, hasLength(1));
        phone.expectOver();
      },
    );

    _phone('an app sent away meanwhile changes nothing', (phone) {
      final binding = TestWidgetsFlutterBinding.ensureInitialized();
      phone.startsWith(_claude);
      for (final state in [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
      ]) {
        binding.handleAppLifecycleStateChanged(state);
      }
      final before = phone.asked.length;
      phone.look();
      expect(phone.asked, hasLength(before + 1));
      phone.answers(_done);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.done);
      for (final state in [
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]) {
        binding.handleAppLifecycleStateChanged(state);
      }
    });
  });

  group('failed', () {
    for (final (name, answer, failure)
        in <(String, Map<String, dynamic>, String)>[
          (
            'the engine\'s refusal, in its words',
            {
              'error': 'SIGN_IN_FAILED',
              'detail': 'Claude did not take it. Try again.',
            },
            'Claude did not take it. Try again.',
          ),
          ('ended there', _expired, 'SIGN_IN_EXPIRED'),
          (
            'an account removed meanwhile',
            {'error': 'ACCOUNT_NOT_FOUND'},
            'ACCOUNT_NOT_FOUND',
          ),
          (
            'an account signed out meanwhile',
            {'ok': true, 'state': 'cancelled'},
            'SIGN_IN_EXPIRED',
          ),
          (
            'not taken',
            {'error': 'NOT_DELIVERED', 'detail': 'On this computer.'},
            'NOT_DELIVERED',
          ),
        ]) {
      _phone('$name, and Try again begins anew', (phone) {
        phone.startsWith(_claude);
        phone.answers(answer);
        phone.look();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, failure);
        expect(phone.cancels, isEmpty);
        phone.expectOver();

        phone.startsWith(_claude);
        expect(phone.signIn.step, SignInStep.browser);
        expect(phone.signIn.failure, isNull);
        expect(phone.starts.toSet(), hasLength(2));
        expect(phone.ports.last.closed, isFalse);
      });
    }

    for (final (name, answer, failure)
        in <(String, Map<String, dynamic>, String)>[
          (
            'an older computer',
            {'error': 'INVALID_REQUEST'},
            'INVALID_REQUEST',
          ),
          ('a much older one', {'error': 'UNSUPPORTED'}, 'UNSUPPORTED'),
          (
            'too many',
            {'error': 'SIGN_IN_BUSY', 'detail': 'Too many sign-ins.'},
            'SIGN_IN_BUSY',
          ),
          (
            'no engine there',
            {'error': 'ENGINE_UNAVAILABLE', 'detail': 'On this computer.'},
            'ENGINE_UNAVAILABLE',
          ),
        ]) {
      _phone('$name refuses the start', (phone) {
        phone.startsWith(answer);
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, failure);
        expect(phone.asked, hasLength(1));
        expect(phone.opened, isEmpty);
        phone.expectOver();
      });
    }

    _phone('a wrong code', portTaken: true, (phone) {
      phone.startsWith(_claude);
      phone.answers({
        'error': 'SIGN_IN_FAILED',
        'detail': 'Claude did not take it. Try again.',
      });
      unawaited(phone.signIn.submitCode('wrong'));
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'Claude did not take it. Try again.');
      phone.expectOver();
    });

    _phone('no answer for 60 s at the start', (phone) {
      phone.answers(_away);
      unawaited(phone.signIn.start());
      phone.async.elapse(const Duration(seconds: 59));
      expect(phone.signIn.step, SignInStep.opening);
      expect(phone.starts, hasLength(1));
      phone.async.elapse(const Duration(seconds: 1));
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'UNAVAILABLE');
      // The start may still arrive there, and its cancel after it.
      expect(phone.cancels, hasLength(1));
      phone.expectOver();
    });

    _phone('a request that never ends holds nothing', (phone) {
      phone.computer = (_) => Completer<Map<String, dynamic>>().future;
      unawaited(phone.signIn.start());
      phone.async.elapse(const Duration(seconds: 60));
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'UNAVAILABLE');
    });

    _phone('a page that never comes', (phone) {
      unawaited(phone.signIn.start());
      phone.async.elapse(const Duration(seconds: 60));
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'SIGN_IN_EXPIRED');
      phone.expectOver();
    });

    _phone('15 minutes', (phone) {
      phone.startsWith(_claude);
      phone.async.elapse(AccountSignIn.lasts - const Duration(seconds: 1));
      expect(phone.signIn.step, SignInStep.browser);
      expect(phone.opened, hasLength(1));
      phone.async.elapse(const Duration(seconds: 1));
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.signIn.failure, 'SIGN_IN_EXPIRED');
      phone.expectOver();
    });
  });

  // The phone's own check refused what the computer took: where a newer Harness may take it, the phone is the older one.
  _phone('a page that may come from a newer Harness fails as PAGE_NEWER', (
    phone,
  ) {
    phone.startsWith({
      ..._claude,
      'url': _claudePage.replaceFirst(_claudeClient, 'another'),
    });
    expect(phone.signIn.step, SignInStep.failed);
    expect(phone.signIn.failure, 'PAGE_NEWER');
    expect(phone.opened, isEmpty);
    expect(phone.ports, isEmpty);
    expect(phone.cancels, hasLength(1));
    phone.expectOver();
  });

  group('a page that is not the engine\'s own is not opened', () {
    const notItsPage = 'That sign-in page isn\'t Claude\'s. Try again.';
    const newer = 'PAGE_NEWER';
    for (final (url, failure) in [
      ('https://claude.ai/logout', newer),
      ('https://claude.ai/new?q=made-up', newer),
      (_claudePage.replaceFirst(_claudeClient, 'another'), newer),
      (_claudePage.replaceFirst('localhost', 'example.invalid'), newer),
      (_claudePage.replaceFirst('claude.com', 'example.invalid'), newer),
      // No Harness takes one of these, however new.
      (_claudePage.replaceFirst('https', 'http'), notItsPage),
      ('$_claudePage#more', notItsPage),
      ('$_claudePage more', notItsPage),
      (null, notItsPage),
    ]) {
      for (final key in ['url', 'codeUrl']) {
        _phone('$key $url', (phone) {
          phone.startsWith({..._claude, key: url});
          expect(phone.signIn.step, SignInStep.failed);
          expect(phone.signIn.failure, failure);
          expect(phone.opened, isEmpty);
          expect(phone.ports, isEmpty);
          unawaited(phone.signIn.copyLink());
          unawaited(phone.signIn.openPage());
          phone.async.flushMicrotasks();
          expect(phone.clipboard, isNull);
          expect(phone.opened, isEmpty);
          // Nobody is at its login's page.
          expect(phone.cancels, hasLength(1));
          phone.expectOver();
        });
      }
    }

    _phone('the opaque page in place of the one that returns here', (phone) {
      phone.startsWith({..._claude, 'url': _claudeCodePage});
      expect(phone.signIn.failure, notItsPage);
      expect(phone.opened, isEmpty);
    });

    const notCodex = 'That sign-in page isn\'t Codex\'s. Try again.';
    for (final (url, code, failure) in [
      ('$_devicePage/', 'ABCD-12345', newer),
      ('https://example.invalid/codex/device', 'ABCD-12345', newer),
      ('http://auth.openai.com/codex/device', 'ABCD-12345', notCodex),
      (_devicePage, null, notCodex),
      (_devicePage, 'abcd-12345', notCodex),
      (_devicePage, 'Call 555-0100', notCodex),
      (_devicePage, 'ABCD-12345\nMORE', notCodex),
    ]) {
      _phone('one-time code $url $code', engine: 'codex', portTaken: true, (
        phone,
      ) {
        phone.computer = (payload) => payload['device'] == true
            ? {..._device, 'url': url, 'userCode': code}
            : _codex;
        unawaited(phone.signIn.start());
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, failure);
        expect(phone.signIn.userCode, isNull);
        phone.expectOver();
      });
    }
  });

  group('cancel', () {
    final steps = <SignInStep, void Function(_Phone phone)>{
      SignInStep.opening: (phone) => phone.startsWith(_starting),
      SignInStep.browser: (phone) => phone.startsWith(_claude),
      SignInStep.code: (phone) {
        phone.startsWith(_claude);
        unawaited(phone.signIn.copyLink());
      },
      SignInStep.finishing: (phone) {
        phone.startsWith(_claude);
        phone.answers(_away);
        phone.ports.single.catches(_redirect);
      },
    };
    for (final MapEntry(key: step, value: reach) in steps.entries) {
      _phone(
        'at ${step.name}: the port is free, and the computer is told once',
        (phone) {
          reach(phone);
          phone.async.flushMicrotasks();
          expect(phone.signIn.step, step);
          final id = phone.asked.last['operationId'];

          unawaited(phone.signIn.cancel());
          unawaited(phone.signIn.cancel());
          expect([
            for (final port in phone.ports) port.closed,
          ], everyElement(isTrue));
          phone.async.flushMicrotasks();
          expect(phone.cancels, [
            {
              'operationId': id,
              'account': 'account-b',
              'cancel': true,
              'left': true,
            },
          ]);
          phone.expectOver();
          // Nothing a late tap does brings it back.
          unawaited(phone.signIn.openPage());
          unawaited(phone.signIn.copyLink());
          unawaited(phone.signIn.submitCode('late'));
          phone.async.flushMicrotasks();
          phone.expectOver();
        },
      );
    }

    // The computer keeps the folder of an account being added for another try, until it hears that none comes.
    _phone('after it failed: the computer is told once that it was left', (
      phone,
    ) {
      phone.startsWith(const {'error': 'SIGN_IN_FAILED'});
      expect(phone.signIn.step, SignInStep.failed);
      expect(phone.cancels, isEmpty);
      phone
        ..leave()
        ..expectOver();
      expect(phone.cancels, [
        {
          'operationId': phone.starts.single,
          'account': 'account-b',
          'cancel': true,
          'left': true,
        },
      ]);
    });

    _phone(
      'a failure found here: the computer hears that it was left only then',
      (phone) {
        phone.startsWith(_starting);
        phone.async.elapse(AccountSignIn.opensWithin);
        expect(phone.signIn.step, SignInStep.failed);
        expect([for (final each in phone.cancels) each['left']], [null]);
        phone.leave();
        expect([for (final each in phone.cancels) each['left']], [null, true]);
      },
    );

    _phone('at device', engine: 'codex', portTaken: true, (phone) {
      phone.computer = (payload) =>
          payload['device'] == true ? _device : _codex;
      unawaited(phone.signIn.start());
      phone.async.flushMicrotasks();
      unawaited(phone.signIn.cancel());
      phone.async.flushMicrotasks();
      expect(phone.cancels.single['operationId'], phone.starts.last);
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();
      phone.expectOver();
    });

    _phone('a computer that is away is not waited for', (phone) {
      phone.startsWith(_claude);
      phone.computer = (_) => Completer<Map<String, dynamic>>().future;
      var over = false;
      unawaited(phone.signIn.cancel().then((_) => over = true));
      phone.async.flushMicrotasks();
      expect(over, isTrue);
      phone.computer = (_) => throw const SocketException('gone');
      phone.expectOver();
    });

    _phone('while the port is being taken: it is let go', (phone) {
      phone.answers(_claude);
      final binding = Completer<RedirectCatcher?>();
      final port = _Port();
      final signIn = AccountSignIn(
        engine: 'claude',
        accountId: 'account-b',
        ask: (payload) async => _claude,
        listen: (_) => binding.future,
        open: (_) async => fail('opened'),
      );
      unawaited(signIn.start());
      phone.async.flushMicrotasks();
      unawaited(signIn.cancel());
      binding.complete(port);
      phone.async.flushMicrotasks();
      expect(port.closed, isTrue);
      signIn.dispose();
    });

    _phone('a late answer opens nothing', (phone) {
      final late = Completer<Map<String, dynamic>>();
      phone.computer = (payload) =>
          payload['cancel'] == true ? _checking : late.future;
      unawaited(phone.signIn.start());
      phone.async.flushMicrotasks();
      unawaited(phone.signIn.cancel());
      late.complete(_claude);
      phone.async.flushMicrotasks();
      expect(phone.opened, isEmpty);
      phone.expectOver();
    });
  });

  group('leaving the screen', () {
    _phone('cancels one that waits', (phone) {
      phone.startsWith(_claude);
      phone.leave();
      expect(phone.cancels, hasLength(1));
      phone.expectOver();
    });

    _phone('leaves one the computer is finishing to it', (phone) {
      phone.startsWith(_claude);
      phone.answers(_checking);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      phone.leave();
      expect(phone.cancels, isEmpty);
      phone.expectOver();
    });

    void finishing(_Phone phone) {
      phone.startsWith(_claude);
      phone.answers(_checking);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      phone.leave();
    }

    for (final (name, answer) in [
      ('done', _done),
      ('refused', {'error': 'SIGN_IN_FAILED', 'detail': 'Made up.'}),
      ('ended there', _expired),
    ]) {
      _phone('looks at one left finishing until it is $name', followed: true, (
        phone,
      ) {
        finishing(phone);
        final before = phone.asked.length;
        phone.look();
        phone.look();
        expect(phone.asked.skip(before), [
          for (var i = 0; i < 2; i++)
            {
              'operationId': phone.asked.first['operationId'],
              'account': 'account-b',
            },
        ]);
        expect(phone.ports.single.closed, isTrue);
        expect(phone.over, 0);
        phone.answers(answer);
        phone.look();
        expect(phone.over, 1);
        expect(phone.cancels, isEmpty);
        phone.expectOver();
        expect(phone.over, 1);
      });
    }

    for (final (step, answer) in [
      (SignInStep.done, _done),
      (SignInStep.failed, {'error': 'SIGN_IN_FAILED', 'detail': 'Made up.'}),
    ]) {
      _phone(
        'onOver of a sign-in left finishing sees its step ${step.name}',
        followed: true,
        (phone) {
          finishing(phone);
          phone.answers(answer);
          phone.look();
          expect(phone.overAt, step);
        },
      );
    }

    _phone('sends what the page gave for 2 minutes at most', followed: true, (
      phone,
    ) {
      phone.startsWith(_claude);
      phone.answers(_away);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      final before = phone.asked.length;
      phone.leave();
      // Nobody takes it: for the time it had, and no cancel, as it may be finishing there.
      phone.async.elapse(AccountSignIn.takesWithin);
      expect(phone.asked.length, greaterThan(before));
      expect(
        phone.asked.skip(before).every((each) => each['callback'] == _redirect),
        isTrue,
      );
      expect(phone.signIn.failure, 'UNAVAILABLE');
      expect(phone.over, 1);
      expect(phone.cancels, isEmpty);
      phone.expectOver();
    });

    // The redirect caught while the line was down still reaches the computer once it is back, with the sheet closed:
    // a look without it would find the page still open there (#5897 review A2).
    for (final systemDefault in [false, true]) {
      _phone(
        '${systemDefault ? 'System default' : 'an account'} closed while its redirect waits for the line: it is sent once the line is back',
        systemDefault: systemDefault,
        followed: true,
        (phone) {
          phone.startsWith(_claude);
          phone.answers(_away);
          phone.ports.single.catches(_redirect);
          phone.async.flushMicrotasks();
          expect(phone.signIn.step, SignInStep.finishing);
          phone.leave();

          var taken = false;
          phone.computer = (payload) {
            if (payload['callback'] == _redirect) {
              taken = true;
              return _checking;
            }
            return taken ? _done : _claude;
          };
          phone.look();
          expect(taken, isTrue);
          final answered = phone.asked.length;
          phone.look();
          expect(
            phone.asked
                .skip(answered)
                .any((each) => each.containsKey('callback')),
            isFalse,
          );
          expect(phone.overAt, SignInStep.done);
          expect(phone.cancels, isEmpty);
          phone.expectOver();
        },
      );
    }

    // A browser signed in already returns before its open does: the open's note comes to a sheet that is gone.
    _phone(
      'an open that ends after the sheet closed says nothing',
      followed: true,
      (phone) {
        final opening = Completer<bool>();
        phone.browser = () => opening.future;
        phone.startsWith(_claude);
        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.finishing);
        phone.leave();

        opening.complete(false);
        phone.async.flushMicrotasks();
        expect(phone.signIn.note, isNull);
        phone.answers(_done);
        phone.look();
        expect(phone.overAt, SignInStep.done);
      },
    );

    _phone('one let go is looked at no more', followed: true, (phone) {
      phone.startsWith(_claude);
      // With its sheet open it goes on.
      phone.signIn.letGo();
      expect(phone.signIn.step, SignInStep.browser);
      phone.answers(_checking);
      phone.ports.single.catches(_redirect);
      phone.async.flushMicrotasks();
      phone.leave();
      phone.signIn.letGo();
      phone.expectOver();
    });

    for (final (name, reach) in <(String, void Function(_Phone))>[
      ('cancelled', (phone) => phone.startsWith(_claude)),
      ('done', (phone) => phone.startsWith(_done)),
      ('failed', (phone) => phone.startsWith(_expired)),
    ]) {
      _phone('is told of one $name, once', followed: true, (phone) {
        reach(phone);
        expect(phone.over, 0);
        phone.leave();
        expect(phone.over, 1);
        phone.expectOver();
      });
    }

    _phone('asks nothing of one that is over', (phone) {
      phone.startsWith(_done);
      phone.leave();
      expect(phone.cancels, isEmpty);
    });
  });

  // The computer starts a new System default login for an operation id it no longer has (cli engineSignIn.ts), and
  // takes a one-time code for an account alone.
  group('System default', () {
    _phone(
      'every request names its engine and folder, never an account',
      systemDefault: true,
      (phone) {
        phone.startsWith(_claude);
        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        phone.look();
        unawaited(phone.signIn.cancel());
        phone.async.flushMicrotasks();

        expect(
          [for (final payload in phone.asked) payload.keys.toSet()],
          [
            {'operationId', 'engine', 'folder', 'start'},
            {'operationId', 'engine', 'folder', 'callback'},
            {'operationId', 'engine', 'folder'},
            {'operationId', 'engine', 'folder', 'cancel', 'left'},
          ],
        );
        for (final payload in phone.asked) {
          expect(payload['engine'], 'claude');
          expect(payload['folder'], _folder);
        }
        expect(phone.asked.first['start'], isTrue);
      },
    );

    _phone('nothing is asked while its page is open', systemDefault: true, (
      phone,
    ) {
      phone.startsWith(_claude);
      expect(phone.signIn.step, SignInStep.browser);
      final before = phone.asked.length;
      phone.async.elapse(const Duration(seconds: 30));
      expect(phone.asked, hasLength(before));

      // Nor while its code is pasted.
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();
      expect(phone.signIn.step, SignInStep.code);
      phone.async.elapse(const Duration(seconds: 30));
      expect(phone.asked, hasLength(before));

      // Once the code is sent, it is looked at again.
      phone.answers(_checking);
      unawaited(phone.signIn.submitCode('made-up-code'));
      phone.async.flushMicrotasks();
      expect(phone.asked.last['code'], 'made-up-code');
      phone.look();
      expect(phone.asked, hasLength(before + 2));
      expect(phone.asked.last.keys.toSet(), {
        'operationId',
        'engine',
        'folder',
      });
    });

    _phone(
      'a look answered starting after its page ends it as expired, with one cancel',
      systemDefault: true,
      portTaken: true,
      (phone) {
        phone.startsWith(_claude);
        expect(phone.signIn.step, SignInStep.code);
        phone.answers(_checking);
        unawaited(phone.signIn.submitCode('made-up-code'));
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.finishing);

        phone.answers(_starting);
        phone.look();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, 'SIGN_IN_EXPIRED');
        expect(phone.cancels, [
          {
            'operationId': phone.starts.single,
            'engine': 'claude',
            'folder': _folder,
            'cancel': true,
          },
        ]);
        phone.expectOver();
      },
    );

    _phone(
      'a second page after its page ends it as expired, with one cancel',
      systemDefault: true,
      (phone) {
        phone.startsWith(_claude);
        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.finishing);

        phone.answers(_claude);
        phone.look();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, 'SIGN_IN_EXPIRED');
        expect(phone.opened, [_claudePage]);
        expect(phone.cancels, hasLength(1));
        phone.expectOver();
      },
    );

    // Closed while finishing, its sheet's chat still waits for it to end (#5897 Task 11): the login a look started is
    // ended all the same.
    _phone(
      'one left finishing that a look finds started again is ended there too',
      systemDefault: true,
      followed: true,
      (phone) {
        phone.startsWith(_claude);
        phone.answers(_checking);
        phone.ports.single.catches(_redirect);
        phone.async.flushMicrotasks();
        phone.leave();
        expect(phone.cancels, isEmpty);

        phone.answers(_starting);
        phone.look();
        expect(phone.cancels, hasLength(1));
        expect(phone.over, 1);
        phone.expectOver();
      },
    );

    _phone(
      'a page that opens before it is answered is not taken for a second one',
      systemDefault: true,
      (phone) {
        final binding = Completer<RedirectCatcher?>();
        final port = _Port();
        final signIn = AccountSignIn(
          engine: 'claude',
          accountId: null,
          folder: _folder,
          ask: (payload) async {
            phone.asked.add(payload);
            return _claude;
          },
          listen: (_) => binding.future,
          open: (_) async => true,
          closeBrowser: () async {},
        );
        unawaited(signIn.start());
        phone.async.flushMicrotasks();
        // A look while the port is still being taken finds the same page.
        phone.look();
        expect(phone.asked, hasLength(2));
        binding.complete(port);
        phone.async.flushMicrotasks();
        expect(signIn.step, SignInStep.browser);
        expect(phone.cancels, isEmpty);
        signIn.dispose();
        phone.async.flushMicrotasks();
      },
    );

    _phone(
      'Claude Code whose page can\'t be caught takes its code, as an account\'s',
      systemDefault: true,
      portTaken: true,
      (phone) {
        phone.startsWith(_claude);
        expect(phone.signIn.step, SignInStep.code);
        expect(phone.opened, [_claudeCodePage]);
        phone.answers(_checking);
        unawaited(phone.signIn.submitCode('made-up-code'));
        phone.async.flushMicrotasks();
        phone.answers(_done);
        phone.look();
        expect(phone.signIn.step, SignInStep.done);
        expect(phone.cancels, isEmpty);
      },
    );

    _phone(
      'Codex\'s page that can\'t be caught asks for no device',
      engine: 'codex',
      systemDefault: true,
      portTaken: true,
      (phone) {
        phone.computer = (payload) =>
            payload['device'] == true ? _device : _codex;
        unawaited(phone.signIn.start());
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.failed);
        expect(phone.signIn.failure, kNotCaughtHere);
        expect(
          phone.asked.where((payload) => payload.containsKey('device')),
          isEmpty,
        );
        expect(phone.cancels, hasLength(1));
        expect(phone.opened, isEmpty);
        phone.expectOver();
      },
    );

    _phone(
      'Codex\'s page offers no link, which would need a one-time code',
      engine: 'codex',
      systemDefault: true,
      (phone) {
        phone.startsWith(_codex);
        expect(phone.signIn.step, SignInStep.browser);
        expect(phone.signIn.offersLink, isFalse);
        unawaited(phone.signIn.copyLink());
        phone.async.flushMicrotasks();
        expect(phone.signIn.step, SignInStep.browser);
        expect(phone.starts, hasLength(1));
        expect(phone.clipboard, isNull);
      },
    );
  });

  _phone('a second start while one is under way, or once done, does nothing', (
    phone,
  ) {
    unawaited(phone.signIn.start());
    phone.startsWith(_claude);
    unawaited(phone.signIn.start());
    phone.async.flushMicrotasks();
    expect(phone.starts, hasLength(1));
    phone.answers(_done);
    phone.look();
    unawaited(phone.signIn.start());
    phone.async.flushMicrotasks();
    expect(phone.starts, hasLength(1));
    phone.expectOver();
  });

  for (final (name, browser) in <(String, FutureOr<bool> Function())>[
    ('does not open', () => false),
    (
      'fails to',
      () => throw PlatformException(code: 'open', message: _claudePage),
    ),
  ]) {
    _phone('a browser that $name says so, and the link can be copied', (phone) {
      phone.browser = browser;
      phone.startsWith(_claude);
      expect(phone.signIn.step, SignInStep.browser);
      expect(phone.signIn.note, SignInNote.notOpened);
      phone.browser = () => true;
      unawaited(phone.signIn.openPage());
      phone.async.flushMicrotasks();
      expect(phone.signIn.note, isNull);
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();
      expect(phone.clipboard, _claudeCodePage);
    });
  }

  _phone(
    'so it is with the field and the one-time code',
    engine: 'codex',
    portTaken: true,
    (phone) {
      phone.browser = () => false;
      phone.computer = (payload) =>
          payload['device'] == true ? _device : _codex;
      unawaited(phone.signIn.start());
      phone.async.flushMicrotasks();
      expect(phone.signIn.offersLink, isFalse);
      unawaited(phone.signIn.openPage());
      phone.async.flushMicrotasks();
      expect(phone.signIn.offersLink, isTrue);
      unawaited(phone.signIn.copyLink());
      phone.async.flushMicrotasks();
      expect(phone.clipboard, _devicePage);
    },
  );

  group('with this phone\'s own port', () {
    test('a page comes back here, and nothing of it is in the log', () async {
      final lines = <String>[];
      final previousLog = appLog, previousPrint = debugPrint;
      final stream = LogStream();
      appLog = StreamAppLog(stream);
      debugPrint = (line, {wrapWidth}) => lines.add(line ?? '');
      addTearDown(() {
        appLog = previousLog;
        debugPrint = previousPrint;
      });
      final port = await _freePort();
      final page =
          'https://claude.com/cai/oauth/authorize?client_id=$_claudeClient&redirect_uri='
          '${Uri.encodeQueryComponent('http://localhost:$port/callback')}&state=the-state';
      final sent = <Object?>[];
      var closed = 0;
      final done = Completer<void>();
      final signIn = AccountSignIn(
        engine: 'claude',
        accountId: 'account-b',
        ask: (payload) async {
          if (!payload.containsKey('callback')) {
            return {..._claude, 'url': page};
          }
          sent.add(payload['callback']);
          return _done;
        },
        // The in-app browser: signed in already, so it returns at once.
        open: (url) async {
          expect('$url', page);
          final socket = await Socket.connect(
            InternetAddress.loopbackIPv4,
            port,
          );
          socket.write(
            'GET /callback?code=made-up-code&state=the-state HTTP/1.1\r\n'
            'Host: localhost\r\n\r\n',
          );
          expect(await utf8.decodeStream(socket), contains('Signed in.'));
          socket.destroy();
          return true;
        },
        closeBrowser: () async => closed++,
      );
      signIn.addListener(() {
        if (signIn.step == SignInStep.done) done.complete();
      });
      await signIn.start();
      await done.future;
      signIn.dispose();

      expect(sent, [
        'http://localhost:$port/callback?code=made-up-code&state=the-state',
      ]);
      expect(closed, 1);
      final bound = await ServerSocket.bind(InternetAddress.loopbackIPv4, port);
      await bound.close();
      final said = [
        ...lines,
        for (final entry in stream.entries)
          '${entry.message} ${entry.error ?? ''}',
      ].join('\n');
      expect(said, contains('claude'));
      for (final secret in [
        'made-up',
        'state',
        'callback',
        'http',
        'account-b',
      ]) {
        expect(said, isNot(contains(secret)));
      }
    });
  });

  test('a failure\'s log names its code, and no line of the computer\'s', () {
    final previous = appLog;
    final stream = LogStream();
    appLog = StreamAppLog(stream);
    addTearDown(() => appLog = previous);
    fakeAsync((async) {
      for (final answer in [
        {'error': 'SIGN_IN_FAILED', 'detail': 'made-up words of $_claudePage'},
        {'error': 'made-up words of $_claudePage'},
        {
          ..._claude,
          'url': _claudePage.replaceFirst('claude.com', 'made-up.invalid'),
        },
      ]) {
        final phone = _Phone(async)..startsWith(answer);
        expect(phone.signIn.step, SignInStep.failed);
        phone.signIn.dispose();
      }
      async.flushMicrotasks();
    });
    final said = stream.entries.map((entry) => entry.message).join('\n');
    expect(said, contains('SIGN_IN_FAILED'));
    expect(said, contains('claude · page refused · host'));
    expect(said, contains('claude · PAGE_NEWER'));
    expect(said, isNot(contains('made-up')));
    expect(said, isNot(contains('http')));
  });
}
