/// The accounts of the person's computers as the phone keeps them while their page is open (#5661): when it asks, and what
/// a change shows until every computer has said it itself.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/account_sign_in.dart';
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
      agentName: (machine, agent) => agents[(machine, agent)],
    );
    addTearDown(() {
      if (!isDisposed) controller.dispose();
    });
  }

  final asked =
      <({String machine, String type, Json payload, Completer<Json> answer})>[];
  final computers = ['m', 'n'];
  final away = <String>{};

  /// What the phone calls each computer's agents.
  final agents = <(String, String), String>{};
  DateTime now = _now;
  late final AccountsController controller;

  /// The test disposed of it itself.
  bool isDisposed = false;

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

    test('is read for Find no more than once a minute (#5901)', () async {
      final f = _Fixture();
      final find = Object();
      f.controller.openForNames(find, 'm');
      await f.answer('m', _list());
      f.controller.closeFor(find);
      // Opened again within the minute: the names it read are shown as they are.
      f.now = _now.add(const Duration(seconds: 59));
      f.controller.openForNames(find, 'm');
      expect(f.reads('m'), 1);
      expect(f.titles('m'), _titles);
      f.controller.closeFor(find);
      f.now = _now.add(const Duration(minutes: 1));
      f.controller.openForNames(find, 'm');
      expect(f.reads('m'), 2);
      // A reconnect while it is open reads, as for every screen.
      await f.answer('m', _list());
      f.controller.machineConnected('m');
      expect(f.reads('m'), 3);
    });

    test(
      'is read for Find again once a later read got no list (#5901)',
      () async {
        for (final reply in const [
          {'error': 'INTERNAL'},
          {'error': 'UNSUPPORTED'},
        ]) {
          final f = _Fixture();
          final find = Object();
          f.controller.openForNames(find, 'm');
          await f.answer('m', _list());
          f.controller.closeFor(find);
          // Settings read it again a moment later, and no list came.
          f.now = _now.add(const Duration(seconds: 10));
          unawaited(f.controller.openFor(find, 'm'));
          await f.answer('m', reply);
          f.controller.closeFor(find);
          f.now = _now.add(const Duration(seconds: 20));
          f.controller.openForNames(find, 'm');
          expect(f.reads('m'), 3, reason: '$reply');
        }
      },
    );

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

    test('keeps its agents still moving and its accounts on other computers '
        'through every change', () {
      final claude = EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [accountJson('system'), accountJson('a')],
            'newAgents': 'system',
            'notHere': [
              {'key': 'team'},
            ],
            'left': 2,
          },
        ],
      }, _now)!.single;

      for (final changed in [
        claude.having(const []),
        claude.startingOn('a'),
        claude.without('a'),
      ]) {
        expect(changed.left, 2);
        expect(changed.notHere.single.key, 'team');
      }
      const batch = MoveAll(moveId: 'm', to: 'a', left: 3);
      final moved = claude.withLeft((left: 3, moving: batch));
      expect([moved.left, moved.moving], [3, batch]);
      expect(moved.notHere.single.key, 'team');
      // Move all's progress stays with each change too.
      for (final changed in [
        moved.having(const []),
        moved.startingOn('a'),
        moved.without('a'),
      ]) {
        expect(changed.moving, batch);
      }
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

  group('an add', () {
    Json made(String id) => {
      'account': {'id': id, 'engine': 'claude', 'key': null},
    };

    test('asked again before it answered, it is the same creationId; '
        'answered, the list is read afresh', () async {
      final f = _Fixture();
      await f.open();
      final first = f.controller.add('m', AccountEngine.claude);
      final again = f.controller.add('m', AccountEngine.claude);
      final adds = f.waiting('m', 'accounts_add').toList();
      final id = adds.first.payload['creationId'];
      expect(id, isA<String>().having((id) => id, 'id', isNotEmpty));
      expect([
        for (final each in adds) each.payload,
      ], List.filled(2, {'engine': 'claude', 'creationId': id}));
      adds.first.answer.complete(made('new'));
      expect(await first, (id: 'new', error: null));
      expect((f.reads('m'), f.reads('n')), (2, 1));
      expect(f.waiting('m').single.payload, isEmpty);
      adds.last.answer.complete(made('new'));
      expect(await again, (id: 'new', error: null));
      // The next one is another.
      unawaited(f.controller.add('m', AccountEngine.claude));
      expect(
        f.waiting('m', 'accounts_add').single.payload['creationId'],
        isNot(id),
      );
    });

    test('one whose service is late is asked again after 1, 3 and 5 s', () {
      fakeAsync((time) {
        final f = _Fixture();
        ({String? id, String? error})? added;
        f.controller
            .add('m', AccountEngine.claude)
            .then((answer) => added = answer);
        void late() {
          f.waiting('m', 'accounts_add').single.answer.complete(const {
            'error': 'SERVICE_UNAVAILABLE',
          });
          time.flushMicrotasks();
        }

        for (final wait in const [1, 3, 5]) {
          late();
          time.elapse(
            Duration(seconds: wait) - const Duration(milliseconds: 1),
          );
          expect(f.waiting('m', 'accounts_add'), isEmpty);
          time.elapse(const Duration(milliseconds: 1));
          expect(f.waiting('m', 'accounts_add'), hasLength(1));
        }
        late();
        time.elapse(const Duration(minutes: 1));
        final adds = f.asked.where((each) => each.type == 'accounts_add');
        expect(adds, hasLength(4));
        expect({
          for (final each in adds) each.payload['creationId'],
        }, hasLength(1));
        expect(added, (
          id: null,
          error: "Couldn't add the account. Try again.",
        ));
      });
    });

    test('one refused says why', () async {
      final f = _Fixture();
      await f.open();
      for (final (error, line) in const [
        ('TOO_MANY', 'Claude Code has 32 accounts already.'),
        ('UNSUPPORTED', 'Update Harness on m.'),
        ('UNREACHABLE', 'm is offline.'),
      ]) {
        final added = f.controller.add('m', AccountEngine.claude);
        await f.answer('m', {'error': error}, type: 'accounts_add');
        expect(await added, (id: null, error: line));
      }
      // The one whose answer never came may have been made all the same.
      expect(f.reads('m'), 2);
      expect(f.waiting('m').single.payload, isEmpty);
    });

    test(
      'of a computer away it asks nothing and says it is not reachable',
      () async {
        final f = _Fixture();
        await f.open();
        f.away.add('m');
        expect(await f.controller.add('m', AccountEngine.claude), (
          id: null,
          error: 'm is offline.',
        ));
        expect(f.asked.where((each) => each.type == 'accounts_add'), isEmpty);
        expect(f.reads('m'), 1);
      },
    );
  });

  group('a removal', () {
    test('the account is gone at once, also one gone already, and the list '
        'read afresh', () async {
      for (final answer in const [
        {'ok': true},
        {'error': 'NOT_FOUND'},
      ]) {
        final f = _Fixture();
        await f.open();
        // A list asked for before has it still.
        unawaited(f.controller.refresh());
        final removed = f.controller.remove('m', f.account('a'));
        expect(f.waiting('m', 'accounts_remove').single.payload, {'id': 'a'});
        await f.answer('m', answer, type: 'accounts_remove');
        expect(await removed, isNull);
        const without = ['System default', 'Personal', 'Account 3'];
        expect(f.titles('m'), without);
        // Another computer's folder is its own.
        expect(f.titles('n'), _titles);
        await f.answer('m', _list());
        expect(f.titles('m'), without);
        expect(f.waiting('m').single.payload, isEmpty);
        await f.answer('m', _list(names: const {'b': 'Personal', 'c': null}));
        expect(f.titles('m'), without);
      }
    });

    test(
      'one refused keeps the account and says why, counting its agents',
      () async {
        final f = _Fixture()..agents[('m', 'a1')] = 'Fix login';
        await f.open();
        final removed = f.controller.remove('m', f.account('a'));
        await f.answer('m', const {
          'error': 'IN_USE',
          'agents': ['a1', 'a2'],
        }, type: 'accounts_remove');
        expect(await removed, 'Work is in use by 2 agents.');
        expect(f.titles('m'), _titles);
        expect(f.reads('m'), 1);
      },
    );
  });

  group('a sign-in', () {
    test('it asks engine_sign_in of its computer with the account, and reads '
        'that account once over', () async {
      final f = _Fixture();
      await f.open();
      var over = 0;
      final signIn = f.controller.signIn(
        'm',
        AccountEngine.claude,
        'a',
        onOver: () => over++,
      );
      unawaited(signIn.start());
      final start = f.waiting('m', 'engine_sign_in').single.payload;
      expect((start['account'], start['start']), ('a', true));
      // An account's request never names an engine: that one is System default's.
      expect(start, isNot(contains('engine')));
      await signIn.cancel();
      final cancel = f.asked.last;
      expect((cancel.machine, cancel.type), ('m', 'engine_sign_in'));
      expect(cancel.payload, {
        'operationId': start['operationId'],
        'account': 'a',
        'cancel': true,
        'left': true,
      });
      expect((f.reads('m'), over), (1, 0));
      signIn.dispose();
      // However it ended: Codex signs a folder out also for a sign-in that was cancelled.
      expect(f.waiting('m').single.payload, {'refresh': 'a'});
      expect((f.reads('n'), over), (1, 1));
    });

    test('a computer out of reach is UNAVAILABLE to it', () {
      fakeAsync((time) {
        final f = _Fixture()..away.add('m');
        final signIn = f.controller.signIn('m', AccountEngine.claude, 'a');
        unawaited(signIn.start());
        time.elapse(AccountSignIn.opensWithin);
        expect(f.asked, isEmpty);
        expect(
          (signIn.step, signIn.failure),
          (SignInStep.failed, 'UNAVAILABLE'),
        );
        signIn.dispose();

        // Nor does a line that dropped under the question say anything of it.
        f.away.clear();
        Json? answer;
        f.controller
            .askSignIn('m', const {'operationId': 'o', 'account': 'a'})
            .then((each) => answer = each);
        f.waiting('m', 'engine_sign_in').single.answer.complete(const {
          'error': 'UNREACHABLE',
        });
        time.flushMicrotasks();
        expect(answer, {'error': 'UNAVAILABLE'});
      });
    });

    test('a sign-in left finishing is let go when its computer leaves, or its '
        'person signs out', () {
      fakeAsync((time) {
        for (final (end, isLeft) in <(void Function(_Fixture), bool)>[
          ((f) => f.controller.machineGone('m'), true),
          ((f) => f.controller.reset(), true),
          ((f) => f.controller.reset(), false),
          (
            (f) {
              f.controller.dispose();
              f.isDisposed = true;
            },
            true,
          ),
        ]) {
          final f = _Fixture();
          f.controller.open();
          for (final machine in ['m', 'n']) {
            f.waiting(machine).single.answer.complete(_list());
          }
          time.flushMicrotasks();
          final signIn = f.controller.signIn('m', AccountEngine.claude, 'a');
          unawaited(signIn.start());
          void checking() {
            f.waiting('m', 'engine_sign_in').single.answer.complete(const {
              'state': 'checking',
            });
            time.flushMicrotasks();
          }

          checking();
          expect(signIn.step, SignInStep.finishing);
          if (isLeft) {
            signIn.dispose();
            // Left finishing, it is looked at by its id alone.
            time.elapse(AccountSignIn.lookEvery);
            expect(f.waiting('m', 'engine_sign_in').single.payload.keys, {
              'operationId',
              'account',
            });
            checking();
            end(f);
          } else {
            end(f);
            signIn.dispose();
          }
          final asked = f.asked.length;
          time.elapse(const Duration(seconds: 10));
          expect(f.asked, hasLength(asked));
          // Nor is its account read: nobody waits for it.
          expect(f.reads('m'), 1);
          expect(time.pendingTimers, isEmpty);
        }
      });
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
      String? unknownLine,
    }) {
      final account = EngineAccounts.listFrom(
        FakeAccounts({
          'claude': [
            {
              ...accountJson(
                'a',
                state: state,
                limitedUntil: limitedUntil,
                usage: usage,
                usageUnavailable: usageUnavailable,
              ),
              'unknownLine': ?unknownLine,
            },
          ],
        }).list,
        _now,
      )!.single.accounts.single;
      return usageLine(account, account.usage, _now);
    }

    const minute = Duration(minutes: 1);

    test('says what is used of the week, and when it resets', () {
      expect(
        line([
          windowJson(61, at: _ago(minute), window: 'five_hour'),
          windowJson(
            20,
            at: _ago(minute),
            resetsAt: _in(const Duration(hours: 3, minutes: 11)),
          ),
          // One model's week leaves the account its other models.
          windowJson(99, at: _ago(minute), window: 'model', model: 'Fable'),
        ]),
        '20% used · resets in 3h 11m',
      );
      expect(line([windowJson(0.4, at: _ago(minute))]), '<1% used');
      expect(line([windowJson(99.6, at: _ago(minute))]), '99% used');
    });

    test('says the reset of an old figure, never its age, and nothing of a '
        'window that is over (#6267)', () {
      expect(
        line([
          windowJson(
            84,
            at: _ago(const Duration(hours: 2)),
            resetsAt: _in(const Duration(hours: 1)),
          ),
        ]),
        '84% used · resets in 1h 0m',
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
      // Its 5-hour window or week spent says it before any agent stopped at it, until the later reset (#6267).
      final session = windowJson(
        100,
        at: _ago(minute),
        resetsAt: _in(const Duration(minutes: 21, seconds: 30)),
        window: 'five_hour',
      );
      final week = windowJson(
        8,
        at: _ago(minute),
        resetsAt: _in(const Duration(days: 3)),
      );
      expect(line([session, week]), 'Limited · resets in 21m');
      expect(
        line([
          session,
          week,
        ], limitedUntil: _in(const Duration(hours: 2, minutes: 5))),
        'Limited · resets in 2h 5m',
      );
      expect(
        line([
          windowJson(
            100,
            at: _ago(minute),
            resetsAt: _in(const Duration(hours: 3, minutes: 11)),
          ),
        ], limitedUntil: _in(const Duration(minutes: 10))),
        'Limited · resets in 3h 11m',
      );
      expect(line(const [], state: 'out'), 'Sign in to see usage');
      expect(line(const [], state: 'missing'), 'Folder not found');
      expect(line(const [], state: 'apiKey'), 'Uses an API key');
      expect(line(const [], state: 'unknown'), "Couldn't check the sign-in");
    });

    test('says why its computer couldn\'t check it, in its computer\'s words (#6006)', () {
      const why =
          "Codex may be waiting for keychain access. Allow it, then refresh.";
      expect(line(const [], state: 'unknown', unknownLine: why), why);
      expect(
        line([windowJson(61, at: _ago(minute))], unknownLine: why),
        '61% used',
        reason: 'it is signed in',
      );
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
