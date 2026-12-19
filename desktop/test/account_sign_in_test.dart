// An account signed in on one of the person's computers, from the Desktop they
// sit at: what is asked of the machine, what is opened and caught here, and
// what is left once it is over (#5661).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/accounts/redirect_catcher.dart';
import 'package:harness/core/open_in_browser.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';

const _back = 'http://localhost:4567/callback';
const _claudePage =
    'https://claude.com/cai/oauth/authorize?client_id=made-up'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state';
const _claudeCodePage =
    'https://claude.ai/oauth/authorize?z-made-up-page-that-ends-on-a-code';
const _codexPage =
    'https://auth.openai.com/oauth/authorize?client_id=made-up'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state';
const _devicePage = 'https://auth.openai.com/codex/device';
const _redirect = '$_back?code=made-up-code&state=the-state';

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

/// The port here, as the sign-in holds it.
class _Port implements RedirectCatcher {
  final _caught = Completer<String>();
  bool closed = false;

  void catches(String redirect) => _caught.complete(redirect);

  @override
  Future<String> get caught => _caught.future;

  @override
  Future<void> close() async => closed = true;
}

/// One sign-in, with everything it reaches: the machine, this computer's port,
/// browser and clipboard. [did] holds them in their order.
class _Desk {
  _Desk(
    this.async, {
    String engine = 'claude',
    bool here = false,
    this.portTaken = false,
  }) {
    signIn = AccountSignIn(
      engine: engine,
      accountId: 'account-b',
      here: here,
      ask: (payload) async {
        asked.add(payload);
        did.add('ask');
        return machine(payload);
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
      copy: (text) async => clipboard = text,
    )..addListener(() => steps.add(signIn.step));
  }

  final FakeAsync async;
  final bool portTaken;
  late final AccountSignIn signIn;

  /// How the machine answers.
  FutureOr<Map<String, dynamic>> Function(Map<String, dynamic>) machine = (_) =>
      _starting;
  FutureOr<bool> Function() browser = () => true;
  final asked = <Map<String, dynamic>>[];
  final did = <String>[];
  final ports = <_Port>[];
  final steps = <SignInStep>[];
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

  void answers(Map<String, dynamic> answer) => machine = (_) => answer;

  /// Started, and the machine has answered [page].
  void startsWith(Map<String, dynamic> page) {
    answers(page);
    unawaited(signIn.start());
    async.flushMicrotasks();
  }

  bool _left = false;

  /// The screen goes, once.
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

void _desk(
  String name,
  void Function(_Desk desk) body, {
  String engine = 'claude',
  bool here = false,
  bool portTaken = false,
}) => test(name, () {
  fakeAsync((async) {
    final desk = _Desk(async, engine: engine, here: here, portTaken: portTaken);
    body(desk);
    desk.leave();
    expect(async.pendingTimers, isEmpty);
  });
});

void main() {
  group('another computer', () {
    _desk('the port waits before the page opens, and the redirect ends it', (
      desk,
    ) {
      unawaited(desk.signIn.start());
      desk.async.flushMicrotasks();
      expect(desk.signIn.step, SignInStep.opening);
      expect(desk.opened, isEmpty);

      desk.answers(_claude);
      desk.look();
      expect(desk.did, [
        'ask',
        'ask',
        'listen $_claudePage',
        'open $_claudePage',
      ]);
      expect(desk.signIn.step, SignInStep.browser);

      desk.answers(_checking);
      desk.ports.single.catches(_redirect);
      desk.async.flushMicrotasks();
      expect(desk.signIn.step, SignInStep.finishing);
      expect(desk.ports.single.closed, isTrue);
      expect(desk.asked.last['callback'], _redirect);

      desk.answers(_done);
      desk.look();
      expect(desk.signIn.step, SignInStep.done);
      expect(desk.asked.last.containsKey('callback'), isFalse);
      expect(desk.cancels, isEmpty);
      desk.expectOver();
    });

    _desk(
      'every request names the account and no engine, and the first alone starts',
      (desk) {
        unawaited(desk.signIn.start());
        desk.async.flushMicrotasks();
        desk.look();
        desk.answers(_claude);
        desk.look();
        desk.answers(_checking);
        desk.ports.single.catches(_redirect);
        desk.async.flushMicrotasks();
        desk.look();
        unawaited(desk.signIn.cancel());
        desk.async.flushMicrotasks();

        final id = desk.asked.first['operationId'];
        expect(id, matches(RegExp(r'^[A-Za-z0-9_.:-]{1,128}$')));
        for (final payload in desk.asked) {
          expect(payload['account'], 'account-b');
          expect(payload['operationId'], id);
          expect(payload.containsKey('engine'), isFalse);
          expect(payload.containsKey('device'), isFalse);
        }
        expect(desk.asked.first['start'], isTrue);
        expect(
          desk.asked.skip(1).where((payload) => payload.containsKey('start')),
          isEmpty,
        );
      },
    );

    _desk(
      'Codex opens here too, though it opened on its own computer',
      engine: 'codex',
      (desk) {
        desk.startsWith({..._codex, 'opened': true});
        expect(desk.did.skip(1), ['listen $_codexPage', 'open $_codexPage']);
        expect(desk.signIn.step, SignInStep.browser);
      },
    );
  });

  group('this computer', () {
    _desk(
      'nothing is bound, one page opens, and a look finds it done',
      here: true,
      (desk) {
        desk.startsWith(_claude);
        expect(desk.did, ['ask', 'open $_claudePage']);
        expect(desk.signIn.step, SignInStep.browser);
        desk.look();
        desk.look();
        expect(desk.opened, hasLength(1));

        desk.answers(_done);
        desk.look();
        expect(desk.signIn.step, SignInStep.done);
        desk.expectOver();
      },
    );

    _desk(
      'a page its login opened itself is opened again by a click alone',
      engine: 'codex',
      here: true,
      (desk) {
        desk.startsWith({..._codex, 'opened': true});
        desk.look();
        expect(desk.opened, isEmpty);
        expect(desk.signIn.step, SignInStep.browser);
        unawaited(desk.signIn.openPage());
        unawaited(desk.signIn.openPage());
        desk.async.flushMicrotasks();
        expect(desk.opened, [_codexPage, _codexPage]);
      },
    );

    _desk(
      'Codex on Linux opens none itself, so one opens',
      engine: 'codex',
      here: true,
      (desk) {
        desk.startsWith(_codex);
        expect(desk.did, ['ask', 'open $_codexPage']);
      },
    );

    _desk(
      'an older Claude Code has the page with a code alone: its field',
      here: true,
      (desk) {
        desk.startsWith({..._claude, 'url': _claudeCodePage});
        expect(desk.opened, [_claudeCodePage]);
        expect(desk.signIn.step, SignInStep.code);
      },
    );
  });

  group('a taken port', () {
    _desk(
      'Claude Code: the page with a code opens, and the field takes it',
      portTaken: true,
      (desk) {
        desk.startsWith(_claude);
        expect(desk.opened, [_claudeCodePage]);
        expect(desk.signIn.step, SignInStep.code);
        expect(desk.signIn.offersLink, isFalse);

        unawaited(desk.signIn.submitCode('  \n'));
        desk.async.flushMicrotasks();
        expect(desk.signIn.step, SignInStep.code);

        desk.answers(_checking);
        unawaited(desk.signIn.submitCode(' made-up\n-code#the-state '));
        desk.async.flushMicrotasks();
        expect(desk.asked.last['code'], 'made-up-code#the-state');
        expect(desk.signIn.step, SignInStep.finishing);
        desk.answers(_done);
        desk.look();
        expect(desk.signIn.step, SignInStep.done);
      },
    );

    _desk(
      'Codex: a second start by a one-time code, and no page opens',
      engine: 'codex',
      portTaken: true,
      (desk) {
        desk.machine = (payload) =>
            payload['device'] == true ? _device : _codex;
        unawaited(desk.signIn.start());
        desk.async.flushMicrotasks();

        expect(desk.signIn.step, SignInStep.device);
        expect(desk.signIn.userCode, 'ABCD-12345');
        expect(desk.signIn.offersLink, isFalse);
        expect(desk.opened, isEmpty);
        expect(desk.clipboard, isNull);
        expect(desk.starts, hasLength(2));
        expect(desk.starts.toSet(), hasLength(2));
        expect(desk.asked.last['start'], isTrue);
        expect(desk.asked.last['device'], isTrue);
        expect(desk.cancels, isEmpty);

        desk.answers(_device);
        desk.look();
        expect(desk.asked.last, {
          'operationId': desk.starts.last,
          'account': 'account-b',
        });
        unawaited(desk.signIn.openPage());
        desk.async.flushMicrotasks();
        expect(desk.opened, [_devicePage]);

        desk.answers(_done);
        desk.look();
        expect(desk.signIn.step, SignInStep.done);
        expect(desk.signIn.userCode, isNull);
        desk.expectOver();
      },
    );
  });

  _desk('the code was sent: a redirect after it is not', (desk) {
    desk.startsWith(_claude);
    unawaited(desk.signIn.copyLink());
    desk.async.flushMicrotasks();
    desk.answers(_checking);
    unawaited(desk.signIn.submitCode('made-up-code'));
    desk.async.flushMicrotasks();
    expect(desk.ports.single.closed, isTrue);
    desk.ports.single.catches(_redirect);
    desk.async.flushMicrotasks();
    expect(
      desk.asked.where((payload) => payload.containsKey('callback')),
      isEmpty,
    );
  });

  for (final here in [false, true]) {
    group('Copy link, ${here ? 'this' : 'another'} computer', () {
      _desk('Claude Code: the page with a code, and its field', here: here, (
        desk,
      ) {
        desk.startsWith(_claude);
        expect(desk.signIn.offersLink, isTrue);
        unawaited(desk.signIn.copyLink());
        desk.async.flushMicrotasks();

        expect(desk.clipboard, _claudeCodePage);
        expect(desk.signIn.step, SignInStep.code);
        expect(desk.signIn.note, SignInNote.copied);
        expect(desk.signIn.offersLink, isTrue);
        expect(desk.opened, [_claudePage]);
        expect(desk.starts, hasLength(1));
        // The page that is open here still returns here.
        if (!here) {
          expect(desk.ports.single.closed, isFalse);
          desk.ports.single.catches(_redirect);
          desk.async.flushMicrotasks();
          expect(desk.asked.last['callback'], _redirect);
          expect(desk.signIn.step, SignInStep.finishing);
        }
      });

      _desk(
        'Codex: starts again by a one-time code',
        engine: 'codex',
        here: here,
        (desk) {
          desk.startsWith(_codex);
          final opened = desk.opened.length;
          desk.machine = (payload) =>
              payload['device'] == true ? _device : _starting;
          unawaited(desk.signIn.copyLink());
          desk.async.flushMicrotasks();

          expect(desk.signIn.step, SignInStep.device);
          expect(
            [for (final port in desk.ports) port.closed],
            [if (!here) true],
          );
          expect(desk.opened, hasLength(opened));
          expect(desk.clipboard, isNull);
          expect(desk.starts.toSet(), hasLength(2));
          // The link asked for is there to copy, by a click.
          expect(desk.signIn.offersLink, isTrue);
          unawaited(desk.signIn.copyLink());
          desk.async.flushMicrotasks();
          expect(desk.clipboard, _devicePage);
          expect(desk.signIn.note, SignInNote.copied);
          expect(desk.signIn.step, SignInStep.device);
        },
      );
    });
  }

  group('the line', () {
    _desk(
      'dropped while the browser is open: the redirect goes until it is answered',
      (desk) {
        desk.startsWith(_claude);
        desk.answers(_away);
        desk.look();
        desk.async.elapse(const Duration(minutes: 5));
        expect(desk.signIn.step, SignInStep.browser);

        desk.ports.single.catches(_redirect);
        desk.async.flushMicrotasks();
        desk.look();
        desk.machine = (_) => throw const SocketException('gone');
        desk.look();
        expect(desk.signIn.step, SignInStep.finishing);
        desk.answers(_checking);
        desk.look();
        desk.look();
        desk.look();

        final sent = [
          for (final payload in desk.asked)
            if (payload.containsKey('callback')) payload['callback'],
        ];
        expect(sent, List.filled(4, _redirect));
        expect(desk.asked.last.containsKey('callback'), isFalse);
        expect(desk.starts, hasLength(1));
      },
    );

    _desk('the redirect does not wait for a look with no answer', (desk) {
      desk.startsWith(_claude);
      final slow = Completer<Map<String, dynamic>>();
      desk.machine = (_) => slow.future;
      desk.look();
      desk.answers(_checking);
      desk.ports.single.catches(_redirect);
      desk.async.flushMicrotasks();
      expect(desk.asked.last['callback'], _redirect);

      // The look's answer is from before it.
      slow.complete(_expired);
      desk.async.flushMicrotasks();
      expect(desk.signIn.step, SignInStep.finishing);
    });

    _desk('a redirect nobody takes for 2 minutes: failed', (desk) {
      desk.startsWith(_claude);
      desk.answers(_away);
      desk.ports.single.catches(_redirect);
      desk.async.flushMicrotasks();
      desk.async.elapse(AccountSignIn.takesWithin - const Duration(seconds: 1));
      expect(desk.signIn.step, SignInStep.finishing);
      desk.async.elapse(const Duration(seconds: 1));
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'UNAVAILABLE');
      desk.expectOver();
    });

    _desk(
      'a service starting again is asked again, and its login that is gone is not started again',
      (desk) {
        desk.startsWith(_claude);
        desk.answers({'error': 'SERVICE_UNAVAILABLE'});
        desk.look();
        desk.look();
        expect(desk.signIn.step, SignInStep.browser);

        desk.answers(_expired);
        desk.look();
        expect(desk.signIn.step, SignInStep.failed);
        expect(desk.signIn.failure, 'SIGN_IN_EXPIRED');
        expect(desk.starts, hasLength(1));
        desk.expectOver();
      },
    );

    _desk('a window hidden meanwhile changes nothing', (desk) {
      final binding = TestWidgetsFlutterBinding.instance;
      desk.startsWith(_claude);
      for (final state in [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
      ]) {
        binding.handleAppLifecycleStateChanged(state);
      }
      final before = desk.asked.length;
      desk.look();
      expect(desk.asked, hasLength(before + 1));
      desk.answers(_done);
      desk.ports.single.catches(_redirect);
      desk.async.flushMicrotasks();
      expect(desk.signIn.step, SignInStep.done);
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
      _desk('$name, and Try again begins anew', (desk) {
        desk.startsWith(_claude);
        desk.answers(answer);
        desk.look();
        expect(desk.signIn.step, SignInStep.failed);
        expect(desk.signIn.failure, failure);
        expect(desk.cancels, isEmpty);
        desk.expectOver();

        desk.startsWith(_claude);
        expect(desk.signIn.step, SignInStep.browser);
        expect(desk.signIn.failure, isNull);
        expect(desk.starts.toSet(), hasLength(2));
        expect(desk.ports.last.closed, isFalse);
      });
    }

    for (final (name, answer, failure)
        in <(String, Map<String, dynamic>, String)>[
          ('an older machine', {'error': 'INVALID_REQUEST'}, 'INVALID_REQUEST'),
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
      _desk('$name refuses the start', (desk) {
        desk.startsWith(answer);
        expect(desk.signIn.step, SignInStep.failed);
        expect(desk.signIn.failure, failure);
        expect(desk.asked, hasLength(1));
        expect(desk.opened, isEmpty);
        desk.expectOver();
      });
    }

    _desk('a wrong code', portTaken: true, (desk) {
      desk.startsWith(_claude);
      desk.answers({
        'error': 'SIGN_IN_FAILED',
        'detail': 'Claude did not take it. Try again.',
      });
      unawaited(desk.signIn.submitCode('wrong'));
      desk.async.flushMicrotasks();
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'Claude did not take it. Try again.');
      desk.expectOver();
    });

    _desk('no answer for 60 s at the start', (desk) {
      desk.answers(_away);
      unawaited(desk.signIn.start());
      desk.async.elapse(const Duration(seconds: 59));
      expect(desk.signIn.step, SignInStep.opening);
      expect(desk.starts, hasLength(1));
      desk.async.elapse(const Duration(seconds: 1));
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'UNAVAILABLE');
      // The start may still arrive there, and its cancel after it.
      expect(desk.cancels, hasLength(1));
      desk.expectOver();
    });

    _desk('a request that never ends holds nothing', (desk) {
      desk.machine = (_) => Completer<Map<String, dynamic>>().future;
      unawaited(desk.signIn.start());
      desk.async.elapse(const Duration(seconds: 60));
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'UNAVAILABLE');
    });

    _desk('a page that never comes', (desk) {
      unawaited(desk.signIn.start());
      desk.async.elapse(const Duration(seconds: 60));
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'SIGN_IN_EXPIRED');
      desk.expectOver();
    });

    _desk('15 minutes', (desk) {
      desk.startsWith(_claude);
      desk.async.elapse(AccountSignIn.lasts - const Duration(seconds: 1));
      expect(desk.signIn.step, SignInStep.browser);
      expect(desk.opened, hasLength(1));
      desk.async.elapse(const Duration(seconds: 1));
      expect(desk.signIn.step, SignInStep.failed);
      expect(desk.signIn.failure, 'SIGN_IN_EXPIRED');
      desk.expectOver();
    });
  });

  group('a page that is not the engine\'s own is not opened', () {
    for (final url in [
      'http://claude.com/oauth/authorize?state=s',
      'https://example.invalid/oauth/authorize?state=s',
      'https://claude.com.example.invalid/oauth/authorize?state=s',
      'https://claude.com@example.invalid/oauth/authorize?state=s',
      'https://me@claude.com/oauth/authorize?state=s',
      'https://claude.com:8443/oauth/authorize?state=s',
      'https://claude.com:443/oauth/authorize?state=s',
      r'https://claude.com\@example.invalid/oauth/authorize?state=s',
      'https://claude%2Ecom/oauth/authorize?state=s',
      'https://claude.com/oauth/authorize?state=s#more',
      'https://claude.com/oauth/authorize?state=s more',
      'https://auth.openai.com/oauth/authorize?state=s',
      'file:///tmp/page',
      '',
      7,
      null,
    ]) {
      for (final key in ['url', 'codeUrl']) {
        _desk('$key $url', (desk) {
          desk.startsWith({..._claude, key: url});
          expect(desk.signIn.step, SignInStep.failed);
          expect(
            desk.signIn.failure,
            'That sign-in page isn\'t Claude\'s. Try again.',
          );
          expect(desk.opened, isEmpty);
          expect(desk.ports, isEmpty);
          // Nobody is at its login's page.
          expect(desk.cancels, hasLength(1));
          desk.expectOver();
        });
      }
    }

    for (final (url, code) in [
      ('$_devicePage/', 'ABCD-12345'),
      ('$_devicePage?user_code=ABCD-12345', 'ABCD-12345'),
      ('https://auth.openai.com/oauth/authorize', 'ABCD-12345'),
      ('http://auth.openai.com/codex/device', 'ABCD-12345'),
      ('https://example.invalid/codex/device', 'ABCD-12345'),
      (_devicePage, null),
      (_devicePage, 'abcd-12345'),
      (_devicePage, 'Call 555-0100'),
      (_devicePage, 'ABCD-12345\nMORE'),
    ]) {
      _desk('one-time code $url $code', engine: 'codex', portTaken: true, (
        desk,
      ) {
        desk.machine = (payload) => payload['device'] == true
            ? {..._device, 'url': url, 'userCode': code}
            : _codex;
        unawaited(desk.signIn.start());
        desk.async.flushMicrotasks();
        expect(desk.signIn.step, SignInStep.failed);
        expect(
          desk.signIn.failure,
          'That sign-in page isn\'t Codex\'s. Try again.',
        );
        expect(desk.signIn.userCode, isNull);
        desk.expectOver();
      });
    }
  });

  group('cancel', () {
    final steps = <SignInStep, void Function(_Desk desk)>{
      SignInStep.opening: (desk) => desk.startsWith(_starting),
      SignInStep.browser: (desk) => desk.startsWith(_claude),
      SignInStep.code: (desk) {
        desk.startsWith(_claude);
        unawaited(desk.signIn.copyLink());
      },
      SignInStep.finishing: (desk) {
        desk.startsWith(_claude);
        desk.answers(_away);
        desk.ports.single.catches(_redirect);
      },
    };
    for (final MapEntry(key: step, value: reach) in steps.entries) {
      _desk('at ${step.name}: the port is free, and the machine is told once', (
        desk,
      ) {
        reach(desk);
        desk.async.flushMicrotasks();
        expect(desk.signIn.step, step);
        final id = desk.asked.last['operationId'];

        unawaited(desk.signIn.cancel());
        unawaited(desk.signIn.cancel());
        expect([
          for (final port in desk.ports) port.closed,
        ], everyElement(isTrue));
        desk.async.flushMicrotasks();
        expect(desk.cancels, [
          {'operationId': id, 'account': 'account-b', 'cancel': true},
        ]);
        desk.expectOver();
        // Nothing a late click does brings it back.
        unawaited(desk.signIn.openPage());
        unawaited(desk.signIn.copyLink());
        unawaited(desk.signIn.submitCode('late'));
        desk.async.flushMicrotasks();
        desk.expectOver();
      });
    }

    _desk('at device', engine: 'codex', portTaken: true, (desk) {
      desk.machine = (payload) => payload['device'] == true ? _device : _codex;
      unawaited(desk.signIn.start());
      desk.async.flushMicrotasks();
      unawaited(desk.signIn.cancel());
      desk.async.flushMicrotasks();
      expect(desk.cancels.single['operationId'], desk.starts.last);
      unawaited(desk.signIn.copyLink());
      desk.async.flushMicrotasks();
      desk.expectOver();
    });

    _desk('a machine that is away is not waited for', (desk) {
      desk.startsWith(_claude);
      desk.machine = (_) => Completer<Map<String, dynamic>>().future;
      var over = false;
      unawaited(desk.signIn.cancel().then((_) => over = true));
      desk.async.flushMicrotasks();
      expect(over, isTrue);
      desk.machine = (_) => throw const SocketException('gone');
      desk.expectOver();
    });

    _desk('while the port is being taken: it is let go', (desk) {
      desk.answers(_claude);
      final binding = Completer<RedirectCatcher?>();
      final port = _Port();
      final signIn = AccountSignIn(
        engine: 'claude',
        accountId: 'account-b',
        here: false,
        ask: (payload) async => _claude,
        listen: (_) => binding.future,
        open: (_) async => fail('opened'),
      );
      unawaited(signIn.start());
      desk.async.flushMicrotasks();
      unawaited(signIn.cancel());
      binding.complete(port);
      desk.async.flushMicrotasks();
      expect(port.closed, isTrue);
      signIn.dispose();
    });

    _desk('a late answer opens nothing', (desk) {
      final late = Completer<Map<String, dynamic>>();
      desk.machine = (payload) =>
          payload['cancel'] == true ? _checking : late.future;
      unawaited(desk.signIn.start());
      desk.async.flushMicrotasks();
      unawaited(desk.signIn.cancel());
      late.complete(_claude);
      desk.async.flushMicrotasks();
      expect(desk.opened, isEmpty);
      desk.expectOver();
    });
  });

  group('leaving the screen', () {
    _desk('cancels one that waits', (desk) {
      desk.startsWith(_claude);
      desk.leave();
      expect(desk.cancels, hasLength(1));
      desk.expectOver();
    });

    _desk('leaves one the machine is finishing to it', (desk) {
      desk.startsWith(_claude);
      desk.answers(_checking);
      desk.ports.single.catches(_redirect);
      desk.async.flushMicrotasks();
      desk.leave();
      expect(desk.cancels, isEmpty);
      desk.expectOver();
    });

    _desk('asks nothing of one that is over', (desk) {
      desk.startsWith(_done);
      desk.leave();
      expect(desk.cancels, isEmpty);
    });
  });

  _desk('a second start while one is under way, or once done, does nothing', (
    desk,
  ) {
    unawaited(desk.signIn.start());
    desk.startsWith(_claude);
    unawaited(desk.signIn.start());
    desk.async.flushMicrotasks();
    expect(desk.starts, hasLength(1));
    desk.answers(_done);
    desk.look();
    unawaited(desk.signIn.start());
    desk.async.flushMicrotasks();
    expect(desk.starts, hasLength(1));
    desk.expectOver();
  });

  for (final (name, browser) in <(String, FutureOr<bool> Function())>[
    ('does not open', () => false),
    (
      'fails to',
      () => throw PlatformException(code: 'open', message: _claudePage),
    ),
  ]) {
    _desk('a browser that $name says so, and the link can be copied', (desk) {
      desk.browser = browser;
      desk.startsWith(_claude);
      expect(desk.signIn.step, SignInStep.browser);
      expect(desk.signIn.note, SignInNote.notOpened);
      desk.browser = () => true;
      unawaited(desk.signIn.openPage());
      desk.async.flushMicrotasks();
      expect(desk.signIn.note, isNull);
      unawaited(desk.signIn.copyLink());
      desk.async.flushMicrotasks();
      expect(desk.clipboard, _claudeCodePage);
    });
  }

  _desk(
    'so it is with the field and the one-time code',
    engine: 'codex',
    portTaken: true,
    (desk) {
      desk.browser = () => false;
      desk.machine = (payload) => payload['device'] == true ? _device : _codex;
      unawaited(desk.signIn.start());
      desk.async.flushMicrotasks();
      expect(desk.signIn.offersLink, isFalse);
      unawaited(desk.signIn.openPage());
      desk.async.flushMicrotasks();
      expect(desk.signIn.offersLink, isTrue);
      unawaited(desk.signIn.copyLink());
      desk.async.flushMicrotasks();
      expect(desk.clipboard, _devicePage);
    },
  );

  group('with this computer\'s own port, browser and clipboard', () {
    test('a page comes back here, and nothing of it is in the log', () async {
      final lines = <String>[];
      final previousLog = appLog, previousPrint = debugPrint;
      final previousBrowser = browserOpener;
      final stream = LogStream();
      appLog = StreamAppLog(stream);
      debugPrint = (line, {wrapWidth}) => lines.add(line ?? '');
      addTearDown(() {
        appLog = previousLog;
        debugPrint = previousPrint;
        browserOpener = previousBrowser;
      });
      final free = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      final port = free.port;
      await free.close();
      final page =
          'https://claude.com/cai/oauth/authorize?client_id=made-up&redirect_uri='
          '${Uri.encodeQueryComponent('http://localhost:$port/callback')}&state=the-state';
      // The browser: signed in already, so it returns at once.
      browserOpener = (url) async {
        expect('$url', page);
        final socket = await Socket.connect(InternetAddress.loopbackIPv4, port);
        socket.write(
          'GET /callback?code=made-up-code&state=the-state HTTP/1.1\r\n'
          'Host: localhost\r\n\r\n',
        );
        expect(await utf8.decodeStream(socket), contains('Signed in.'));
        socket.destroy();
        return true;
      };
      final sent = <Object?>[];
      final done = Completer<void>();
      final signIn = AccountSignIn(
        engine: 'claude',
        accountId: 'account-b',
        here: false,
        ask: (payload) async {
          if (!payload.containsKey('callback')) {
            return {..._claude, 'url': page};
          }
          sent.add(payload['callback']);
          return _done;
        },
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

  test('a failure\'s log names its code, and no line of the machine\'s', () {
    final previous = appLog;
    final stream = LogStream();
    appLog = StreamAppLog(stream);
    addTearDown(() => appLog = previous);
    fakeAsync((async) {
      for (final answer in [
        {'error': 'SIGN_IN_FAILED', 'detail': 'made-up words of $_claudePage'},
        {'error': 'made-up words of $_claudePage'},
        {..._claude, 'url': 'https://example.invalid/made-up'},
      ]) {
        final desk = _Desk(async)..startsWith(answer);
        expect(desk.signIn.step, SignInStep.failed);
        desk.signIn.dispose();
      }
      async.flushMicrotasks();
    });
    final said = stream.entries.map((entry) => entry.message).join('\n');
    expect(said, contains('SIGN_IN_FAILED'));
    expect(said, isNot(contains('made-up')));
    expect(said, isNot(contains('http')));
  });
}
