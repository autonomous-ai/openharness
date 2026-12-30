import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/group_sync.dart';
import 'package:harness_mobile/viewer/viewer_key_store.dart';

import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'roster_swap_socket.dart';

/// The computer is held to the same file (cli/src/lib/e2ee/groupSyncer.spec.ts).
void main() {
  final vectors = jsonDecode(
    File('test/viewer/machineKeys.vectors.json').readAsStringSync(),
  ) as Map<String, dynamic>;
  for (final c in (vectors['cases'] as List).cast<Map<String, dynamic>>()) {
    test('${c['name']}', () async {
      final machine = await E2eeIdentity.generate();
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final {'key': String key, 'id': String? said} = c['says'] as Map;
      final itself = c['from'] == 'itself';
      String pub(String key) => key == 'k0'
          ? b64e(machine.pub)
          : b64e(List.filled(32, int.parse(key.substring(1))));
      String id(String short) => short * 32;
      // One that speaks for itself answers as the one it was dialed as.
      final dialed = id(itself ? said! : 'f');
      GroupMember entry(String key, String? short, int at) => GroupMember(
        pub: pub(key),
        kind: short == null ? 'viewer' : 'machine',
        label: 'x',
        at: at,
        machineId: short == null ? null : id(short),
      );
      final {'held': int held, 'letGo': int letGo} = c['gone'] as Map;
      await keys.unpin(await keys.machineKeys(), {
        for (final MapEntry(key: short, value: was)
            in (c['former'] as Map).entries)
          id(short as String): (
            pub: pub((was as Map)['key'] as String),
            letGo: was['letGo'] as bool,
          ),
        for (var i = 0; i < held + letGo; i++)
          'gone$i': (pub: 'gone$i', letGo: i >= held),
      });
      for (final MapEntry(key: short, value: key)
          in (c['pinned'] as Map).entries) {
        await keys.pin(id(short as String), b64d(pub(key as String)));
      }
      if (c['from'] == 'log') {
        final known = await keys.machineKeys();
        expect(known.takes(id(said!), pub(key), fromLog: true), c['taken']);
        return;
      }
      await keys.pin(dialed, machine.pub);
      await keys.writeGroupRoster(
        GroupRoster([
          for (final MapEntry(key: k, value: short)
              in (c['roster'] as Map).entries)
            entry(k as String, short as String?, 1000),
        ], const []).toJson(),
      );
      await syncTrustGroup(
        machineId: dialed,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'phone',
        socket: rosterSwapSocket(
          machineId: dialed,
          machine,
          (_) => itself
              ? {'self': entry(key, said, 1).toJson(), 'members': []}
              : {
                  // Later than when this phone linked any.
                  'members': [
                    entry(
                      key,
                      said,
                      DateTime.now().millisecondsSinceEpoch + 1000,
                    ).toJson(),
                  ],
                },
        ).factory,
      );
      final now = GroupRoster.parse(await keys.groupRoster()).members
          .where((m) => m.pub == pub(key))
          .firstOrNull;
      expect(
        now != null && now.machineId == (said == null ? null : id(said)),
        c['taken'],
      );
      if (said != null && c['taken'] == true) {
        expect(b64e((await keys.peer(id(said)))!.pub), pub(key));
      }
    });
  }

  for (final c in (vectors['removals'] as List).cast<Map<String, dynamic>>()) {
    test('a removal: ${c['name']}', () async {
      final teller = await E2eeIdentity.generate();
      final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
      final pub = b64e(List.filled(32, 1)), id = 'a' * 32;
      Map<String, Object?> group(Map<Object?, Object?> says) => {
        'members': [
          if (says['entry'] case final int at)
            GroupMember(
              pub: pub,
              kind: 'machine',
              label: 'x',
              at: at,
              machineId: id,
            ).toJson(),
        ],
        'removed': [
          if (says['removal'] case final int at)
            {'pub': pub, 'at': at, 'again': ?says['again']},
        ],
      };
      final was = c['was'] as Map;
      // As the version before had it.
      await keys.writeTrust({'group': jsonEncode(group(was))});
      if (was['linked'] != null) await keys.pin(id, b64d(pub));
      await keys.pin('f' * 32, teller.pub);
      for (final says in (c['told'] as List).cast<Map>()) {
        await syncTrustGroup(
          machineId: 'f' * 32,
          keys: keys,
          accessToken: 't',
          wsBaseUrl: 'wss://relay.test',
          autonomousEnv: 'prod',
          label: 'phone',
          socket: rosterSwapSocket(
            machineId: 'f' * 32,
            teller,
            (_) => group(says),
          ).factory,
        );
      }
      final now = await readRoster(keys);
      final removal = now.standing[pub];
      // Nothing told takes one here out on the phone; one it has not heard of is the device list's to bring.
      expect(
        removal == null
            ? 'known'
            : removal.again == null
            ? 'out'
            : 'new',
        c['phone'],
      );
      if (removal != null)
        expect(now.members.map((m) => m.pub), isNot(contains(pub)));
    });
  }

  for (final c in (vectors['others'] as List).cast<Map<String, dynamic>>()) {
    test('another computer\'s key: ${c['name']}', () {
      final had = MachineKeys((c['pinned'] as Map).cast<String, String>(), {
        for (final MapEntry(key: id, value: was)
            in (c['former'] as Map).entries)
          id as String: (
            pub: (was as Map)['key'] as String,
            letGo: was['letGo'] as bool,
          ),
      });
      expect(had.isOthers(c['key'] as String, c['id'] as String), c['others']);
    });
  }

  for (final c in (vectors['letGo'] as List).cast<Map<String, dynamic>>()) {
    test('a removal that lets a key go: ${c['name']}', () {
      String pub(String key) =>
          b64e(List.filled(32, 20 + int.parse(key.substring(1))));
      Set<String> all(String list) => {
        for (final k in c[list] as List) pub(k as String),
      };
      final {
        'by': String by,
        'told': String? told,
        'own': String own,
        'under': String under,
      } = c['entry'] as Map;
      final letsGo = removalLetsGo(
        DevLogRead.values.byName(c['read'] as String),
        selfPub: pub('k0'),
        marks: (
          list: all('list'),
          preLog: all('before'),
          pending: all('pending'),
          suspended: all('suspended'),
        ),
        removedHere: all('removedHere'),
        linked: all('linked'),
        machines: MachineKeys(
          {
            for (final MapEntry(key: id, value: key)
                in (c['pinned'] as Map).entries)
              id as String: pub(key as String),
          },
          {
            for (final MapEntry(key: id, value: was)
                in (c['former'] as Map).entries)
              id as String: (
                pub: pub((was as Map)['key'] as String),
                letGo: was['letGo'] as bool,
              ),
          },
        ),
      );
      final name = told ?? (own.startsWith('told:') ? own.substring(5) : null);
      expect(
        letsGo(
          DevLogEntry(
            v: 1,
            acct: 'acct',
            seq: 9,
            prev: '',
            op: 'remove',
            pub: pub('k1'),
            kind: 'machine',
            machineId: under * 32,
            label: name == null ? own : 'told:${name.isEmpty ? '' : pub(name)}',
            at: 1,
            signer: pub(by),
            sig: '',
          ),
        ),
        c['letGo'],
      );
    });
  }
}
