/// The accounts of the person's computers, as the Desktop holds them (#5661): each computer's newest answer, a change
/// shown at once and taken back when it is refused, and one account's newest usage whichever computer read it.
library;

import 'dart:async';

import 'package:clock/clock.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/ws/ws_conn.dart';

const _now = 1790000000000;
const _minute = 60000, _hour = 60 * _minute;

Map<String, dynamic> _window(
  num used, {
  String window = 'five_hour',
  int at = _now,
  int? resetsAt = _now + 3 * _hour,
  String? model,
}) => {
  'window': window,
  'usedPercent': used,
  'resetsAt': resetsAt,
  'at': at,
  'model': ?model,
};

Map<String, dynamic> _account(
  String id, {
  String? key,
  int? number,
  String? name,
  String state = 'in',
  List<Object?> usage = const [],
}) => {
  'id': id,
  'key': key,
  'number': number,
  'name': name,
  'email': state == 'in' ? 'ada@example.invalid' : null,
  'organization': state == 'in' ? 'Example Org' : null,
  'plan': state == 'in' ? 'max' : null,
  'state': state,
  'inUse': id == 'default',
  'limitedUntil': null,
  'usage': usage,
};

Map<String, dynamic> _list(
  List<Object?> accounts, {
  List<Object?> notHere = const [],
}) => {
  'engines': [
    {
      'engine': 'claude',
      'accounts': accounts,
      'newAgents': 'default',
      'notHere': notHere,
    },
  ],
};

final _work = _account('work', key: 'w', number: 1, name: 'Work');
final _lab = _account('lab', key: 'l', number: 2, name: 'Lab');
final _default = _account('default');
const _made = EngineAccount(
  id: 'made',
  engine: AccountEngine.claude,
  isDefault: false,
);

typedef _Asked = ({
  String machine,
  String type,
  Map<String, dynamic> payload,
  Completer<Map<String, dynamic>> answer,
});

/// Computers that answer when the test says so.
class _Fixture {
  _Fixture({List<String> computers = const ['studio']}) {
    for (final id in computers) {
      online[id] = true;
    }
    controller = AccountsController(
      computers: () => [
        for (final MapEntry(:key, :value) in online.entries)
          (id: key, name: key, here: key == 'studio', online: value),
      ],
      ask: (machine, type, payload) {
        final answer = Completer<Map<String, dynamic>>();
        asked.add((
          machine: machine,
          type: type,
          payload: payload,
          answer: answer,
        ));
        return answer.future;
      },
      foreground: foreground,
      inSight: inSight,
    );
  }

  final online = <String, bool>{};
  final asked = <_Asked>[];
  final foreground = ValueNotifier(true);
  final inSight = ValueNotifier(true);
  late final AccountsController controller;

  List<String> get lists => [
    for (final each in asked)
      if (each.type == 'accounts_list') each.machine,
  ];

  Future<void> answer(int i, Map<String, dynamic> reply) async {
    asked[i].answer.complete(reply);
    await pumpEventQueue();
  }

  /// [machine] has read [accounts].
  Future<void> has(
    String machine,
    List<Object?> accounts, {
    List<Object?> notHere = const [],
  }) async {
    unawaited(controller.refresh(machine));
    await answer(asked.length - 1, _list(accounts, notHere: notHere));
  }

  EngineAccounts claude([String machine = 'studio']) =>
      controller.of(machine).first;
  EngineAccount account(String id) =>
      claude().accounts.firstWhere((each) => each.id == id);
  List<String?> names([String machine = 'studio']) => [
    for (final account in claude(machine).accounts) account.name,
  ];
  List<String> ids([String machine = 'studio']) => [
    for (final account in claude(machine).accounts) account.id,
  ];
}

void main() {
  test(
    'a start that is told a folder is gone has the list read again',
    () async {
      final f = _Fixture();
      Future<void> start() async {
        final start = f.controller.startOfNewAgent('studio', 'claude');
        await f.answer(f.asked.length - 1, {
          'engines': [
            {'engine': 'claude', 'newAgents': 'work', 'missing': true},
          ],
        });
        expect((await start).folder, isNull);
      }

      // Nobody has looked at it: there is nothing to correct.
      await start();
      expect(f.asked, hasLength(1));
      await f.has('studio', [_default, _work]);
      await start();
      expect(f.asked, hasLength(4));
      await f.answer(
        3,
        _list([
          _default,
          {..._work, 'state': 'missing'},
        ]),
      );
      expect(f.account('work').state, AccountState.missing);
    },
  );

  test(
    'a start that is told a folder is gone says so of the account',
    () async {
      final f = _Fixture();
      await f.has('studio', [_default, _work, _lab]);
      List<(String, AccountState, bool)> shown() => [
        for (final each in f.claude().accounts)
          (each.id, each.state, each.inUse),
      ];
      final before = shown();
      Map<String, dynamic> gone(String id) => {
        'engines': [
          {'engine': 'claude', 'newAgents': id, 'missing': true},
        ],
      };

      // A list on its way looked before, and the account was picked on another computer.
      final controller = f.controller;
      unawaited(controller.refresh('studio'));
      unawaited(controller.startOfNewAgent('studio', 'claude'));
      await f.answer(2, gone('work'));
      final after = [
        ('default', AccountState.signedIn, false),
        ('work', AccountState.missing, true),
        ('lab', AccountState.signedIn, false),
      ];
      expect(shown(), after);
      expect(f.claude().newAgents, 'work');
      await f.answer(1, _list([_default, _work, _lab]));
      expect(shown(), after);
      await f.answer(3, _list([_default, _work, _lab]));
      expect(shown(), before);

      // One that has not come to the list yet changes none of it.
      unawaited(controller.startOfNewAgent('studio', 'claude'));
      await f.answer(4, gone('new'));
      expect(shown(), before);
      await f.answer(5, _list([_default, _work, _lab]));

      // Nor does a start asked before another was picked.
      unawaited(controller.startOfNewAgent('studio', 'claude'));
      unawaited(controller.use('studio', f.account('lab')));
      await f.answer(
        7,
        _list([
          {..._default, 'inUse': false},
          _work,
          {..._lab, 'inUse': true},
        ]),
      );
      await f.answer(6, gone('work'));
      expect(f.account('work').state, AccountState.signedIn);
      expect(f.account('lab').inUse, isTrue);
    },
  );

  group('an answer', () {
    test('is read whole', () {
      final engines = EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [
              _default,
              {
                ..._account(
                  'work',
                  key: 'w',
                  number: 1,
                  name: 'Work',
                  usage: [
                    _window(4),
                    _window(61, window: 'seven_day'),
                    _window(80, window: 'model', model: 'Opus'),
                  ],
                ),
                'inUse': true,
                'limitedUntil': _now + _hour,
                'sameAs': 'default',
              },
            ],
            'newAgents': 'work',
            'sameAsDefault': 'work',
            'notHere': [
              {
                'key': 't',
                'number': 3,
                'name': null,
                'computers': ['book'],
              },
            ],
          },
          {'engine': 'codex', 'accounts': <Object?>[]},
        ],
      })!;
      expect(engines.map((each) => each.engine), AccountEngine.values);
      final claude = engines.first, work = claude.accounts[1];
      expect(claude.accounts.first.isDefault, isTrue);
      expect(
        (work.isDefault, work.key, work.number, work.name),
        (false, 'w', 1, 'Work'),
      );
      expect(
        (work.email, work.organization, work.plan),
        ('ada@example.invalid', 'Example Org', 'max'),
      );
      expect(
        (work.state, work.inUse, work.sameAs),
        (AccountState.signedIn, true, 'default'),
      );
      expect(
        work.limitedUntil,
        DateTime.fromMillisecondsSinceEpoch(_now + _hour),
      );
      expect(
        [
          for (final window in work.usage!.windows)
            (window.limit, window.model, window.usedPercent),
        ],
        [
          (AccountLimit.fiveHour, null, 4),
          (AccountLimit.weekly, null, 61),
          (AccountLimit.model, 'Opus', 80),
        ],
      );
      expect((claude.newAgents, claude.sameAsDefault), ('work', 'work'));
      final there = claude.notHere.single;
      expect(
        (there.key, there.number, there.name, there.computers.single),
        ('t', 3, null, 'book'),
      );
    });

    // Remove says what goes by it: a folder the person linked stays.
    test('says whether Harness made each folder, made where an older CLI says nothing', () {
      final accounts = EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [
              {..._default, 'made': false},
              {..._work, 'made': false},
              {..._lab, 'made': true},
              _account('old', number: 3),
            ],
          },
        ],
      })!.first.accounts;
      expect(
        [for (final each in accounts) each.made],
        [false, false, true, true],
      );
    });

    test(
      'with what this app does not know, or of another kind, never throws',
      () {
        final wrong = <Object?>[
          null, 7, 'text', true, <Object?>[], <String, Object?>{}, //
        ];
        for (final value in wrong) {
          EngineAccounts.listFrom({'engines': value});
          EngineAccounts.listFrom({
            'engines': [value],
          });
          final whole = _list([_default, _work]);
          final engine =
              (whole['engines'] as List).single as Map<String, dynamic>;
          for (final field in [...engine.keys, 'sameAsDefault']) {
            EngineAccounts.listFrom({
              'engines': [
                {...engine, field: value},
              ],
            });
          }
          for (final field in [..._work.keys, 'sameAs']) {
            EngineAccounts.listFrom(
              _list([
                _default,
                {..._work, field: value},
                value,
              ]),
            );
          }
          for (final field in _window(4, model: 'Opus').keys) {
            EngineAccounts.listFrom(
              _list([
                _account(
                  'work',
                  usage: [
                    {..._window(4), field: value},
                    value,
                  ],
                ),
              ]),
            );
          }
        }
        expect(EngineAccounts.listFrom(const {}), isNull);
        expect(
          EngineAccounts.listFrom({
            'engines': [
              {'engine': 'another', 'accounts': <Object?>[]},
            ],
          }),
          isEmpty,
        );
        final odd = EngineAccounts.listFrom(
          _list([
            _default,
            {..._work, 'state': 'resting', 'more': 1},
            _work,
            {'id': 'bare'},
          ]),
        )!.single.accounts;
        // Twice the same id is once: each is a row with its id as its key.
        expect(odd.map((each) => each.id), ['default', 'work', 'bare']);
        expect(odd[1].state, AccountState.unknown);
        expect(odd[2].usage, isNull);
      },
    );

    test(
      'whose first account could not be read makes no other one System default',
      () {
        final accounts = EngineAccounts.listFrom(
          _list([
            {'id': 7},
            _work,
          ]),
        )!.single.accounts;
        expect(accounts.single.isDefault, isFalse);
      },
    );

    test('is read to a bound, whatever a computer lists', () {
      final many = List.generate(1000, (i) => i);
      final claude = EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [
              for (final i in many)
                _account(
                  'a$i',
                  usage: [
                    for (final j in many)
                      _window(1, window: 'model', model: 'm$j'),
                  ],
                ),
            ],
            'notHere': [
              for (final i in many)
                {'key': 'k$i', 'computers': List.filled(1000, 'book')},
            ],
          },
        ],
      })!.single;
      for (final length in [
        claude.accounts.length,
        claude.accounts.first.usage!.windows.length,
        claude.notHere.length,
        claude.notHere.first.computers.length,
      ]) {
        expect(length, 64);
      }
    });

    test('with no usage has none, which is neither 0% nor 100%', () {
      final accounts = EngineAccounts.listFrom(
        _list([
          _default,
          _account(
            'work',
            usage: [
              _window(double.nan),
              {..._window(4), 'at': null},
              _window(4, window: 'a_month'),
            ],
          ),
        ]),
      )!.single.accounts;
      expect(accounts.map((each) => each.usage), [null, null]);
    });
  });

  test(
    'a computer is asked, and read again with the one account named',
    () async {
      final f = _Fixture();
      expect(f.controller.statusOf('studio'), AccountsStatus.reading);
      expect(f.controller.of('studio'), isEmpty);
      unawaited(f.controller.refresh('studio'));
      unawaited(f.controller.refresh('studio'));
      expect(f.asked, hasLength(1), reason: 'one read under way answers both');
      await f.answer(0, _list([_default, _work]));
      expect(f.controller.statusOf('studio'), AccountsStatus.read);
      expect(f.ids(), ['default', 'work']);
      unawaited(f.controller.refresh('studio', id: 'work'));
      expect(f.asked.last.type, 'accounts_list');
      expect(f.asked.last.payload, {'refresh': 'work'});
    },
  );

  test(
    'a computer that is off, or is not among the person\'s own, is not asked',
    () async {
      final f = _Fixture(computers: ['studio', 'book']);
      f.online['book'] = false;
      await f.controller.refresh('book');
      await f.controller.refresh('a-stranger');
      expect(
        await f.controller.dismiss('a-stranger', AccountEngine.claude),
        isNotNull,
      );
      expect(f.asked, isEmpty);
      expect(f.controller.statusOf('book'), AccountsStatus.away);
    },
  );

  test('one that answers UNSUPPORTED has no accounts, and is asked again only once it reconnects', () async {
    final f = _Fixture();
    f.controller.addListener(() {});
    unawaited(f.controller.refresh('studio'));
    await f.answer(0, {'error': 'UNSUPPORTED'});
    expect(f.controller.of('studio'), isEmpty);
    expect(f.controller.statusOf('studio'), AccountsStatus.unsupported);
    await f.controller.refresh('studio');
    await f.controller.refreshAll();
    expect(f.asked, hasLength(1));
    f.controller.machineConnected('studio');
    expect(f.asked, hasLength(2));
    await f.answer(1, _list([_default]));
    expect(f.controller.statusOf('studio'), AccountsStatus.read);
  });

  test('one that did not answer keeps what it said, and says so', () async {
    final f = _Fixture();
    await f.has('studio', [_default, _work]);
    for (final reply in [
      {'error': 'UNREACHABLE'},
      <String, dynamic>{'engines': 'none'},
    ]) {
      unawaited(f.controller.refresh('studio'));
      await f.answer(f.asked.length - 1, reply);
      expect(f.controller.statusOf('studio'), AccountsStatus.failed);
      expect(f.ids(), ['default', 'work']);
    }
  });

  test('an older answer still on its way never replaces a newer one', () async {
    final f = _Fixture();
    unawaited(f.controller.refresh('studio', id: 'default'));
    unawaited(f.controller.refresh('studio', id: 'work'));
    await f.answer(1, _list([_default, _lab]));
    await f.answer(0, _list([_default, _work]));
    expect(f.ids(), ['default', 'lab']);
    unawaited(f.controller.refresh('studio', id: 'default'));
    unawaited(f.controller.refresh('studio', id: 'work'));
    await f.answer(3, _list([_default, _work]));
    await f.answer(2, {'error': 'UNREACHABLE'});
    expect(f.controller.statusOf('studio'), AccountsStatus.read);
  });

  group('a list overtaken by a change', () {
    final signedOut = {..._work, 'state': 'out'};
    final read = _account(
      'work',
      key: 'w',
      number: 1,
      name: 'Office',
      usage: [_window(12)],
    );

    test('is read afresh once, so what it had to say is shown', () async {
      final f = _Fixture();
      await f.has('studio', [_default, signedOut]);
      unawaited(f.controller.refresh('studio', id: 'work'));
      final renamed = f.controller.rename(
        'studio',
        f.account('work'),
        'Office',
      );
      await f.answer(
        2,
        _list([
          _default,
          {...signedOut, 'name': 'Office'},
        ]),
      );
      expect(await renamed, isNull);
      // It is from before the change, and it alone knows of the sign-in.
      await f.answer(
        1,
        _list([
          _default,
          {...read, 'name': 'Work'},
        ]),
      );
      expect(f.account('work').state, AccountState.signedOut);
      expect(f.lists, hasLength(3));
      await f.answer(3, _list([_default, read]));
      expect(f.account('work').state, AccountState.signedIn);
      expect(f.account('work').name, 'Office');
      expect(f.lists, hasLength(3));
    });

    test(
      'two of them are one more list, and it overtaken is another',
      () async {
        final f = _Fixture();
        await f.has('studio', [_default, _work, _lab]);
        unawaited(f.controller.refresh('studio', id: 'work'));
        unawaited(f.controller.refresh('studio', id: 'lab'));
        unawaited(f.controller.use('studio', f.account('work')));
        await f.answer(3, _list([_default, _work, _lab]));
        await f.answer(1, _list([_default, _work, _lab]));
        await f.answer(2, _list([_default, _work, _lab]));
        expect(f.lists, hasLength(4));
        unawaited(f.controller.use('studio', f.account('lab')));
        await f.answer(5, _list([_default, _work, _lab]));
        await f.answer(4, _list([_default, _work, _lab]));
        expect(f.lists, hasLength(5));
        await f.answer(6, _list([_default, _work, _lab]));
        expect(f.lists, hasLength(5));
      },
    );
  });

  group('a service that is not there yet', () {
    const late = <String, dynamic>{
      'error': 'SERVICE_UNAVAILABLE',
      'retryable': true,
    };

    test('is asked again a moment later, and so many times only', () {
      fakeAsync((async) {
        final f = _Fixture();
        var over = false;
        f.controller.refresh('studio').then((_) => over = true);
        void answer(Map<String, dynamic> reply) {
          f.asked.last.answer.complete(reply);
          async.flushMicrotasks();
        }

        answer(late);
        expect(f.asked, hasLength(1));
        expect(f.controller.statusOf('studio'), AccountsStatus.reading);
        async.elapse(const Duration(seconds: 1));
        expect(f.asked, hasLength(2));
        answer(_list([_default, _work]));
        expect(
          (f.controller.statusOf('studio'), over),
          (AccountsStatus.read, true),
        );

        unawaited(f.controller.refresh('studio', id: 'work'));
        for (var i = 0; i < 4; i++) {
          expect(f.asked, hasLength(3 + i));
          expect(f.asked.last.payload, {'refresh': 'work'});
          expect(f.controller.statusOf('studio'), AccountsStatus.read);
          answer(late);
          async.elapse(const Duration(seconds: 5));
        }
        expect(f.controller.statusOf('studio'), AccountsStatus.failed);
        expect(f.ids(), ['default', 'work']);
        async.elapse(const Duration(hours: 2));
        expect(f.asked, hasLength(6));
        expect(async.pendingTimers, isEmpty);
      });
    });

    for (final (how, ends) in <(String, void Function(_Fixture))>[
      ('goes', (f) => f.controller.machineGone('studio')),
      ('is another person\'s', (f) => f.controller.reset()),
      ('is asked no more', (f) => f.controller.dispose()),
    ]) {
      test('is not asked again once its computer $how', () {
        fakeAsync((async) {
          final f = _Fixture();
          var over = false;
          f.controller.refresh('studio').then((_) => over = true);
          f.asked.single.answer.complete(late);
          async.flushMicrotasks();
          ends(f);
          async.elapse(const Duration(minutes: 1));
          expect((f.asked.length, over), (1, true));
        });
      });
    }

    test('is asked by the newer list alone once it has connected again', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(late);
        async.flushMicrotasks();
        // Not through the minute of a reconnect.
        async.elapse(const Duration(milliseconds: 10));
        f.controller.remove('studio', _made);
        f.asked.last.answer.complete({'ok': true});
        async.flushMicrotasks();
        expect(f.lists, hasLength(2));
        async.elapse(const Duration(minutes: 1));
        expect(f.lists, hasLength(2));
      });
    });
  });

  group('a list that failed', () {
    const refused = <String, dynamic>{'error': 'INTERNAL'};
    const minute = Duration(minutes: 1);

    /// A computer that connected, with somebody listening, whose first list failed.
    (_Fixture, VoidCallback, void Function(Map<String, dynamic>)) failed(
      FakeAsync async,
    ) {
      final f = _Fixture();
      void look() {}
      f.controller.addListener(look);
      f.controller.machineConnected('studio');
      void answer(Map<String, dynamic> reply) {
        f.asked.last.answer.complete(reply);
        async.flushMicrotasks();
      }

      answer(refused);
      expect(f.controller.statusOf('studio'), AccountsStatus.failed);
      return (f, look, answer);
    }

    test('is asked again after 1, 2 and 5 minutes, then no more', () {
      fakeAsync((async) {
        final (f, _, answer) = failed(async);
        for (final (i, minutes) in const [1, 2, 5].indexed) {
          async.elapse(Duration(minutes: minutes) - const Duration(seconds: 1));
          expect(f.lists, hasLength(1 + i));
          async.elapse(const Duration(seconds: 1));
          expect(f.lists, hasLength(2 + i));
          answer(refused);
        }
        async.elapse(const Duration(hours: 2));
        expect(f.lists, hasLength(4));
        expect(async.pendingTimers, isEmpty);
        // The computer is there anew.
        f.controller.machineConnected('studio');
        answer(refused);
        async.elapse(minute);
        expect(f.lists, hasLength(6));
        answer(_list([_default]));
        expect(f.controller.statusOf('studio'), AccountsStatus.read);
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('is not asked again once another was answered', () {
      fakeAsync((async) {
        final (f, _, answer) = failed(async);
        unawaited(f.controller.refresh('studio'));
        answer(_list([_default]));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('is asked again out of sight only on the return', () {
      fakeAsync((async) {
        final (f, _, _) = failed(async);
        f.inSight.value = false;
        async.elapse(const Duration(hours: 1));
        expect(f.lists, hasLength(1));
        f.inSight.value = true;
        expect(f.lists, hasLength(2));
      });
    });

    for (final (how, ends) in <(String, void Function(_Fixture, VoidCallback))>[
      ('its computer is gone', (f, _) => f.controller.machineGone('studio')),
      ('the person signed out', (f, _) => f.controller.reset()),
      ('nobody looks', (f, look) => f.controller.removeListener(look)),
      ('the app is over', (f, _) => f.controller.dispose()),
    ]) {
      test('is not asked again once $how', () {
        fakeAsync((async) {
          final (f, look, _) = failed(async);
          ends(f, look);
          expect(async.pendingTimers, isEmpty);
          async.elapse(const Duration(hours: 1));
          expect(f.lists, hasLength(1));
        });
      });
    }
  });

  group('a computer that connects', () {
    const connectEvery = AccountsController.connectEvery;
    void at(FakeAsync async, Duration later) => async.elapse(later);

    test('is read at once, then once a minute however often it does', () {
      fakeAsync((async) {
        final f = _Fixture(computers: ['studio', 'book']);
        f.controller.addListener(() {});
        void answers() {
          async.flushMicrotasks();
          for (final each in f.asked) {
            if (!each.answer.isCompleted) {
              each.answer.complete(_list([_default]));
            }
          }
          async.flushMicrotasks();
        }

        void connects(String id) {
          f.controller.machineGone(id);
          f.controller.machineConnected(id);
          answers();
        }

        connects('studio');
        connects('book');
        expect(f.lists, ['studio', 'book']);
        for (var i = 0; i < 60; i++) {
          at(async, const Duration(seconds: 5));
          answers();
          connects('studio');
        }
        expect(
          f.lists.where((each) => each == 'studio').length,
          inInclusiveRange(5, 6),
        );
        // The last of them is read too, though nothing connects after it.
        at(async, const Duration(minutes: 1));
        f.asked.last.answer.complete(_list([_default, _work]));
        async.flushMicrotasks();
        expect(f.controller.of('studio').single.accounts, hasLength(2));
        final before = f.lists.length;
        at(async, const Duration(hours: 1));
        expect(f.lists, hasLength(before));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('a person\'s own refresh is never held back', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(_list([_default]));
        async.flushMicrotasks();
        f.controller.machineGone('studio');
        f.controller.machineConnected('studio');
        expect(f.lists, hasLength(1));
        unawaited(f.controller.refresh('studio'));
        expect(f.lists, hasLength(2));
        unawaited(f.controller.refresh('studio', id: 'default'));
        expect(f.lists, hasLength(3));
        f.controller.reset();
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('out of sight is read on the return, once', () {
      fakeAsync((async) {
        final f = _Fixture(computers: ['studio', 'book']);
        f.controller.addListener(() {});
        f.inSight.value = false;
        f.controller.machineConnected('book');
        f.controller.machineConnected('book');
        at(async, const Duration(minutes: 10));
        expect(f.asked, isEmpty);
        expect(async.pendingTimers, isEmpty);
        f.inSight.value = true;
        expect(f.lists, ['book']);
        f.inSight.value = false;
        f.inSight.value = true;
        expect(f.lists, ['book']);
      });
    });

    test('and went while it waited is not read', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(_list([_default]));
        async.flushMicrotasks();
        f.controller.machineConnected('studio');
        f.inSight.value = false;
        f.controller.machineConnected('studio');
        f.controller.machineGone('studio');
        f.inSight.value = true;
        at(async, const Duration(hours: 1));
        expect(f.lists, hasLength(1));
      });
    });

    test('and is back within the minute shows its last list until it is read', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(_list([_default, _work]));
        async.flushMicrotasks();
        int shown() =>
            f.controller.of('studio').expand((each) => each.accounts).length;
        unawaited(f.controller.refresh('studio'));
        for (var i = 0; i < 2; i++) {
          at(async, const Duration(seconds: 5));
          f.controller.machineGone('studio');
          expect(shown(), 0);
          f.controller.machineConnected('studio');
          expect(shown(), 2);
          expect(f.controller.statusOf('studio'), AccountsStatus.read);
        }
        // What was asked for before it went says nothing.
        f.asked.last.answer.complete(const {'error': 'UNREACHABLE'});
        async.flushMicrotasks();
        expect(f.controller.statusOf('studio'), AccountsStatus.read);
        // Taken out where it is, though that was asked for before it went too.
        unawaited(f.controller.remove('studio', f.account('work')));
        f.controller.machineGone('studio');
        f.controller.machineConnected('studio');
        f.asked.last.answer.complete({'ok': true});
        async.flushMicrotasks();
        expect(shown(), 1);
        f.asked.last.answer.complete(_list([_default]));
        async.flushMicrotasks();
        final before = f.lists.length;
        at(async, const Duration(seconds: 49));
        expect(f.lists, hasLength(before));
        at(async, const Duration(seconds: 1));
        expect(f.lists, hasLength(before + 1));
        f.asked.last.answer.complete(_list([_default, _work, _lab]));
        async.flushMicrotasks();
        expect(shown(), 3);
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('and whose line dropped before its list came is read a minute after it was asked for', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        at(async, const Duration(seconds: 3));
        f.controller.machineGone('studio');
        f.asked.single.answer.complete(const {'error': 'UNREACHABLE'});
        f.controller.machineConnected('studio');
        expect(f.lists, hasLength(1));
        at(async, connectEvery - const Duration(seconds: 3));
        expect(f.lists, hasLength(2));
        // Its window here only reconnected, with no word that it went: the list on its way is waited for.
        at(async, connectEvery);
        f.controller.machineConnected('studio');
        expect(f.lists, hasLength(2));
        f.asked.last.answer.complete(const {'error': 'UNREACHABLE'});
        async.flushMicrotasks();
        expect(f.lists, hasLength(3));
        // Answered, the minute counts all the same.
        f.asked.last.answer.complete(_list([_default]));
        async.flushMicrotasks();
        f.controller.machineGone('studio');
        f.controller.machineConnected('studio');
        expect(f.lists, hasLength(3));
        at(async, connectEvery);
        expect(f.lists, hasLength(4));
      });
    });

    test('and is back once its minute has passed shows its last list until the one asked for is read (#6324)', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(_list([_default, _work]));
        async.flushMicrotasks();
        int shown() =>
            f.controller.of('studio').expand((each) => each.accounts).length;
        f.controller.machineGone('studio');
        at(async, connectEvery);
        f.controller.machineConnected('studio');
        expect(f.lists, hasLength(2));
        expect(shown(), 2);
        f.asked.last.answer.complete(_list([_default]));
        async.flushMicrotasks();
        expect(shown(), 1);
        expect(f.controller.statusOf('studio'), AccountsStatus.read);
      });
    });

    test('and is back after its Harness had no accounts is read, as it may run another now (#6324)', () {
      fakeAsync((async) {
        final f = _Fixture();
        f.controller.addListener(() {});
        void back() {
          f.controller.machineGone('studio');
          at(async, connectEvery);
          f.controller.machineConnected('studio');
        }

        f.controller.machineConnected('studio');
        f.asked.single.answer.complete(_list([_default, _work]));
        async.flushMicrotasks();
        back();
        f.asked.last.answer.complete(const {'error': 'UNSUPPORTED'});
        async.flushMicrotasks();
        expect(f.controller.statusOf('studio'), AccountsStatus.unsupported);
        back();
        expect(f.lists, hasLength(3));
        f.asked.last.answer.complete(_list([_default]));
        async.flushMicrotasks();
        expect(f.controller.statusOf('studio'), AccountsStatus.read);
      });
    });

    test(
      'and is back once the person signed out has no list until it is read',
      () {
        fakeAsync((async) {
          final f = _Fixture();
          f.controller.addListener(() {});
          f.controller.machineConnected('studio');
          f.asked.single.answer.complete(_list([_default, _work]));
          async.flushMicrotasks();
          f.controller.machineGone('studio');
          f.controller.reset();
          f.controller.machineConnected('studio');
          expect(f.controller.of('studio'), isEmpty);
          expect(f.lists, hasLength(2));
        });
      },
    );
  });

  test('the app back in front reads this computer again while somebody looks, unless it just has', () {
    fakeAsync((time) {
      final f = _Fixture(computers: ['studio', 'book']);
      void back() {
        f.foreground.value = false;
        f.foreground.value = true;
        time.flushMicrotasks();
      }

      back();
      expect(f.asked, isEmpty);
      void look() {}
      f.controller.addListener(look);
      f.foreground.value = false;
      expect(f.asked, isEmpty);
      back();
      expect(f.asked.map((each) => each.machine), ['studio']);
      f.asked.single.answer.complete(_list([_default]));
      time.elapse(const Duration(minutes: 4));
      back();
      expect(f.asked, hasLength(1));
      time.elapse(const Duration(minutes: 1));
      back();
      expect(f.asked.map((each) => each.machine), ['studio', 'studio']);
      f.controller.removeListener(look);
      f.controller.machineConnected('studio');
      expect(f.asked, hasLength(2));
      // Nothing waits: no reading is on a timer.
      expect(time.pendingTimers, isEmpty);
    });
  });

  group('a rename', () {
    test(
      'shows at once on every computer that has the account, and stays',
      () async {
        final f = _Fixture(computers: ['studio', 'book']);
        final onDefault = _account('default', key: 'w', name: 'Work');
        await f.has('studio', [_default, _work, _lab]);
        await f.has(
          'book',
          [onDefault],
          notHere: [
            {
              'key': 'l',
              'number': 2,
              'name': 'Lab',
              'computers': ['studio'],
            },
          ],
        );
        // Read before the change, and answered after it.
        unawaited(f.controller.refresh('book'));
        final work = f.controller.rename('studio', f.account('work'), 'Office');
        final lab = f.controller.rename('studio', f.account('lab'), null);
        expect(f.asked[3].payload, {
          'engine': 'claude',
          'action': 'rename',
          'id': 'work',
          'name': 'Office',
        });
        expect(f.asked[4].payload, containsPair('name', null));
        expect(f.names(), [null, 'Office', null]);
        expect(f.names('book'), ['Office']);
        expect(f.claude('book').notHere.single.name, isNull);
        await f.answer(
          3,
          _list([
            _default,
            {..._work, 'name': 'Office'},
            _lab,
          ]),
        );
        expect(f.names(), [null, 'Office', null], reason: 'the second waits');
        await f.answer(
          4,
          _list([
            _default,
            {..._work, 'name': 'Office'},
            {..._lab, 'name': null},
          ]),
        );
        expect([await work, await lab], [null, null]);
        await f.answer(2, _list([onDefault]));
        expect(f.names('book'), ['Office']);
        // Once that computer has heard it, what it says later is the word, also another name.
        await f.has('book', [
          {...onDefault, 'name': 'Office'},
        ]);
        await f.has('book', [
          {...onDefault, 'name': 'Studio'},
        ]);
        expect(f.names('book'), ['Studio']);
        expect(f.names(), [null, 'Office', null]);
      },
    );

    test('is held over a computer that has not heard it, for a minute', () {
      fakeAsync((async) {
        final f = _Fixture(computers: ['studio', 'book']);
        void has(String machine, List<Object?> accounts) {
          unawaited(f.controller.refresh(machine));
          f.asked.last.answer.complete(_list(accounts));
          async.flushMicrotasks();
        }

        has('studio', [_default, _work]);
        has('book', [_default, _work]);
        unawaited(f.controller.rename('studio', f.account('work'), 'Office'));
        f.asked.last.answer.complete(
          _list([
            _default,
            {..._work, 'name': 'Office'},
          ]),
        );
        async.flushMicrotasks();
        // Asked after the change, and answered before the other computer told it.
        has('book', [_default, _work]);
        expect(f.names('book'), [null, 'Office']);
        expect(f.names(), [null, 'Office']);
        // Renamed on that one now: its own word, over the one it has not heard.
        final book = f.claude('book').accounts.last;
        unawaited(f.controller.rename('book', book, 'Studio'));
        f.asked.last.answer.complete(
          _list([
            _default,
            {..._work, 'name': 'Studio'},
          ]),
        );
        async.flushMicrotasks();
        expect(f.names('book'), [null, 'Studio']);
        expect(f.names(), [null, 'Studio']);
        // It never heard that one, so after a minute what it says is so.
        async.elapse(const Duration(minutes: 1));
        expect(f.names(), [null, 'Studio']);
        has('studio', [_default, _work]);
        expect(f.names(), [null, 'Work']);
      });
    });

    test('shows on a computer where the account is signed in elsewhere only, and goes back when refused', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      await f.has('studio', [_default, _work]);
      await f.has(
        'book',
        [_default],
        notHere: [
          {
            'key': 'w',
            'name': 'Work',
            'computers': ['studio'],
          },
        ],
      );
      bool paused() => f.claude('book').notHere.single.paused;
      expect(paused(), isFalse);
      final pause = f.controller.pause('studio', f.account('work'), true);
      expect(paused(), isTrue);
      await f.answer(2, {'error': 'INVALID'});
      expect(await pause, isNotNull);
      expect(paused(), isFalse);
    });

    test('refused goes back, and says so', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      await f.has('studio', [_default, _work]);
      await f.has('book', [_default, _work]);
      final renamed = f.controller.rename(
        'studio',
        f.account('work'),
        'Office',
      );
      expect(f.names('book'), [null, 'Office']);
      await f.answer(2, {'error': 'SERVICE_UNAVAILABLE'});
      expect(await renamed, isNotNull);
      expect(f.names(), [null, 'Work']);
      expect(f.names('book'), [null, 'Work']);
    });

    test('of an account nobody signed in to is that folder\'s alone', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      final fresh = _account('fresh', number: 3, state: 'out');
      await f.has('studio', [_default, fresh]);
      await f.has('book', [_default, _account('other', state: 'out')]);
      unawaited(f.controller.rename('studio', f.account('fresh'), 'New'));
      expect(f.names(), [null, 'New']);
      expect(f.names('book'), [null, null]);
    });
  });

  group('a Pause', () {
    test(
      'shows on every computer that has the account until each says it',
      () async {
        final f = _Fixture(computers: ['studio', 'book']);
        final onDefault = _account('default', key: 'w', name: 'Work');
        await f.has('studio', [_default, _work, _lab]);
        await f.has('book', [onDefault]);
        List<bool> paused([String machine = 'studio']) => [
          for (final account in f.claude(machine).accounts) account.paused,
        ];
        // Read before the change, and answered after it.
        unawaited(f.controller.refresh('book'));
        final pause = f.controller.pause('studio', f.account('work'), true);
        expect(f.asked[3].payload, {
          'engine': 'claude',
          'action': 'pause',
          'id': 'work',
          'paused': true,
        });
        expect(paused(), [false, true, false]);
        expect(paused('book'), [true]);
        await f.answer(
          3,
          _list([
            _default,
            {..._work, 'paused': true},
            _lab,
          ]),
        );
        expect(await pause, isNull);
        expect(paused(), [false, true, false]);
        await f.answer(2, _list([onDefault]));
        expect(paused('book'), [true]);
        // Asked after it, but that computer has not heard it yet.
        await f.has('book', [onDefault]);
        expect(paused('book'), [true]);
        // Once it has, what it says later is the word: a Resume made there too.
        await f.has('book', [
          {...onDefault, 'paused': true},
        ]);
        expect(paused('book'), [true]);
        await f.has('book', [onDefault]);
        expect(paused('book'), [false]);
        expect(f.controller.changesWaiting, 0);
      },
    );

    test('refused goes back, and says so', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      await f.has('studio', [_default, _work]);
      await f.has('book', [_default, _work]);
      final pause = f.controller.pause('studio', f.account('work'), true);
      expect(f.claude('book').accounts.last.paused, isTrue);
      await f.answer(2, {'error': 'INVALID'});
      expect(await pause, isNotNull);
      expect(f.account('work').paused, isFalse);
      expect(f.claude('book').accounts.last.paused, isFalse);
    });

    test('a computer that knows no Pause says to update it', () async {
      final f = _Fixture();
      await f.has('studio', [_default, _work]);
      final pause = f.controller.pause('studio', f.account('work'), true);
      // An older Harness takes no `pause` action.
      await f.answer(1, {'error': 'INVALID_REQUEST'});
      expect(await pause, 'Update Harness on studio.');
      expect(f.account('work').paused, isFalse);
    });
  });

  group('an order', () {
    test('is held over a computer that has not heard it', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      await f.has('studio', [_default, _work, _lab]);
      await f.has('book', [_default, _work, _lab]);
      unawaited(
        f.controller.order('studio', AccountEngine.claude, ['lab', 'work']),
      );
      await f.answer(2, _list([_default, _lab, _work]));
      await f.has('book', [_default, _work, _lab]);
      expect(f.ids('book'), ['default', 'lab', 'work']);
      // Dragged back on that one: the newer order is everywhere's.
      unawaited(
        f.controller.order('book', AccountEngine.claude, ['work', 'lab']),
      );
      await f.answer(4, _list([_default, _work, _lab]));
      expect(f.ids('book'), ['default', 'work', 'lab']);
      expect(f.ids(), ['default', 'work', 'lab']);
    });

    test('shows at once, also on the other computers, where what this one lacks keeps its place', () async {
      final f = _Fixture(computers: ['studio', 'book']);
      final own = _account('own', key: 'o', number: 9, name: 'Own');
      await f.has('studio', [_default, _work, _lab]);
      await f.has('book', [_default, _work, own, _lab]);
      final ordered = f.controller.order('studio', AccountEngine.claude, [
        'lab',
        'work',
      ]);
      expect(f.asked.last.payload, {
        'engine': 'claude',
        'action': 'order',
        'ids': ['lab', 'work'],
      });
      expect(f.ids(), ['default', 'lab', 'work']);
      expect(f.ids('book'), ['default', 'lab', 'own', 'work']);
      await f.answer(2, _list([_default, _lab, _work]));
      expect(await ordered, isNull);
      expect(f.ids(), ['default', 'lab', 'work']);
      expect(f.ids('book'), ['default', 'lab', 'own', 'work']);
    });

    test(
      'refused goes back, and an account that is gone has the list read again',
      () async {
        final f = _Fixture();
        await f.has('studio', [_default, _work, _lab]);
        final ordered = f.controller.order('studio', AccountEngine.claude, [
          'lab',
          'work',
        ]);
        await f.answer(1, {'error': 'NOT_FOUND'});
        expect(await ordered, isNotNull);
        expect(f.ids(), ['default', 'work', 'lab']);
        expect(f.asked.last.type, 'accounts_list');
        await f.answer(2, _list([_default, _work]));
        expect(f.ids(), ['default', 'work']);
      },
    );
  });

  test('the account for new agents and the same-account line are the machine\'s to change', () async {
    final f = _Fixture();
    await f.has('studio', [_default, _work]);
    final used = f.controller.use('studio', f.account('work'));
    expect(f.asked.last.payload, {
      'engine': 'claude',
      'action': 'use',
      'id': 'work',
    });
    await f.answer(
      1,
      _list([
        {..._default, 'inUse': false},
        {..._work, 'inUse': true},
      ]),
    );
    expect(await used, isNull);
    expect(f.claude().accounts.map((each) => each.inUse), [false, true]);
    final dismissed = f.controller.dismiss('studio', AccountEngine.claude);
    expect(f.asked.last.payload, {'engine': 'claude', 'action': 'dismiss'});
    await f.answer(2, _list([_default, _work]));
    expect(await dismissed, isNull);
  });

  test(
    'a pick for new agents shows at once, and goes back when it is refused',
    () async {
      final f = _Fixture(computers: ['studio', 'book']);
      await f.has('studio', [_default, _work, _lab]);
      await f.has('book', [_default, _work, _lab]);
      String? inUse([String machine = 'studio']) =>
          f.claude(machine).accounts.where((each) => each.inUse).single.id;
      final work = f.controller.use('studio', f.account('work'));
      expect((inUse(), f.claude().newAgents), ('work', 'work'));
      // It is picked for each computer.
      expect(
        (inUse('book'), f.claude('book').newAgents),
        ('default', 'default'),
      );
      // Another pick before the first is answered is the one that stays.
      final lab = f.controller.use('studio', f.account('lab'));
      expect(inUse(), 'lab');
      await f.answer(2, {'error': 'INTERNAL'});
      expect(await work, "Couldn't save that. Try again.");
      expect(inUse(), 'lab');
      await f.answer(3, {'error': 'INTERNAL'});
      expect(await lab, "Couldn't save that. Try again.");
      expect((inUse(), f.claude().newAgents), ('default', 'default'));
    },
  );

  group('an account added', () {
    Map<String, dynamic> made(String id) => {
      'account': {
        'id': id,
        'engine': 'claude',
        'home': '/made/up',
        'key': null,
      },
    };

    test(
      'is one however often its answer is late, and the list is read again',
      () {
        fakeAsync((async) {
          final f = _Fixture();
          ({String? id, String? error})? added;
          f.controller
              .add('studio', AccountEngine.claude)
              .then((answer) => added = answer);
          final id = f.asked.single.payload['creationId'];
          expect(id, isA<String>().having((id) => id, 'id', isNotEmpty));
          expect(f.asked.single.payload, {
            'engine': 'claude',
            'creationId': id,
          });
          f.asked[0].answer.complete({'error': 'SERVICE_UNAVAILABLE'});
          async.elapse(const Duration(seconds: 10));
          expect(f.asked, hasLength(2));
          expect(f.asked[1].payload['creationId'], id);
          f.asked[1].answer.complete(made('new'));
          async.flushMicrotasks();
          expect(added, (id: 'new', error: null));
          expect(f.asked.last.type, 'accounts_list');
          // The next one is another.
          f.controller.add('studio', AccountEngine.claude);
          expect(f.asked.last.payload['creationId'], isNot(id));
        });
      },
    );

    test('is asked for so many times only, and once more by the person is the same one', () {
      fakeAsync((async) {
        final f = _Fixture();
        ({String? id, String? error})? added;
        void add() => f.controller
            .add('studio', AccountEngine.claude)
            .then((answer) => added = answer);
        add();
        for (var i = 0; i < f.asked.length; i++) {
          f.asked[i].answer.complete({'error': 'SERVICE_UNAVAILABLE'});
          async.elapse(const Duration(minutes: 1));
        }
        expect(f.asked, hasLength(4));
        expect(added?.id, isNull);
        expect(added?.error, isNotNull);
        add();
        expect(f.asked.map((each) => each.payload['creationId']).toSet(), {
          f.asked.first.payload['creationId'],
        });
      });
    });
  });

  group('an account removed', () {
    test('is gone at once, also from a list asked for before', () async {
      final f = _Fixture();
      await f.has('studio', [_default, _work, _lab]);
      unawaited(f.controller.refresh('studio', id: 'lab'));
      final removed = f.controller.remove('studio', f.account('work'));
      expect(f.asked.last.type, 'accounts_remove');
      expect(f.asked.last.payload, {'id': 'work'});
      await f.answer(2, {'ok': true});
      expect(await removed, isNull);
      expect(f.ids(), ['default', 'lab']);
      await f.answer(1, _list([_default, _work, _lab]));
      expect(f.ids(), ['default', 'lab']);
      expect(f.asked.last.type, 'accounts_list');
      await f.answer(3, _list([_default, _lab]));
      expect(f.ids(), ['default', 'lab']);
    });

    test('that was in use leaves System default in use', () async {
      final f = _Fixture();
      await f.has('studio', [
        {..._default, 'inUse': false},
        {..._work, 'inUse': true},
        _lab,
      ]);
      unawaited(f.controller.remove('studio', f.account('work')));
      await f.answer(1, {'ok': true});
      expect(
        f.claude().accounts.where((each) => each.inUse).map((each) => each.id),
        ['default'],
      );
      expect(f.claude().newAgents, 'default');
      // Another one leaves it as it is.
      await f.answer(
        2,
        _list([
          {..._default, 'inUse': false},
          {..._work, 'inUse': true},
          _lab,
        ]),
      );
      unawaited(f.controller.remove('studio', f.account('lab')));
      await f.answer(3, {'ok': true});
      expect(f.account('work').inUse, isTrue);
      expect(f.account('default').inUse, isFalse);
    });

    test('that was gone already is gone; one refused stays', () async {
      final f = _Fixture();
      await f.has('studio', [_default, _work, _lab]);
      final gone = f.controller.remove('studio', f.account('work'));
      await f.answer(1, {'error': 'NOT_FOUND'});
      expect(await gone, isNull);
      expect(f.ids(), ['default', 'lab']);
      final used = f.controller.remove('studio', f.account('lab'));
      await f.answer(f.asked.length - 1, {
        'error': 'IN_USE',
        'agents': ['a1'],
      });
      expect(await used, isNotNull);
      expect(f.ids(), ['default', 'lab']);
    });
  });

  test('a change that got no answer has the list read afresh', () async {
    for (final (change, done)
        in <(Future<Object?> Function(_Fixture, EngineAccount), List<Object?>)>[
          (
            (f, work) => f.controller.use('studio', work),
            [
              {..._default, 'inUse': false},
              {..._work, 'inUse': true},
            ],
          ),
          ((f, work) => f.controller.remove('studio', work), [_default]),
          (
            (f, _) => f.controller.add('studio', AccountEngine.claude),
            [_default, _work, _lab],
          ),
        ]) {
      final f = _Fixture();
      await f.has('studio', [_default, _work]);
      final work = f.account('work'), asked = change(f, work);
      await f.answer(1, {'error': 'UNREACHABLE'});
      await asked;
      expect(f.ids(), ['default', 'work']);
      expect(f.account('default').inUse, isTrue);
      // The computer had done it.
      expect(f.lists, hasLength(2));
      await f.answer(2, _list(done));
      expect(f.ids(), [for (final each in done) (each as Map)['id']]);
      expect(f.account('default').inUse, (done.first as Map)['inUse']);
      // One that was never sent has nothing to read.
      f.online['studio'] = false;
      await change(f, work);
      expect(f.lists, hasLength(2));
    }
  });

  test('a computer with an older Harness keeps no change waiting', () async {
    final f = _Fixture(computers: ['studio', 'old']);
    await f.has('studio', [_default, _work]);
    unawaited(f.controller.refresh('old'));
    await f.answer(1, {'error': 'UNSUPPORTED'});
    unawaited(f.controller.rename('studio', f.account('work'), 'Office'));
    expect(f.controller.changesWaiting, 1);
    await f.answer(
      2,
      _list([
        _default,
        {..._work, 'name': 'Office'},
      ]),
    );
    expect(f.controller.changesWaiting, 0);
  });

  test('a sign-in left finishing ends with its computer and its person', () {
    fakeAsync((async) {
      for (final (ends, left) in <(void Function(_Fixture), bool)>[
        ((f) => f.controller.machineGone('studio'), true),
        ((f) => f.controller.reset(), true),
        ((f) => f.controller.dispose(), true),
        ((f) => f.controller.reset(), false),
      ]) {
        final f = _Fixture();
        final signIn = f.controller.signIn(
          'studio',
          AccountEngine.claude,
          'work',
        );
        unawaited(signIn.start());
        void answer() {
          f.asked.last.answer.complete({'state': 'checking'});
          async.flushMicrotasks();
        }

        answer();
        if (left) {
          signIn.dispose();
          async.elapse(AccountSignIn.lookEvery);
          expect(f.asked.last.payload.keys, {'operationId', 'account'});
          answer();
          ends(f);
        } else {
          ends(f);
          signIn.dispose();
        }
        final before = f.asked.length;
        async.elapse(AccountSignIn.lasts);
        expect(f.asked, hasLength(before));
        expect(f.lists, isEmpty);
        expect(async.pendingTimers, isEmpty);
      }
    });
  });

  group('usageOf', () {
    test('takes a reading from after now as one of now', () async {
      var now = _now;
      await withClock(
        Clock(() => DateTime.fromMillisecondsSinceEpoch(now)),
        () async {
          final f = _Fixture(computers: ['studio', 'book']);
          Map<String, dynamic> read(int used, int at) => _account(
            'work',
            key: 'w',
            usage: [_window(used, at: at)],
          );
          double used() => f.controller
              .usageOf(f.claude('book').accounts[1])!
              .windows
              .single
              .usedPercent;
          // Its clock is 2 hours ahead.
          await f.has('book', [_default, read(12, _now + 2 * _hour)]);
          expect(used(), 12);
          now += 5 * _minute;
          await f.has('studio', [_default, read(90, now - _minute)]);
          expect(used(), 90);
        },
      );
    });

    test(
      'is the account\'s newest reading, whichever computer took it',
      () async {
        final f = _Fixture(computers: ['studio', 'book']);
        await f.has('studio', [
          _default,
          _account(
            'work',
            key: 'w',
            usage: [
              _window(20, at: _now - 60 * _minute),
              _window(50, window: 'seven_day', at: _now),
            ],
          ),
        ]);
        await f.has('book', [
          _account(
            'default',
            key: 'w',
            usage: [
              _window(70, at: _now - _minute),
              _window(10, window: 'seven_day', at: _now - _minute),
            ],
          ),
        ]);
        for (final account in [
          f.claude().accounts[1],
          f.claude('book').accounts.first,
        ]) {
          expect(
            f.controller
                .usageOf(account)!
                .windows
                .map((each) => each.usedPercent),
            [70, 50],
          );
        }
      },
    );

    test('of two with no key is each its own, and of none is none', () async {
      final f = _Fixture();
      await f.has('studio', [
        _default,
        _account('one', usage: [_window(20)]),
        _account('two', usage: [_window(70)]),
      ]);
      expect(
        [
          for (final account in f.claude().accounts)
            f.controller.usageOf(account)?.windows.single.usedPercent,
        ],
        [null, 20, 70],
      );
    });
  });

  group('a usage report', () {
    Map<String, dynamic> report(
      num used, {
      Object? account = 'w',
      int at = _now + _minute,
      Object? windows,
    }) => {
      'providers': [
        {
          'provider': 'claude',
          'account': account,
          'outcome': 'answered',
          'windows': windows ?? [_window(used, at: at)],
        },
      ],
    };
    double? used(_Fixture f) =>
        f.controller.usageOf(f.account('work'))?.windows.single.usedPercent;

    test('taken after a turn is its account\'s newest reading', () async {
      final f = _Fixture();
      await f.has('studio', [
        _default,
        _account('work', key: 'w', usage: [_window(20)]),
      ]);
      var told = 0;
      f.controller.addListener(() => told++);
      f.controller.usageRead('studio', report(30));
      expect((used(f), told), (30, 1));
      // One from before it, of somebody else, or that can't be read says nothing.
      f.controller.usageRead('studio', report(10, at: _now - _minute));
      f.controller.usageRead('studio', report(90, account: 'another'));
      for (final odd in <Object?>[
        null,
        7,
        'text',
        <Object?>[null],
        {},
      ]) {
        f.controller.usageRead('studio', report(0, windows: odd));
        f.controller.usageRead('studio', report(0, account: odd));
        f.controller.usageRead('studio', {'providers': odd});
      }
      expect(used(f), 30);
      f.controller.machineGone('studio');
      await f.has('studio', [_default, _work]);
      expect(used(f), isNull);
    });
  });

  test('a window whose reset has passed says nothing of now; the week is the figure, else a plan\'s only window', () {
    AccountUsage usage(List<Object?> windows) =>
        EngineAccounts.listFrom(_list([_account('work', usage: windows)]))!
            .single
            .accounts
            .single
            .usage!;
    final now = DateTime.fromMillisecondsSinceEpoch(_now);
    double? shown(List<Object?> windows) =>
        usage(windows).shown(now)?.usedPercent;
    expect(shown([_window(4), _window(61, window: 'seven_day')]), 61);
    // The week, however full the 5-hour window is (#6267); and once the week is over, nothing in its place.
    expect(shown([_window(90), _window(8, window: 'seven_day')]), 8);
    expect(
      shown([_window(9), _window(8, window: 'seven_day', resetsAt: _now - 1)]),
      isNull,
    );
    expect(
      shown([
        _window(90, resetsAt: _now - 1),
        _window(61, window: 'seven_day'),
      ]),
      61,
    );
    expect(shown([_window(90, resetsAt: _now)]), isNull);
    // However long ago it was read; with no reset named, an hour.
    expect(shown([_window(90, at: _now - 4 * _hour)]), 90);
    for (final window in ['five_hour', 'seven_day']) {
      double? ago(int minutes) => shown([
        _window(
          90,
          window: window,
          resetsAt: null,
          at: _now - minutes * _minute,
        ),
      ]);
      expect((ago(0), ago(59), ago(60)), (90, 90, null));
    }
    // One model's week leaves the account its others.
    expect(shown([_window(90, window: 'model', model: 'Opus')]), isNull);
  });

  test('a computer that went off, and a person who signed out, leave nothing behind', () async {
    final f = _Fixture(computers: ['studio', 'book']);
    await f.has('studio', [_default, _work]);
    await f.has('book', [_default, _work]);
    unawaited(f.controller.refresh('book'));
    f.controller.machineGone('book');
    expect(f.controller.of('book'), isEmpty);
    await f.answer(2, _list([_default, _work]));
    expect(f.controller.of('book'), isEmpty);
    final renamed = f.controller.rename('studio', f.account('work'), 'Office');
    f.controller.reset();
    expect(f.controller.of('studio'), isEmpty);
    await f.answer(3, _list([_default, _work]));
    expect(await renamed, isNotNull);
    expect(f.controller.of('studio'), isEmpty);
  });

  test('an answer after it is disposed is nothing', () async {
    final f = _Fixture();
    unawaited(f.controller.refresh('studio'));
    f.controller.dispose();
    await f.answer(0, _list([_default]));
  });

  group('in the app', () {
    test(
      'only the person\'s own linked computers are asked, this one first',
      () async {
        final f = _AppFixture();
        addTearDown(f.app.dispose);
        f.add('book');
        f.add('studio', here: true);
        f.add('theirs', shared: true);
        f.add('granted', sharedMachine: true);
        f.add('team', team: true);
        f.add('unlinked', linked: false);
        final accounts = f.app.accounts;
        expect(accounts.computers.map((each) => (each.id, each.here)), [
          ('studio', true),
          ('book', false),
        ]);
        await accounts.refreshAll();
        expect(f.asked, ['studio accounts_list', 'book accounts_list']);
        expect(accounts.of('book').single.accounts.single.id, 'default');
        f.refused = 'UNSUPPORTED';
        await accounts.refresh('book');
        expect(accounts.statusOf('book'), AccountsStatus.unsupported);
      },
    );

    test('a turn that ended reads the added account in use, with the usage that is read then', () async {
      final f = _AppFixture();
      addTearDown(f.app.dispose);
      f.add('studio', here: true);
      f.list = [
        {..._default, 'inUse': false},
        {..._work, 'inUse': true},
      ];
      final accounts = f.app.accounts;
      await accounts.refreshAll();
      f.asked.clear();
      // Read for another reason, as by the timer of the Models menu: nothing more is asked.
      await f.app.readMachineUsage('studio');
      expect(f.asked, ['studio usage_read']);
      await f.turnEnded('studio');
      await f.app.readMachineUsage('studio');
      await pumpEventQueue();
      expect(f.asked.skip(1), [
        'studio usage_read',
        'studio usage_read claude work',
      ]);
      expect(
        accounts
            .usageOf(accounts.of('studio').single.accounts.last)!
            .windows
            .single
            .usedPercent,
        44,
      );
      // System default's own is in the plain answer.
      f.list = [_default, _work];
      await accounts.refreshAll();
      f.asked.clear();
      await f.turnEnded('studio');
      await f.app.readMachineUsage('studio');
      await pumpEventQueue();
      expect(f.asked, ['studio usage_read']);
    });

    test(
      'the read of every 45 minutes asks for the added account in use too',
      () {
        fakeAsync((async) {
          final f = _AppFixture();
          f.add('studio', here: true);
          f.list = [
            {..._default, 'inUse': false},
            {..._work, 'inUse': true},
          ];
          unawaited(f.app.accounts.refreshAll());
          async.flushMicrotasks();
          List<String> read() {
            f.asked.clear();
            unawaited(f.app.readMachineUsage('studio'));
            async.flushMicrotasks();
            return [...f.asked];
          }

          const plain = 'studio usage_read';
          const both = [plain, '$plain claude work'];
          async.elapse(ModelsMenuController.safetyNet);
          expect(read(), both);
          // It was asked for just now.
          expect(read(), [plain]);
          // However the reads fall, no reading of it gets to the age at which it is not shown.
          var asked = Duration.zero, passed = Duration.zero;
          for (final wait in const [
            Duration(minutes: 14),
            ModelsMenuController.safetyNet,
            Duration(minutes: 16),
            ModelsMenuController.safetyNet,
          ]) {
            async.elapse(wait);
            passed += wait;
            if (read().length == 1) continue;
            expect(passed - asked, lessThan(ModelsMenuController.maxAge));
            asked = passed;
          }
          expect(asked, passed);
          f.app.dispose();
        });
      },
    );

    test('one that goes off loses its accounts, and is read when it is back while somebody looks', () async {
      final f = _AppFixture();
      addTearDown(f.app.dispose);
      f.add('book');
      final accounts = f.app.accounts;
      await accounts.refreshAll();
      f.app.connectionStatusForTest('book', ConnectionStatus.disconnected);
      await pumpEventQueue();
      expect(accounts.of('book'), isEmpty);
      expect(accounts.statusOf('book'), AccountsStatus.away);
      accounts.addListener(() {});
      f.app.connectionStatusForTest('book', ConnectionStatus.connected);
      await pumpEventQueue();
      expect(f.asked, hasLength(2));
      expect(accounts.statusOf('book'), AccountsStatus.read);
    });

    test('one whose Harness restarts within the minute has its accounts again at once, unless it was deleted', () async {
      final f = _AppFixture();
      addTearDown(f.app.dispose);
      f.add('book');
      final accounts = f.app.accounts..addListener(() {});
      // As the backend says it, over a socket that stays.
      Future<void> says({required bool online}) =>
          f.app.handleEventForTest('book', {
            'type': 'node_status',
            'payload': {'online': online},
          });
      f.app.connectionStatusForTest('book', ConnectionStatus.connected);
      await pumpEventQueue();
      expect(accounts.of('book'), isNotEmpty);
      await says(online: false);
      expect(accounts.of('book'), isEmpty);
      expect(accounts.statusOf('book'), AccountsStatus.away);
      await says(online: true);
      expect(accounts.of('book'), isNotEmpty);
      expect(f.asked, hasLength(1));
      // This app's own socket dropping says nothing of the computer.
      f.app.connectionStatusForTest('book', ConnectionStatus.reconnecting);
      expect(accounts.of('book'), isNotEmpty);
      expect(await f.app.deleteMachine('book'), isNull);
      expect(accounts.of('book'), isEmpty);
      f.add('book');
      f.app.connectionStatusForTest('book', ConnectionStatus.connected);
      expect(accounts.of('book'), isEmpty);
    });
  });
}

class _AppFixture {
  _AppFixture() {
    app =
        AppNotifier(
            config: AppConfig.dev,
            authSession: AuthSession(),
            configStore: null,
            connectionForTest: (id) => _Daemon(id, this),
          )
          ..api = _Api()
          ..status = AppStatus.authenticated;
  }

  late final AppNotifier app;
  final asked = <String>[];
  String? refused;
  List<Object?> list = [_default];

  Future<void> turnEnded(String id) => app.handleEventForTest(id, const {
    'type': 'turn_ended',
    'payload': {'agentId': 'a1'},
  });

  void add(
    String id, {
    bool here = false,
    bool shared = false,
    bool sharedMachine = false,
    bool team = false,
    bool linked = true,
  }) {
    final machine = Machine(
      machineId: id,
      name: 'Box $id',
      authMode: MachineAuthMode.remote,
      status: 'online',
      isShared: shared,
      machineShare: sharedMachine
          ? const MachineShare(
              ownerName: 'Grace',
              ownerEmail: 'grace@example.invalid',
              via: 'email',
              added: true,
            )
          : null,
      sessionKind: team ? 'team' : null,
    );
    app.machines.add(machine);
    app.machineStates[id] = MachineState(machine)
      ..nodeOnline = true
      ..needsLink = !linked
      ..localOnly = here
      ..connectionStatus = ConnectionStatus.connected;
  }
}

class _Api extends ApiClient {
  _Api() : super(config: AppConfig.dev, session: AuthSession());

  @override
  Future<void> deleteMachine({required String machineId}) async {}
}

class _Daemon extends WsConn {
  _Daemon(this.id, this.fixture)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final String id;
  final _AppFixture fixture;

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'usage_read') {
      final profile = payload['profile'];
      fixture.asked.add(
        [
          id,
          type,
          if (profile is Map) ...[profile['engine'], profile['id']],
        ].join(' '),
      );
      return {
        'providers': [
          if (profile != null)
            {
              'provider': 'claude',
              'account': 'w',
              'outcome': 'answered',
              'windows': [_window(44)],
            },
        ],
      };
    }
    if (!type.startsWith('accounts_')) return const {'agents': []};
    fixture.asked.add('$id $type');
    if (fixture.refused case final code?) {
      throw WsRequestFailure(responseType: '${type}_result', code: code);
    }
    return _list(fixture.list);
  }
}
