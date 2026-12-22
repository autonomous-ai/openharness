/// The accounts of the person's computers as the phone keeps them while their page is open (#5661): when it asks, and what
/// a change shows until every computer has said it itself.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';

import 'accounts_list_fixture.dart';

final _now = DateTime(2026, 12, 20, 12);

DateTime _ago(Duration time) => _now.subtract(time);
DateTime _in(Duration time) => _now.add(time);

/// Two computers, `m` and `n`, that answer when the test says so.
class _Fixture {
  _Fixture() {
    controller = AccountsController(
      ask: (machine, type, payload) {
        final answer = Completer<Json>();
        asked.add((
          machine: machine,
          type: type,
          payload: payload,
          answer: answer,
        ));
        return answer.future;
      },
      canAsk: (machine) => !away.contains(machine),
      nameOf: (machine) => machine,
      computers: () => computers,
      now: () => now,
    );
    addTearDown(controller.dispose);
  }

  final asked =
      <({String machine, String type, Json payload, Completer<Json> answer})>[];
  final computers = ['m', 'n'];
  final away = <String>{};
  DateTime now = _now;
  late final AccountsController controller;

  Iterable<
    ({String machine, String type, Json payload, Completer<Json> answer})
  >
  waiting(String machine, [String type = 'accounts_list']) => asked.where(
    (each) =>
        each.machine == machine &&
        each.type == type &&
        !each.answer.isCompleted,
  );

  int reads(String machine) => asked
      .where((each) => each.machine == machine && each.type == 'accounts_list')
      .length;

  /// The question of [type] that [machine] got first, answered.
  Future<void> answer(
    String machine,
    Json reply, {
    String type = 'accounts_list',
  }) async {
    waiting(machine, type).first.answer.complete(reply);
    await pumpEventQueue();
  }

  Future<void> answerUpdate(Json reply) =>
      answer('m', reply, type: 'accounts_update');

  /// Open, and both computers have said [list].
  Future<void> open([Json? list]) async {
    controller.open();
    await answer('m', list ?? _list());
    await answer('n', list ?? _list());
  }

  EngineAccounts claude(String machine) => controller
      .of(machine)
      .singleWhere((each) => each.engine == AccountEngine.claude);

  List<String> titles(String machine) => [
    for (final each in claude(machine).accounts) accountTitle(each),
  ];

  EngineAccount account(String id, [String machine = 'm']) =>
      claude(machine).accounts.singleWhere((each) => each.id == id);
}

/// Claude Code's accounts, [names] by their keys in the order they stand.
Json _list({
  Map<String, String?> names = const {'a': 'Work', 'b': 'Personal', 'c': null},
  String newAgents = 'system',
}) => FakeAccounts(
  {
    'claude': [
      accountJson('system'),
      for (final MapEntry(key: key, value: name) in names.entries)
        accountJson(
          key,
          number: const {'a': 1, 'b': 2, 'c': 3}[key],
          name: name,
        ),
    ],
  },
  newAgents: {'claude': newAgents},
).list;

const _titles = ['System default', 'Work', 'Personal', 'Account 3'];

void main() {
  group('a list', () {
    test('is read of each computer as its page opens, and kept', () async {
      final f = _Fixture();
      expect(f.controller.statusOf('m'), AccountsStatus.reading);
      expect(f.asked, isEmpty, reason: 'nothing before the page is open');
      f.controller.open();
      expect([for (final each in f.asked) each.machine], ['m', 'n']);
      expect(f.asked.first.type, 'accounts_list');
      expect(f.asked.first.payload, isEmpty);
      await f.answer('m', _list());
      expect(f.titles('m'), _titles);
      expect(f.controller.statusOf('m'), AccountsStatus.read);
      expect(f.controller.statusOf('n'), AccountsStatus.reading);
    });

    test('is read one at a time of a computer, and by a pull again', () async {
      final f = _Fixture();
      f.controller.open();
      f.controller.open();
      var pulled = false;
      unawaited(f.controller.refresh().then((_) => pulled = true));
      expect((f.reads('m'), f.reads('n')), (1, 1));
      await f.answer('m', _list());
      expect(pulled, isFalse);
      await f.answer('n', _list());
      expect(pulled, isTrue);

      unawaited(f.controller.refresh());
      expect((f.reads('m'), f.reads('n')), (2, 2));
      expect(f.asked.last.payload, isEmpty);
    });

    test('is read again as its computer reconnects while the page is open, '
        'and never once it is closed', () async {
      final f = _Fixture();
      f.controller.machineConnected('m');
      expect(f.asked, isEmpty);
      f.controller.open();
      // The question went with the line that it was asked on.
      f.controller.machineConnected('m');
      expect((f.reads('m'), f.reads('n')), (2, 1));
      await f.answer('m', _list(names: {'a': 'Old'}));
      expect(f.controller.of('m'), isEmpty);
      await f.answer('m', _list());
      expect(f.titles('m'), _titles);

      f.controller.close();
      f.controller.machineConnected('m');
      await f.controller.refresh();
      expect((f.reads('m'), f.reads('n')), (2, 1));
    });

    test('is not asked of a computer that is away, which is read once it '
        'connects', () async {
      final f = _Fixture()..away.add('m');
      f.controller.open();
      expect((f.reads('m'), f.reads('n')), (0, 1));
      f.away.clear();
      f.controller.machineConnected('m');
      expect(f.reads('m'), 1);
    });

    test('of a Harness with no accounts asks for an update, until it connects '
        'again', () async {
      final f = _Fixture();
      f.controller.open();
      await f.answer('m', const {'error': 'UNSUPPORTED'});
      expect(f.controller.statusOf('m'), AccountsStatus.unsupported);
      f.controller.machineConnected('m');
      expect(f.controller.statusOf('m'), AccountsStatus.reading);
      await f.answer('m', _list());
      expect(f.controller.statusOf('m'), AccountsStatus.read);
    });

    test(
      'of a Harness that asks for a sealed line is from before accounts too, '
      'once it says so twice',
      () async {
        final f = _Fixture();
        f.controller.open();
        await f.answer('m', const {'error': 'E2EE_REQUIRED'});
        expect(f.controller.statusOf('m'), AccountsStatus.reading);
        await f.answer('m', const {'error': 'E2EE_REQUIRED'});
        expect(f.controller.statusOf('m'), AccountsStatus.unsupported);
        // A line that changed under the question.
        await f.answer('n', const {'error': 'E2EE_REQUIRED'});
        await f.answer('n', _list());
        expect(f.titles('n'), _titles);
      },
    );

    test('whose service is late is not asked for again of a computer that went '
        'away meanwhile', () {
      fakeAsync((time) {
        final f = _Fixture();
        f.controller.open();
        f.waiting('m').first.answer.complete(const {
          'error': 'SERVICE_UNAVAILABLE',
        });
        time.flushMicrotasks();
        f.away.add('m');
        time.elapse(const Duration(minutes: 1));
        expect(f.reads('m'), 1);
        f.away.clear();
        f.controller.machineConnected('m');
        expect(f.reads('m'), 2);
      });
    });

    test('is read for a form too, of its own computer alone, until that is '
        'left', () async {
      final f = _Fixture();
      final form = Object();
      f.controller.openFor(form, 'n');
      expect((f.reads('m'), f.reads('n')), (0, 1));
      const ({EngineAccount? account}) unknown = (account: null);
      expect(f.controller.startsOn('n', 'claude'), unknown);
      await f.answer('n', _list(newAgents: 'a'));
      expect(f.controller.startsOn('n', 'claude')?.account?.name, 'Work');
      // None of it in the list.
      expect(f.controller.startsOn('n', 'codex'), unknown);
      expect(f.controller.startsOn('n', 'opencode'), isNull);
      expect(f.controller.startsOn('x', 'claude'), isNull);

      f.controller.machineConnected('n');
      f.controller.machineConnected('m');
      expect((f.reads('m'), f.reads('n')), (0, 2));
      // Another may be in use by now.
      expect(f.controller.startsOn('n', 'claude'), unknown);
      await f.answer('n', const {'error': 'INTERNAL'});
      expect(f.controller.startsOn('n', 'claude'), unknown);
      unawaited(f.controller.openFor(form, 'n'));
      var heard = unknown;
      f.controller.addListener(
        () => heard = f.controller.startsOn('n', 'claude') ?? unknown,
      );
      await f.answer('n', _list(newAgents: 'b'));
      expect(heard.account?.name, 'Personal');
      f.controller.machineConnected('n');
      await f.answer('n', const {'error': 'UNSUPPORTED'});
      expect(f.controller.startsOn('n', 'claude'), isNull);

      f.controller.openFor(form, 'm');
      f.controller.machineConnected('n');
      expect((f.reads('m'), f.reads('n')), (1, 4));
      f.controller.closeFor(form);
      f.controller.machineConnected('m');
      expect(f.reads('m'), 1);
    });

    test('that could not be read says so, over the last one', () async {
      for (final reply in const [
        {'error': 'UNREACHABLE'},
        {'error': 'INTERNAL'},
        <String, dynamic>{},
        {'engines': 'odd'},
      ]) {
        final f = _Fixture();
        await f.open();
        unawaited(f.controller.refresh());
        await f.answer('m', reply);
        expect(f.controller.statusOf('m'), AccountsStatus.failed);
        expect(f.titles('m'), _titles);
      }
    });

    test('whose line dropped is still being read: it connects again', () async {
      final f = _Fixture();
      f.controller.open();
      f.away.add('m');
      await f.answer('m', const {'error': 'UNREACHABLE'});
      expect(f.controller.statusOf('m'), AccountsStatus.reading);
    });

    test('whose service is late is asked for a few times, and no more once the '
        'page is closed', () {
      fakeAsync((time) {
        final f = _Fixture();
        void late() {
          f.waiting('m').first.answer.complete(const {
            'error': 'SERVICE_UNAVAILABLE',
          });
          time.flushMicrotasks();
        }

        f.controller.open();
        for (final (i, wait) in const [1, 3, 5].indexed) {
          late();
          expect(f.controller.statusOf('m'), AccountsStatus.reading);
          time.elapse(Duration(seconds: wait));
          expect(f.reads('m'), i + 2);
        }
        late();
        expect(f.controller.statusOf('m'), AccountsStatus.failed);
        time.elapse(const Duration(minutes: 5));
        expect(f.reads('m'), 4, reason: 'nothing on a timer');

        unawaited(f.controller.refresh());
        late();
        f.controller.close();
        time.elapse(const Duration(minutes: 5));
        expect(f.reads('m'), 5);
        f.controller.open();
        expect(f.reads('m'), 6);
      });
    });

    test('of a computer that left the account, or after a sign-out, is '
        'dropped', () async {
      final f = _Fixture();
      await f.open();
      f.controller.machineGone('m');
      expect(f.controller.of('m'), isEmpty);
      expect(f.controller.of('n'), isNotEmpty);
      unawaited(f.controller.refresh());
      f.controller.reset();
      await f.answer('n', _list());
      expect(f.controller.of('n'), isEmpty);
    });

    test('has no more rows than a computer keeps, each of them once, and none '
        'that cannot be read', () async {
      final f = _Fixture();
      f.controller.open();
      await f.answer('m', {
        'engines': [
          null,
          'odd',
          {'engine': 'other', 'accounts': <Object>[]},
          {
            'engine': 'claude',
            'newAgents': 7,
            'accounts': [
              accountJson('system'),
              {'id': 7},
              accountJson('a', number: 1, name: 'Work', state: 'new-word'),
              accountJson('a', number: 2, name: 'Again'),
              for (var i = 0; i < 100; i++) accountJson('many-$i'),
            ],
          },
          {'engine': 'claude', 'accounts': <Object>[]},
        ],
      });
      final claude = f.claude('m');
      expect(f.controller.of('m'), hasLength(1));
      expect(claude.newAgents, isNull);
      expect(claude.accounts, hasLength(62));
      expect(f.titles('m').take(3), ['System default', 'Work', 'Account']);
      expect(f.account('a').state, AccountState.unknown);
    });

    test('an account signed in on another computer only is read, once', () {
      EngineAccounts claude(List<Object?> notHere) => EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [accountJson('system'), accountJson('a')],
            'newAgents': 'system',
            'notHere': notHere,
          },
        ],
      }, _now)!.single;

      final accounts = claude([
        {
          'key': 'team',
          'number': 3,
          'name': 'Team',
          'computers': ['n'],
        },
        {'key': 'team'},
        {'name': 'no key'},
        'odd',
      ]);
      final team = accounts.notHere.single;
      expect((team.key, team.number, team.name), ('team', 3, 'Team'));
      expect(team.computers, ['n']);
      // A change of the list's own rows keeps them.
      expect(accounts.having(const []).notHere.single.key, 'team');
      expect(accounts.startingOn('a').notHere.single.key, 'team');
      expect(accounts.without('a').notHere.single.key, 'team');

      // Another computer sent it: as many as a row of each is read, no more.
      expect(
        claude([
          for (var i = 0; i < 100; i++) {'key': 'k$i'},
        ]).notHere,
        hasLength(64),
      );
      expect(claude(const []).notHere, isEmpty);
    });

    test('without an account, and System default for new agents where it was '
        'theirs', () {
      final claude = EngineAccounts.listFrom(
        _list(newAgents: 'a'),
        _now,
      )!.single;
      final withoutA = claude.without('a');
      expect(
        [for (final each in withoutA.accounts) each.id],
        ['system', 'b', 'c'],
      );
      expect(withoutA.newAgents, 'system');
      final withoutB = claude.without('b');
      expect(
        [for (final each in withoutB.accounts) each.id],
        ['system', 'a', 'c'],
      );
      expect(withoutB.newAgents, 'a');
    });

    test('whether somebody may be signed in to an account there', () {
      final accounts = EngineAccounts.listFrom(
        FakeAccounts({
          'claude': [
            for (final state in ['in', 'out', 'apiKey', 'missing', 'unknown'])
              accountJson(state, state: state),
          ],
        }).list,
        _now,
      )!.single.accounts;
      expect(
        {for (final each in accounts) each.id: each.hasLogin},
        {
          'in': true,
          'out': false,
          'apiKey': true,
          'missing': false,
          'unknown': true,
        },
      );
    });
  });

  group('a change', () {
    test('shows at once; a name on every computer of that account', () async {
      final f = _Fixture();
      await f.open();
      unawaited(f.controller.rename('m', f.account('a'), 'Team'));
      const renamed = ['System default', 'Team', 'Personal', 'Account 3'];
      expect([f.titles('m'), f.titles('n')], [renamed, renamed]);
      expect(f.asked.last.type, 'accounts_update');
      expect(f.asked.last.machine, 'm');
      expect(f.asked.last.payload, {
        'engine': 'claude',
        'action': 'rename',
        'id': 'a',
        'name': 'Team',
      });
      await f.answerUpdate(
        _list(names: const {'a': 'Team', 'b': 'Personal', 'c': null}),
      );
      expect([f.titles('m'), f.titles('n')], [renamed, renamed]);
    });

    test('of the order goes to every computer, around what only another '
        'has', () async {
      final f = _Fixture();
      f.controller.open();
      await f.answer('m', _list());
      await f.answer(
        'n',
        _list(names: const {'a': 'Work', 'x': 'X', 'c': null}),
      );
      unawaited(f.controller.move('m', f.account('c'), -1));
      expect(f.titles('m'), [
        'System default',
        'Work',
        'Account 3',
        'Personal',
      ]);
      expect(f.asked.last.payload, {
        'engine': 'claude',
        'action': 'order',
        'ids': ['a', 'c', 'b'],
      });
      // The next is counted from what is shown.
      unawaited(f.controller.move('m', f.account('c'), -1));
      expect(f.asked.last.payload['ids'], ['c', 'a', 'b']);
      expect(f.titles('n'), ['System default', 'Account 3', 'X', 'Work']);
      // No further than the first.
      final asked = f.asked.length;
      unawaited(f.controller.move('m', f.account('c'), -1));
      unawaited(f.controller.move('m', f.account('b'), 1));
      unawaited(f.controller.move('m', f.account('system'), 1));
      expect(f.asked, hasLength(asked));
    });

    test('of where new agents start is its own computer’s alone', () async {
      final f = _Fixture();
      await f.open();
      unawaited(f.controller.use('m', f.account('b')));
      expect(f.claude('m').newAgents, 'b');
      expect(f.claude('n').newAgents, 'system');
      expect(f.asked.last.payload, {
        'engine': 'claude',
        'action': 'use',
        'id': 'b',
      });
      await f.answerUpdate(_list(newAgents: 'b'));
      expect(f.claude('m').newAgents, 'b');
    });

    test(
      'is not undone by a list from before it, whenever that comes',
      () async {
        final f = _Fixture();
        await f.open();
        unawaited(f.controller.refresh());
        unawaited(f.controller.use('m', f.account('b')));
        // Read before the change, and answered before it.
        await f.answer('m', _list());
        expect(f.claude('m').newAgents, 'b');
        await f.answerUpdate(_list(newAgents: 'b'));
        expect(f.claude('m').newAgents, 'b');
        await f.answer('n', _list());

        // Read before the next, and answered after it: what that one had read is read again.
        unawaited(f.controller.refresh());
        unawaited(f.controller.use('m', f.account('c')));
        await f.answerUpdate(_list(newAgents: 'c'));
        await f.answer('m', _list(newAgents: 'b'));
        expect(f.claude('m').newAgents, 'c');
        await f.answer('m', _list(newAgents: 'c'));
        expect(f.waiting('m'), isEmpty);
        expect(f.claude('m').newAgents, 'c');
      },
    );

    test(
      'that failed goes back to what the computer says, and says so',
      () async {
        for (final error in [
          'UNREACHABLE',
          'NOT_FOUND',
          'SERVICE_UNAVAILABLE',
        ]) {
          final f = _Fixture();
          await f.open();
          unawaited(f.controller.rename('m', f.account('a'), 'Team'));
          await f.answerUpdate({'error': error});
          expect([f.titles('m'), f.titles('n')], [_titles, _titles]);
          expect(f.controller.changeFailed('m'), isTrue);
          expect(f.controller.changeFailed('n'), isFalse);
          // It may have been made all the same.
          expect((f.reads('m'), f.reads('n')), (2, 1));
          await f.answer('m', _list(names: const {'a': 'Team'}));
          expect(f.titles('m'), ['System default', 'Team']);
          expect(f.controller.changeFailed('m'), isTrue);
          // The next one takes the line away.
          unawaited(f.controller.rename('m', f.account('a'), 'Other'));
          expect(f.controller.changeFailed('m'), isFalse);
        }
      },
    );

    test('to a computer that is away fails at once', () async {
      final f = _Fixture();
      await f.open();
      f.away.add('m');
      await f.controller.use('m', f.account('b'));
      expect(f.claude('m').newAgents, 'system');
      expect(f.controller.changeFailed('m'), isTrue);
      expect(f.waiting('m', 'accounts_update'), isEmpty);
    });

    test('of the same thing twice ends on the later, also where the first '
        'fails', () async {
      final f = _Fixture();
      await f.open();
      unawaited(f.controller.rename('m', f.account('a'), 'One'));
      unawaited(f.controller.rename('m', f.account('a'), 'Two'));
      expect(f.titles('n')[1], 'Two');
      await f.answerUpdate(const {'error': 'INTERNAL'});
      expect(f.titles('n')[1], 'Two');
      await f.answerUpdate(
        _list(names: const {'a': 'Two', 'b': 'Personal', 'c': null}),
      );
      expect((f.titles('m')[1], f.titles('n')[1]), ('Two', 'Two'));
    });

    // The second of two is made before the first is answered. Either answer may come first, and the other computer may hear
    // of them one by one or at once.
    for (final firstComesFirst in [true, false]) {
      for (final oneByOne in [true, false]) {
        Future<void> expectLater(
          Future<void> Function(_Fixture f, int which) change,
          Json Function(int made) made,
          List<String> wanted,
        ) async {
          final f = _Fixture();
          await f.open(made(0));
          for (final which in [1, 2]) {
            unawaited(change(f, which));
          }
          final asked = f.waiting('m', 'accounts_update').toList();
          for (final which in firstComesFirst ? [1, 2] : [2, 1]) {
            asked[which - 1].answer.complete(made(which));
            await pumpEventQueue();
          }
          expect(f.titles('n'), wanted);
          for (final heard in oneByOne ? [0, 1, 2] : [0, 2]) {
            f.now = f.now.add(const Duration(seconds: 10));
            unawaited(f.controller.refresh());
            for (final (machine, says) in [('m', 2), ('n', heard)]) {
              while (f.waiting(machine).isNotEmpty) {
                await f.answer(machine, made(says));
              }
            }
            expect([f.titles('m'), f.titles('n')], [wanted, wanted]);
          }
        }

        final how =
            '${firstComesFirst ? 'in order' : 'the later answered first'}, '
            'heard ${oneByOne ? 'one by one' : 'at once'}';
        test(
          'made twice is the later one on every computer: moves, $how',
          () async {
            await expectLater(
              (f, _) => f.controller.move('m', f.account('c'), -1),
              (made) => _list(
                names: const [
                  {'a': 'Work', 'b': 'Personal', 'c': null},
                  {'a': 'Work', 'c': null, 'b': 'Personal'},
                  {'c': null, 'a': 'Work', 'b': 'Personal'},
                ][made],
              ),
              const ['System default', 'Account 3', 'Work', 'Personal'],
            );
          },
        );

        test(
          'made twice is the later one on every computer: names, $how',
          () async {
            const names = ['Work', 'One', 'Two'];
            await expectLater(
              (f, which) =>
                  f.controller.rename('m', f.account('a'), names[which]),
              (made) =>
                  _list(names: {'a': names[made], 'b': 'Personal', 'c': null}),
              const ['System default', 'Two', 'Personal', 'Account 3'],
            );
          },
        );
      }
    }

    test('that is answered after a sign-out changes nothing', () async {
      final f = _Fixture();
      await f.open();
      unawaited(f.controller.use('m', f.account('b')));
      f.controller.reset();
      await f.answerUpdate(_list(newAgents: 'b'));
      expect(f.controller.of('m'), isEmpty);
    });
  });

  test(
    'what is used of an account is its newest reading on any computer',
    () async {
      final f = _Fixture();
      Json list(double used, Duration age) => FakeAccounts({
        'claude': [
          accountJson('system'),
          accountJson('a', usage: [windowJson(used, at: _ago(age))]),
        ],
      }).list;
      f.controller.open();
      await f.answer('m', list(20, const Duration(minutes: 30)));
      await f.answer('n', list(61, const Duration(minutes: 1)));
      for (final machine in ['m', 'n']) {
        final usage = f.controller.usageOf(f.account('a', machine));
        expect(usageLine(f.account('a', machine), usage, _now), '61% used');
      }
      expect(f.controller.usageOf(f.account('system')), isNull);
    },
  );

  group('the line under an account', () {
    String? line(
      List<Json> usage, {
      String state = 'in',
      DateTime? limitedUntil,
      bool usageUnavailable = false,
    }) {
      final account = EngineAccounts.listFrom(
        FakeAccounts({
          'claude': [
            accountJson(
              'a',
              state: state,
              limitedUntil: limitedUntil,
              usage: usage,
              usageUnavailable: usageUnavailable,
            ),
          ],
        }).list,
        _now,
      )!.single.accounts.single;
      return usageLine(account, account.usage, _now);
    }

    const minute = Duration(minutes: 1);

    test('says what is used of the fuller limit, and when it resets', () {
      expect(
        line([
          windowJson(
            61,
            at: _ago(minute),
            resetsAt: _in(const Duration(hours: 3, minutes: 11)),
          ),
          windowJson(20, at: _ago(minute), window: 'seven_day'),
          // One model's week leaves the account its other models.
          windowJson(99, at: _ago(minute), window: 'model', model: 'Fable'),
        ]),
        '61% used · resets in 3h 11m',
      );
      expect(line([windowJson(0.4, at: _ago(minute))]), '<1% used');
      expect(line([windowJson(99.6, at: _ago(minute))]), '99% used');
    });

    test('says the age of an old figure, and nothing of a window that is '
        'over', () {
      expect(
        line([
          windowJson(
            84,
            at: _ago(const Duration(hours: 2)),
            resetsAt: _in(const Duration(hours: 1)),
          ),
        ]),
        '84% used · 2h ago',
      );
      expect(
        line([
          windowJson(
            84,
            at: _ago(const Duration(hours: 9)),
            resetsAt: _ago(const Duration(hours: 4)),
          ),
        ]),
        'Usage unavailable',
      );
      expect(line(const []), isNull);
    });

    test('says that its computer read it and was told nothing (#5819)', () {
      expect(line(const [], usageUnavailable: true), 'Usage unavailable');
      // A figure read since is the line.
      expect(
        line([windowJson(61, at: _ago(minute))], usageUnavailable: true),
        '61% used',
      );
    });

    test('says why nothing can start on it, or that there is no figure', () {
      expect(
        line([
          windowJson(100, at: _ago(minute)),
        ], limitedUntil: _in(const Duration(hours: 3, minutes: 11))),
        'Limited · resets in 3h 11m',
      );
      expect(line(const [], limitedUntil: _ago(minute)), isNull);
      expect(line(const [], state: 'out'), 'Signed out');
      expect(line(const [], state: 'missing'), 'Folder not found');
      expect(line(const [], state: 'apiKey'), 'Uses an API key');
      expect(line(const [], state: 'unknown'), "Couldn't check the sign-in");
    });
  });

  test('an email is never in a title, also where it is the name', () {
    final accounts = EngineAccounts.listFrom(
      FakeAccounts({
        'claude': [
          accountJson('system', name: 'ada@example.invalid'),
          accountJson('a', number: 3, name: 'ada@example.invalid'),
        ],
        'codex': [accountJson('system', name: 'Work')],
      }).list,
      _now,
    )!;
    expect(
      [
        for (final each in accounts.expand((each) => each.accounts))
          accountTitle(each),
      ],
      ['System default', 'Account 3', 'System default · Work'],
    );
  });
}
