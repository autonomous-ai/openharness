import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/viewer/device_history.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';

/// The Dart port of cli/src/lib/e2ee/deviceHistory.ts, on the same log as deviceHistory.spec.ts.
void main() {
  late E2eeIdentity a, b, c;
  late List<DevLogEntry> entries;
  late DevLogState state;

  Future<void> push(
    String op,
    E2eeIdentity key,
    E2eeIdentity signer,
    String label,
    int at, {
    String kind = 'viewer',
  }) async {
    final e = await signDevLogEntry(
      nextDevLogEntry(
        state,
        op: op,
        pub: b64e(key.pub),
        kind: kind,
        machineId: kind == 'machine' ? 'a' * 32 : '',
        label: label,
        signer: b64e(signer.pub),
        at: at,
      ),
      signer,
    );
    state = (await applyDevLogEntries(state, [e.toJson()])).state;
    entries.add(e);
  }

  setUp(() async {
    a = await E2eeIdentity.fromSeed(List.filled(32, 1));
    b = await E2eeIdentity.fromSeed(List.filled(32, 2));
    c = await E2eeIdentity.fromSeed(List.filled(32, 3));
    state = DevLogState.empty('acct');
    entries = [];
    await push('add', a, a, 'mac', 10, kind: 'machine');
    await push('add', b, b, 'phone', 20);
    await push('add', b, b, 'pixel', 30);
    await push('add', c, c, 'ipad', 40);
    await push('remove', c, a, 'ipad', 50);
    await push('remove', b, b, 'pixel', 60);
  });

  List<DevLogHistoryRow> rows({
    List<DevLogEntry>? only,
    List<DevLogEntry> loose = const [],
  }) => devLogHistory(
    only ?? entries,
    selfPub: b64e(a.pub),
    joinedSeq: 1,
    pending: [b64e(b.pub)],
    active: state.active,
    loose: loose,
  );

  test('is newest first and tells each operation apart', () {
    expect(
      [for (final r in rows()) '${r.seq}:${r.op}'],
      [
        '6:signedOut',
        '5:removed',
        '4:added',
        '3:renamed',
        '2:added',
        '1:added',
      ],
    );
  });

  test(
    'names who removed a key that is gone, and the old label of a rename',
    () {
      final r = rows();
      expect(r[1].by?.label, 'mac');
      expect(r[1].active, isFalse);
      expect(r[3].previousLabel, 'phone');
      expect(r[3].label, 'pixel');
    },
  );

  test('flags this device, entries after joining and pending', () {
    final r = rows();
    expect(r[5].thisDevice, isTrue);
    expect(r[5].afterJoin, isFalse);
    expect(r[4].afterJoin, isTrue);
    expect(r[4].pending, isTrue);
  });

  test(
    'marks loose removals as applied while frozen and does not duplicate',
    () {
      final out = rows(
        only: entries.sublist(0, 4),
        loose: [entries[4], entries[4]],
      );
      expect(out.first.whileFrozen, isTrue);
      expect(out, hasLength(5));
    },
  );

  test('reads the rows the daemon sends', () {
    final h = DeviceLogHistory.fromJson({
      'complete': false,
      'frozen': null,
      'rows': [
        {
          'seq': 3,
          'op': 'removed',
          'pub': 'p',
          'kind': 'machine',
          'machineId': 'm',
          'label': 'box',
          'fingerprint': 'AAAA',
          'by': {'pub': 'q', 'label': 'mac', 'fingerprint': 'BBBB'},
          'at': 5,
          'thisDevice': false,
          'afterJoin': true,
          'pending': false,
          'active': false,
          'whileFrozen': true,
        },
        'junk',
      ],
    })!;
    expect(h.complete, isFalse);
    expect(h.rows.single.by?.label, 'mac');
    expect(h.rows.single.whileFrozen, isTrue);
    expect(DeviceLogHistory.fromJson('x'), isNull);
  });

  test('the flag of a removal is on the newest one that remover made of that device; without one it is a row of its own', () {
    DevLogHistoryRow row(int seq, String op, String pub, [String? by]) =>
        DevLogHistoryRow.fromJson({
          'seq': seq,
          'op': op,
          'pub': pub,
          'kind': 'viewer',
          'machineId': '',
          'label': pub,
          'fingerprint': '',
          'at': 0,
          if (by != null) 'by': {'pub': by, 'label': by, 'fingerprint': ''},
        })!;
    DeviceLogDeparted gone(String pub, String by) => DeviceLogDeparted(
      pub: pub,
      label: pub,
      kind: 'viewer',
      machineId: '',
      fingerprint: '',
      addedAt: 0,
      removedAt: 0,
      removedBy: by,
      removedByLabel: by,
      selfRemoved: pub == by,
    );
    final rows = [
      row(9, 'removed', 'ipad', 'mac'),
      row(7, 'removed', 'ipad', 'new'),
      row(5, 'removed', 'ipad', 'new'),
      row(4, 'signedOut', 'pixel'),
    ];
    DeviceLogHistory flagged(
      List<DeviceLogDeparted> byNew, [
      List<DeviceLogDeparted> left = const [],
    ]) => DeviceLogHistory.flagged(
      rows,
      complete: true,
      byNew: byNew,
      left: left,
    );
    expect(flagged([gone('ipad', 'new')]).red, {rows[1]});
    expect(flagged([gone('ipad', 'mac')]).red, {rows[0]});
    expect(flagged(const [], [gone('pixel', 'pixel')]).rows, rows);
    final own = flagged(
      [gone('tv', 'new')],
      [gone('tv', 'new'), gone('box', ''), gone('tab', 'tab')],
    );
    expect(own.red, {own.rows.first});
    expect(
      [
        for (final r in own.rows.take(own.rows.length - rows.length))
          (historySentence(r), r.pending),
      ],
      [
        ('tv removed by new', true),
        ('box removed', true),
        ('tab signed out', true),
      ],
    );
  });

  group(
    'who told of a removal (cli/src/lib/e2ee/deviceToldBy.vectors.json)',
    () {
      final vectors = jsonDecode(
        File('test/viewer/deviceToldBy.vectors.json').readAsStringSync(),
      ) as Map<String, dynamic>;
      final pubs = (vectors['pubs'] as Map).cast<String, String>();
      for (final c in (vectors['cases'] as List).cast<Map<String, dynamic>>()) {
        test('${c['name']}', () async {
          final entries = [
            for (final e in c['entries'] as List) DevLogEntry.parse(e)!,
          ];
          final state = (await applyDevLogEntries(
            DevLogState.empty(vectors['acct'] as String),
            [for (final e in entries) e.toJson()],
          )).state;
          final row = devLogHistory(
            [
              for (final e in entries)
                if (e.seq >= (c['from'] as int)) e,
            ],
            selfPub: '',
            pending: [for (final k in c['pending'] as List) pubs[k]!],
            active: state.active,
          ).firstWhere((r) => r.seq == 4);
          final told = row.toldBy;
          expect(
            told == null
                ? null
                : {
                    'pub': told.pub,
                    'label': told.label,
                    'fingerprint': told.fingerprint,
                    'flagged': told.flagged,
                  },
            c['toldBy'],
          );
        });
      }
    },
  );

  group('copy', () {
    DevLogHistoryRow histRow(
      String op, {
      String label = 'Mac',
      String? previous,
      String? by,
      DevLogToldBy? toldBy,
      bool frozen = false,
    }) => DevLogHistoryRow(
      seq: 1,
      op: op,
      pub: 'p',
      kind: 'viewer',
      machineId: '',
      label: label,
      previousLabel: previous,
      fingerprint: 'AAAA',
      by: by == null
          ? null
          : DevLogHistoryBy(pub: 'q', label: by, fingerprint: 'BBBB'),
      toldBy: toldBy,
      at: 0,
      thisDevice: false,
      afterJoin: false,
      pending: false,
      active: false,
      whileFrozen: frozen,
    );

    test('history sentences', () {
      expect(historySentence(histRow('added')), 'Mac added');
      expect(
        historySentence(histRow('renamed', previous: 'Old Mac')),
        'Old Mac renamed to Mac',
      );
      expect(historySentence(histRow('renamed')), 'Mac renamed');
      expect(
        historySentence(histRow('removed', by: 'iPad')),
        'Mac removed by iPad',
      );
      expect(
        historySentence(histRow('removed', by: '')),
        'Mac removed by another device',
      );
      String told(String pub, String label, String fingerprint) =>
          historySentence(
            histRow(
              'removed',
              by: 'iPad',
              toldBy: DevLogToldBy(
                pub: pub,
                label: label,
                fingerprint: fingerprint,
                flagged: true,
              ),
            ),
          );
      expect(told('r', 'Pixel', 'CC'), 'Mac removed by iPad, told by Pixel');
      expect(told('r', '', 'CC'), 'Mac removed by iPad, told by CC');
      expect(
        told('', '', ''),
        'Mac removed by iPad, told by an unknown device',
      );
      expect(historySentence(histRow('removed')), 'Mac removed');
      expect(historySentence(histRow('signedOut')), 'Mac signed out');
      expect(
        historySentence(histRow('added', frozen: true)),
        'Mac added · applied while the list was frozen',
      );
    });
  });

  group('shared vectors (cli/src/lib/e2ee/deviceHistory.vectors.json)', () {
    final vectors = jsonDecode(
      File('test/viewer/deviceHistory.vectors.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final pubs = (vectors['pubs'] as Map).cast<String, String>();
    final all = [
      for (final e in vectors['entries'] as List) DevLogEntry.parse(e)!,
    ];

    for (final c in (vectors['history'] as List).cast<Map<String, dynamic>>()) {
      test('history: ${c['name']}', () async {
        final state = (await applyDevLogEntries(
          DevLogState.empty(vectors['acct'] as String),
          [for (final e in all) e.toJson()],
        )).state;
        List<DevLogEntry> pick(List<dynamic> seqs) => [
          for (final n in seqs) all[(n as int) - 1],
        ];
        final rows = devLogHistory(
          pick(c['seqs'] as List),
          selfPub: pubs[c['self']]!,
          joinedSeq: c['joinedSeq'] as int?,
          pending: [for (final k in c['pending'] as List) pubs[k]!],
          active: state.active,
          loose: pick(c['loose'] as List),
        );
        final want = (c['rows'] as List).cast<Map<String, dynamic>>();
        expect(rows, hasLength(want.length));
        for (var i = 0; i < want.length; i++) {
          final r = rows[i], w = want[i];
          expect(
            {
              'seq': r.seq,
              'op': r.op,
              'label': r.label,
              'kind': r.kind,
              'previousLabel': r.previousLabel,
              'by': r.by?.label,
              'thisDevice': r.thisDevice,
              'afterJoin': r.afterJoin,
              'pending': r.pending,
              'active': r.active,
              'whileFrozen': r.whileFrozen,
            },
            {
              'seq': w['seq'],
              'op': w['op'],
              'label': w['label'],
              'kind': w['kind'],
              'previousLabel': w['previousLabel'],
              'by': w['by'],
              'thisDevice': w['thisDevice'],
              'afterJoin': w['afterJoin'],
              'pending': w['pending'],
              'active': w['active'],
              'whileFrozen': w['whileFrozen'],
            },
          );
        }
      });
    }

    for (final c
        in (vectors['divergence'] as List).cast<Map<String, dynamic>>()) {
      test('divergence: ${c['name']}', () async {
        final acct = vectors['acct'] as String;
        final mine = (await applyDevLogEntries(DevLogState.empty(acct), [
          for (final e in vectors['entries'] as List) e,
        ])).state;
        final other = (await applyDevLogEntries(DevLogState.empty(acct), [
          for (final e
              in (c['log'] == 'fork' ? vectors['fork'] : vectors['entries'])
                  as List)
            e,
        ])).state;
        final from = c['from'] as int, to = c['to'] as int;
        final hashes = [
          for (var seq = from; seq <= to; seq++)
            {'seq': seq, 'hash': other.hashes[seq - 1]},
        ];
        Object? theirs = {
          'head': {'seq': to, 'hash': other.hashes[to - 1]},
          'hashes': hashes,
        };
        switch (c['tamper']) {
          case 'gap':
            theirs = {
              'head': {'seq': to, 'hash': other.hashes[to - 1]},
              'hashes': [
                for (final h in hashes)
                  if (h['seq'] != 2) h,
              ],
            };
          case 'head':
            theirs = {
              'head': {'seq': to, 'hash': 'nope'},
              'hashes': hashes,
            };
          case 'junk':
            theirs = {
              'head': {'seq': to, 'hash': other.hashes[to - 1]},
              'hashes': 'junk',
            };
        }
        expect(devLogDivergence(mine, theirs), c['expect']);
      });
    }
  });
}
