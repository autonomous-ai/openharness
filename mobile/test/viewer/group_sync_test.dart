import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/viewer/group_sync.dart';
import 'package:harness_mobile/viewer/viewer_key_store.dart';

import '../e2ee/machine_session.dart' as ms;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'fake_relay_socket.dart';
import 'roster_swap_socket.dart';

final _b = 'b' * 32;
final _c = 'c' * 32;

Future<String> _pub() async => b64e((await E2eeIdentity.generate()).pub);

GroupMember _machine(String pub, String id, int at) => GroupMember(
  pub: pub,
  kind: 'machine',
  label: id.substring(0, 1),
  at: at,
  machineId: id,
);

/// A key store that says when a link is about to be taken by the group's word.
class _Keys extends ViewerKeyStore {
  _Keys(this._onAdopt) : super(storage: MemoryKeyValueStore());

  final void Function() _onAdopt;

  @override
  Future<bool> adopt(
    String machineId,
    List<int> pub, {
    String label = '',
    bool fromLog = false,
    Future<bool> Function()? unless,
  }) {
    _onAdopt();
    return super.adopt(
      machineId,
      pub,
      label: label,
      fromLog: fromLog,
      unless: unless,
    );
  }
}

void main() {
  group('an answer counts for the sign-in it was asked under:', () {
    late ViewerKeyStore keys;
    late E2eeIdentity machine;
    late List<Map<String, dynamic>> asked;
    late bool still;
    late int heard;
    void Function()? onAdopt;

    setUp(() async {
      onAdopt = null;
      keys = _Keys(() => onAdopt?.call());
      machine = await E2eeIdentity.generate();
      await keys.pin(ms.machineId, machine.pub);
      asked = [];
      still = true;
      heard = 0;
    });

    /// One swap, answered with a computer and an app new here; [when] says where another sign-in comes.
    Future<GroupSyncOutcome> swap(String when) async {
      final b = await _pub();
      final app = await _pub();
      final socket = rosterSwapSocket(machine, (_) {
        if (when == 'as it answers') still = false;
        return {
          'members': [
            _machine(b, _b, 5).toJson(),
            {'pub': app, 'kind': 'viewer', 'label': 'app', 'at': 6},
          ],
          'removed': <Object?>[],
          'devlog': {'acct': 'a'},
        };
      }, onRequest: asked.add);
      return syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 'token',
        wsBaseUrl: 'wss://api',
        autonomousEnv: 'prod',
        label: 'Phone',
        socket: socket.factory,
        timeout: const Duration(seconds: 2),
        still: () => still,
        listed: (_) async {
          if (when == 'as it is asked') still = false;
          return const [];
        },
        onDevlog: (_, _) async {
          heard++;
          if (when == 'as its list is read') still = false;
        },
      );
    }

    Future<List<String>> linked() async => [
      for (final p in await keys.peers()) p.machineId,
    ];

    test('the same one: taken', () async {
      final outcome = await swap('never');
      expect(outcome.done, isTrue);
      expect(await linked(), unorderedEquals([ms.machineId, _b]));
      expect(
        (await readRoster(keys)).members.map((m) => m.label),
        containsAll(['b', 'app']),
      );
    });

    test('another as its computers are linked: none is', () async {
      onAdopt = () => still = false;
      expect((await swap('never')).pinned, isEmpty);
      expect(await linked(), [ms.machineId]);
    });

    for (final when in [
      'as it is asked',
      'as it answers',
      'as its list is read',
    ]) {
      test('another $when: nothing is taken', () async {
        final outcome = await swap(when);
        expect(outcome.done, isFalse);
        expect(outcome.pinned, isEmpty);
        expect(await linked(), [ms.machineId]);
        expect((await readRoster(keys)).members, isEmpty);
        expect(asked, hasLength(when == 'as it is asked' ? 0 : 1));
        expect(heard, when == 'as its list is read' ? 1 : 0);
      });
    }
  });

  group('mergeGroupRoster', () {
    test(
      'takes new members, the newest entry per key, and never itself',
      () async {
        final self = await _pub();
        final b = _machine(await _pub(), _b, 10);
        final renamed = GroupMember(
          pub: b.pub,
          kind: 'machine',
          label: 'B2',
          at: 20,
          machineId: _b,
        );
        final r1 = mergeGroupRoster(
          GroupRoster.empty,
          GroupRoster([
            b,
            GroupMember(pub: self, kind: 'viewer', label: 'me', at: 5),
          ], const []),
          self,
          named: const {},
        );
        expect(r1.roster.members.map((m) => m.pub), [b.pub]);
        expect(r1.upserted.single.pub, b.pub);
        final r2 = mergeGroupRoster(
          r1.roster,
          GroupRoster([renamed], const []),
          self,
          named: const {},
        );
        expect(r2.roster.members.single.label, 'B2');
        final r3 = mergeGroupRoster(
          r2.roster,
          GroupRoster([b], const []),
          self,
          named: const {},
        );
        expect(r3.upserted, isEmpty);
      },
    );

    test('a tombstone beats what it is not older than; a newer link beats the tombstone', () async {
      final self = await _pub();
      final b = _machine(await _pub(), _b, 10);
      final removed = mergeGroupRoster(
        GroupRoster([b], const []),
        GroupRoster(const [], [GroupTombstone(b.pub, 10)]),
        self,
        named: const {},
      );
      expect(removed.roster.members, isEmpty);
      final relinked = mergeGroupRoster(
        removed.roster,
        GroupRoster([_machine(b.pub, _b, 11)], const []),
        self,
        named: const {},
      );
      expect(relinked.roster.members.single.at, 11);
    });

    test('at the limit: the ones there stay on the list', () {
      GroupMember nth(int i, int at) =>
          GroupMember(pub: 'k$i', kind: 'viewer', label: '$i', at: at);
      final almost = GroupRoster([
        for (var i = 0; i < 255; i++) nth(i, 10),
      ], const []);
      final full = mergeGroupRoster(
        almost,
        GroupRoster([nth(300, 20), nth(301, 30)], const []),
        'me',
        named: const {},
      );
      expect(full.roster.members, hasLength(256));
      expect(full.upserted.map((m) => m.pub), ['k301']);

      // At the limit: a change to one there is taken.
      final after = mergeGroupRoster(
        full.roster,
        GroupRoster([nth(400, 99), nth(7, 50)], const []),
        'me',
        named: const {},
      );
      expect(after.roster.members, hasLength(256));
      expect(after.upserted.map((m) => (m.pub, m.at)), [('k7', 50)]);
      expect(
        after.roster.members.map((m) => m.pub).toSet(),
        full.roster.members.map((m) => m.pub).toSet(),
      );

      // One gone makes room for one.
      final again = mergeGroupRoster(
        after.roster,
        GroupRoster([nth(400, 99)], const [GroupTombstone('k7', 60)]),
        'me',
        named: const {},
      );
      expect(again.upserted.map((m) => m.pub), ['k400']);
      expect(again.roster.members, hasLength(256));
    });

    group('at the limit, the account\'s log names one more:', () {
      GroupMember nth(int i, int at) =>
          GroupMember(pub: 'k$i', kind: 'viewer', label: '$i', at: at);
      // k0 is the oldest, k255 the newest; as stored, the newest first.
      final full = GroupRoster([
        for (var i = 255; i >= 0; i--) nth(i, 10 + i),
      ], const []);
      Set<String> to(int n) => {for (var i = 0; i < n; i++) 'k$i'};

      GroupMerge add(
        GroupMember one, {
        Set<String> named = const {},
        Set<String> linked = const {},
      }) => mergeGroupRoster(
        roomForNamed(full, {...named, one.pub}, linked),
        GroupRoster([one], const []),
        'me',
        named: const {},
      );
      Set<String> gone(GroupMerge merge) =>
          {for (final m in full.members) m.pub}
              .difference({for (final m in merge.roster.members) m.pub});

      test('the oldest it does not name goes', () {
        final merge = add(nth(300, 1));
        expect(gone(merge), {'k0'});
        expect(merge.upserted.map((m) => m.pub), ['k300']);
        expect(merge.roster.members, hasLength(256));
      });

      test('one the person linked stays, the oldest too', () {
        expect(gone(add(nth(300, 1), linked: to(3))), {'k3'});
      });

      test('one it names stays, and is there whatever a swap brings', () {
        expect(gone(add(nth(300, 1), named: to(3))), {'k3'});
        final swap = mergeGroupRoster(
          roomForNamed(full, to(256), const {}),
          GroupRoster([nth(300, 999)], const []),
          'me',
          named: const {},
        );
        expect(gone(swap), isEmpty);
        expect(swap.upserted, isEmpty);
      });

      test(
        'all of them linked by the person or named: the list stays as it is',
        () {
          final merge = add(
            nth(300, 999),
            named: to(200),
            linked: {for (var i = 200; i < 256; i++) 'k$i'},
          );
          expect(gone(merge), isEmpty);
          expect(merge.upserted, isEmpty);
        },
      );
    });

    test('parse drops malformed entries: a machine needs its id', () async {
      final good = _machine(await _pub(), _b, 1).toJson();
      final roster = GroupRoster.parse({
        'members': [
          good,
          {...good, 'machineId': 'nope'},
          {...good, 'pub': 'x'},
          {...good, 'kind': 'server'},
        ],
        'removed': [
          {'pub': good['pub'], 'at': 1},
          {'pub': 'x', 'at': 1},
        ],
      });
      expect(roster.members, hasLength(1));
      expect(roster.removed, hasLength(1));
    });
  });

  group('syncTrustGroup', () {
    test(
      'at the limit: a swap leaves the list and the links as they are',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        final machine = await E2eeIdentity.generate();
        await keys.pin(ms.machineId, machine.pub);
        await keys.writeGroupRoster(fullRoster().toJson());
        final named = _machine(await _pub(), _b, 60).toJson();
        final socket = rosterSwapSocket(
          machine,
          (_) => {
            'members': [named],
            'removed': [],
          },
        );
        final outcome = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 'tok',
          wsBaseUrl: 'wss://api',
          autonomousEnv: 'prod',
          label: 'Phone',
          socket: socket.factory,
        );
        expect(outcome.pinned, isEmpty);
        expect(await keys.peer(_b), isNull);
        final after = GroupRoster.parse(await keys.groupRoster()).members;
        expect(after, hasLength(256));
        expect(
          after.map((m) => m.pub).toSet(),
          fullRoster().members.map((m) => m.pub).toSet(),
        );
      },
    );

    for (final (what, named, goes) in [
      ('the oldest the log does not name goes', 1, 1),
      ('all of them named, the oldest goes', 256, 0),
    ]) {
      test(
        'at the limit, one the person linked: $what, and stays linked',
        () async {
          final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
          final machine = await E2eeIdentity.generate();
          String idOf(int i) => i.toRadixString(16).padLeft(32, '0');
          final pubs = [
            for (var i = 0; i < 256; i++) b64e([i, ...List.filled(31, 9)]),
          ];
          for (final (i, pub) in pubs.indexed.take(3)) {
            await keys.adopt(idOf(i), b64d(pub));
          }
          await keys.writeGroupRoster(
            GroupRoster([
              for (final (i, pub) in pubs.indexed.toList().reversed)
                _machine(pub, idOf(i), 100 + i),
            ], const []).toJson(),
          );
          await keys.pin(ms.machineId, machine.pub);
          final own = await _pub();
          await keys.pin('e' * 32, b64d(own));
          final sent = <Map<String, dynamic>>[];
          final socket = rosterSwapSocket(
            machine,
            (_) => {'members': [], 'removed': []},
            onRequest: sent.add,
          );
          await syncTrustGroup(
            machineId: ms.machineId,
            keys: keys,
            accessToken: 'tok',
            wsBaseUrl: 'wss://api',
            autonomousEnv: 'prod',
            label: 'Phone',
            socket: socket.factory,
            named: () async => {...pubs.take(named)},
          );
          final want = {...pubs, own}..remove(pubs[goes]);
          expect({
            for (final m in GroupRoster.parse(await keys.groupRoster()).members)
              m.pub,
          }, want);
          expect({
            for (final m in sent.single['members'] as List) (m as Map)['pub'],
          }, want);
          expect(b64e((await keys.peer(idOf(goes)))!.pub), pubs[goes]);
        },
      );
    }

    test('a removal stays over a swap as long as the list names its key, and is told first', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      await keys.pin(ms.machineId, machine.pub);
      String gone(int i) => b64e([i & 255, i >> 8, ...List.filled(30, 9)]);
      // The oldest two are on the list still; of the other 300 the newest 256 stay.
      final listed = {gone(0), gone(1)};
      await keys.writeGroupRoster(
        GroupRoster(const [], [
          for (var i = 301; i >= 0; i--) GroupTombstone(gone(i), 100 + i),
        ]).toJson(),
      );
      final sent = <Map<String, dynamic>>[];
      final socket = rosterSwapSocket(
        machine,
        (_) => {'members': [], 'removed': []},
        onRequest: sent.add,
      );
      await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 'tok',
        wsBaseUrl: 'wss://api',
        autonomousEnv: 'prod',
        label: 'Phone',
        socket: socket.factory,
        named: () async => listed,
      );
      final want = [gone(1), gone(0), for (var i = 301; i >= 46; i--) gone(i)];
      expect([
        for (final t in sent.single['removed'] as List) (t as Map)['pub'],
      ], want);
      expect(
        GroupRoster.parse(await keys.groupRoster()).removed.map((t) => t.pub),
        unorderedEquals(want),
      );
    });

    test('a computer keeps its key over a swap', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      final bPub = await _pub(), other = await _pub(), old = await _pub();
      await keys.pin(ms.machineId, machine.pub);
      await keys.pin(_b, b64d(bPub), label: 'b');
      await keys.writeGroupRoster(
        GroupRoster([_machine(old, _b, 60)], const []).toJson(),
      );
      final sent = <Map<String, dynamic>>[];
      final socket = rosterSwapSocket(
        machine,
        (_) => {
          'members': [
            _machine(other, _b, 90).toJson(),
            _machine(old, _b, 95).toJson(),
          ],
          'removed': [],
        },
        onRequest: sent.add,
      );
      final outcome = await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'phone',
        socket: socket.factory,
      );
      expect(outcome.pinned, isEmpty);
      expect(b64e((await keys.peer(_b))!.pub), bPub);
      expect(
        [
          for (final m in sent.single['members'] as List)
            if ((m as Map)['machineId'] == _b) m['pub'],
        ],
        [bPub],
      );
      expect(
        [
          for (final m in GroupRoster.parse(await keys.groupRoster()).members)
            if (m.machineId == _b) m.pub,
        ],
        [bPub],
      );
    });

    test('a computer linked again after its removal here goes out as linked, and its removal no more', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      final again = await _pub();
      final at = DateTime.now().millisecondsSinceEpoch - 5000;
      await keys.pin(ms.machineId, machine.pub);
      await keys.pin(_b, b64d(await _pub()), label: 'b');
      await keys.unlink(_b);
      await keys.writeGroupRoster(
        GroupRoster(const [], [
          GroupTombstone(again, at, unanswered: 'head'),
        ]).toJson(stored: true),
      );
      final sent = <Map<String, dynamic>>[];
      Future<GroupRoster> swap() async {
        final socket = rosterSwapSocket(
          machine,
          (_) => {'members': [], 'removed': []},
          onRequest: sent.add,
        );
        await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'phone',
          socket: socket.factory,
        );
        return GroupRoster.parse(sent.last);
      }

      expect((await swap()).removed.map((t) => t.pub), [again]);
      await keys.pin(_b, b64d(again), label: 'b');
      final now = await swap();
      expect(now.removed, isEmpty);
      final entry = now.members.singleWhere((m) => m.pub == again);
      expect(entry.machineId, _b);
      expect(entry.at, greaterThan(at));
    });

    test('a computer unlinked here stays so over a swap', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      final bPub = await _pub();
      await keys.pin(ms.machineId, machine.pub);
      await keys.pin(_b, b64d(bPub), label: 'b');
      await keys.unlink(_b);
      final socket = rosterSwapSocket(
        machine,
        (_) => {
          'members': [_machine(bPub, _b, 90).toJson()],
          'removed': [],
        },
      );
      final outcome = await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'phone',
        socket: socket.factory,
      );
      expect(outcome.pinned, isEmpty);
      expect(await keys.peer(_b), isNull);
      expect(
        GroupRoster.parse(await keys.groupRoster()).members.map((m) => m.pub),
        isNot(contains(bPub)),
      );
    });

    for (final another in [false, true]) {
      test(
        'over a swap, a computer\'s key named as ${another ? 'another computer' : 'a phone'}\'s',
        () async {
          final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
          final machine = await E2eeIdentity.generate();
          await keys.pin(ms.machineId, machine.pub);
          final linked = await _pub(), unlinked = await _pub();
          final phone = await _pub(), fresh = await _pub();
          await keys.pin('a' * 32, b64d(linked));
          await keys.pin(_b, b64d(unlinked));
          await keys.unlink(_b);
          final at = DateTime.now().millisecondsSinceEpoch;
          await keys.writeGroupRoster(
            GroupRoster([
              GroupMember(pub: phone, kind: 'viewer', label: 'phone', at: at),
            ], const []).toJson(),
          );
          final socket = rosterSwapSocket(
            machine,
            (_) => {
              'members': [
                for (final (i, pub) in [linked, unlinked, phone, fresh].indexed)
                  another
                      ? _machine(pub, '$i' * 32, at + 1000).toJson()
                      : GroupMember(
                          pub: pub,
                          kind: 'viewer',
                          label: 'phone',
                          at: at + 1000,
                        ).toJson(),
              ],
              'removed': [],
            },
          );
          final outcome = await syncTrustGroup(
            machineId: ms.machineId,
            keys: keys,
            accessToken: 'tok',
            wsBaseUrl: 'wss://api',
            autonomousEnv: 'prod',
            label: 'Phone',
            socket: socket.factory,
          );
          final after = {
            for (final m in GroupRoster.parse(await keys.groupRoster()).members)
              m.pub: m.machineId,
          };
          // Only a computer itself says that it has another id, as on the computer (groupSyncer.ts `known`).
          expect(after[linked], 'a' * 32);
          expect(b64e((await keys.peer('a' * 32))!.pub), linked);
          expect(after, isNot(contains(unlinked)));
          expect((after.containsKey(phone), after[phone]), (true, null));
          expect(after[fresh], another ? '3' * 32 : null);
          expect(outcome.pinned.toSet(), another ? {'3' * 32} : isEmpty);
        },
      );
    }
    test('sends this phone and every machine it pinned, sealed; pins every machine it learns', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      final bPub = await _pub();
      final cPub = await _pub();
      await keys.pin(ms.machineId, machine.pub);
      await keys.pin(_b, b64d(bPub), label: 'b');
      Map<String, dynamic>? seen;
      final socket = rosterSwapSocket(
        machine,
        (_) => {
          'members': [_machine(cPub, _c, 50).toJson()],
          'removed': [],
        },
        onRequest: (r) => seen = r,
      );

      final outcome = await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: "Dee's iPhone",
        socket: socket.factory,
      );

      // What left the phone went sealed (the machine could open it) and said who the phone is.
      final groupFrame = socket.sent.firstWhere(
        (f) => f['type'] == 'group_sync',
      );
      expect((groupFrame['payload'] as Map).containsKey('__e2e'), isTrue);
      expect(seen!['self'], containsPair('kind', 'viewer'));
      expect(seen!['self'], containsPair('label', "Dee's iPhone"));
      final sentMembers = (seen!['members'] as List).cast<Map>();
      expect(sentMembers.map((m) => m['machineId']), contains(_b));

      expect(outcome.pinned, [_c]);
      expect(b64e((await keys.peer(_c))!.pub), cPub);
      expect(socket.closedByPhone, isTrue);
    });

    for (final (said, taken) in [(_b, true), (_c, false)]) {
      test(
        'a linked computer the list does not hold is taken by its id alone: $taken',
        () async {
          final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
          final machine = await E2eeIdentity.generate();
          final pub = await _pub();
          await keys.pin(ms.machineId, machine.pub);
          await keys.pin(_b, b64d(pub));
          await syncTrustGroup(
            machineId: ms.machineId,
            keys: keys,
            accessToken: 't',
            wsBaseUrl: 'wss://relay.test',
            autonomousEnv: 'prod',
            label: 'p',
            socket: rosterSwapSocket(
              machine,
              (_) => {
                'members': [_machine(pub, said, 50).toJson()],
              },
            ).factory,
            // Its own entry stays off the list.
            suspended: () async => {pub},
          );
          expect(
            [
              for (final m in GroupRoster.parse(
                await keys.groupRoster(),
              ).members)
                if (m.pub == pub) m.machineId,
            ],
            [if (taken) said],
          );
          expect(await keys.peer(_c), isNull);
        },
      );
    }

    test(
      'a suspended key is neither pinned nor seeded into the roster',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        final machine = await E2eeIdentity.generate();
        final cPub = await _pub();
        final dPub = await _pub();
        final dId = 'd' * 32;
        await keys.pin(ms.machineId, machine.pub);
        await keys.pin(
          dId,
          b64d(dPub),
          label: 'd',
        ); // a pin the roster does not name yet
        Map<String, dynamic>? seen;
        final socket = rosterSwapSocket(
          machine,
          (_) => {
            'members': [_machine(cPub, _c, 50).toJson()],
            'removed': [],
          },
          onRequest: (r) => seen = r,
        );
        final outcome = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'p',
          socket: socket.factory,
          suspended: () async => {cPub, dPub},
        );
        expect(outcome.pinned, isEmpty);
        expect(await keys.peer(_c), isNull);
        expect([
          for (final m in seen!['members'] as List) (m as Map)['pub'],
        ], isNot(contains(dPub)));
      },
    );

    test('a key suspended by the devlog this very exchange carries is not pinned either', () async {
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final machine = await E2eeIdentity.generate();
      final cPub = await _pub();
      await keys.pin(ms.machineId, machine.pub);
      final socket = rosterSwapSocket(
        machine,
        (_) => {
          'members': [_machine(cPub, _c, 50).toJson()],
          'removed': [],
          'devlog': {
            'head': {'seq': 1, 'hash': 'x'},
          },
        },
      );
      final suspendedNow = <String>{};
      final outcome = await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'p',
        socket: socket.factory,
        onDevlog: (_, _) async => suspendedNow.add(cPub),
        suspended: () async => {...suspendedNow},
      );
      expect(outcome.pinned, isEmpty);
      expect(await keys.peer(_c), isNull);
    });

    test(
      'a pin the roster already names is not restamped by re-pinning',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        final machine = await E2eeIdentity.generate();
        final bPub = await _pub();
        await keys.pin(ms.machineId, machine.pub);
        await keys.pin(_b, b64d(bPub), label: 'b');
        final sent = <int>[];
        Future<void> swap() async {
          final socket = rosterSwapSocket(
            machine,
            (_) => {'members': [], 'removed': []},
            onRequest: (r) => sent.add(
              ((r['members'] as List).cast<Map>().firstWhere(
                    (m) => m['machineId'] == _b,
                  ))['at']
                  as int,
            ),
          );
          await syncTrustGroup(
            machineId: ms.machineId,
            keys: keys,
            accessToken: 't',
            wsBaseUrl: 'wss://relay.test',
            autonomousEnv: 'prod',
            label: 'p',
            socket: socket.factory,
          );
        }

        await swap();
        await Future<void>.delayed(const Duration(milliseconds: 5));
        await keys.pin(
          _b,
          b64d(bPub),
          label: 'b',
        ); // what the group's own pin does
        await swap();
        expect(sent, hasLength(2));
        expect(sent[1], sent[0]);
      },
    );

    test(
      'while its record of keys cannot be read, the phone swaps nothing',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        final machine = await E2eeIdentity.generate();
        await keys.pin(ms.machineId, machine.pub);
        await keys.writeGroupRoster(
          GroupRoster([_machine(await _pub(), _b, 1)], const []).toJson(),
        );
        final before = await keys.groupRoster();
        await keys.writeTrust({...await keys.trustSnapshot(), 'former': '{'});
        final asked = <Object>[];
        final outcome = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'p',
          socket: rosterSwapSocket(
            machine,
            (_) => {'members': [], 'removed': []},
            onRequest: asked.add,
          ).factory,
        );
        expect(outcome.pinned, isEmpty);
        expect(asked, isEmpty);
        expect(await keys.groupRoster(), before);
      },
    );

    test(
      'a removal that is only told is not taken: the pin and the roster stay',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        final machine = await E2eeIdentity.generate();
        final cPub = await _pub();
        await keys.pin(ms.machineId, machine.pub);
        await keys.pin(_c, b64d(cPub));
        final socket = rosterSwapSocket(
          machine,
          (_) => {
            'members': [],
            'removed': [
              {'pub': cPub, 'at': DateTime.now().millisecondsSinceEpoch},
            ],
          },
        );
        final outcome = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'p',
          socket: socket.factory,
        );
        expect(outcome.pinned, isEmpty);
        expect(b64e((await keys.peer(_c))!.pub), cPub);
        final roster = GroupRoster.parse(await keys.groupRoster());
        expect(roster.members.map((m) => m.pub), contains(cPub));
        expect(roster.removed, isEmpty);
      },
    );

    test(
      'a machine that is not linked, refuses, or never answers changes nothing',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        expect(
          (await syncTrustGroup(
            machineId: ms.machineId,
            keys: keys,
            accessToken: 't',
            wsBaseUrl: 'wss://relay.test',
            autonomousEnv: 'prod',
            label: 'p',
            socket: FakeRelaySocket().factory,
          )).pinned,
          isEmpty,
        );

        final machine = await E2eeIdentity.generate();
        await keys.pin(ms.machineId, machine.pub);
        late FakeRelaySocket denied;
        denied = FakeRelaySocket(
          onFrame: (frame) {
            if (frame['type'] == 'machine_select') {
              denied.emit('connected', {'machineId': ms.machineId});
            }
            if (frame['type'] == 'e2e_hello') {
              denied.emit('e2e_denied', {'reason': 'unpaired'});
            }
          },
        );
        final refused = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'p',
          socket: denied.factory,
        );
        expect(refused.pinned, isEmpty);

        final silent = await syncTrustGroup(
          machineId: ms.machineId,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'p',
          socket: FakeRelaySocket().factory,
          timeout: const Duration(milliseconds: 50),
        );
        expect(silent.pinned, isEmpty);
        expect(await keys.peer(ms.machineId), isNotNull);
      },
    );
  });
}
