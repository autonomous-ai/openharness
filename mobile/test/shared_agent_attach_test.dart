import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart' show TextEditingController;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/kept_screens.dart';
import 'package:harness_mobile/state/sent_messages.dart';
import 'package:harness_mobile/state/swarm.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'sharing/fake_shared_dial.dart' as shared;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// Opening another account's agent on the phone (#5592), as the Desktop's shared pane opens it
/// (`desktop/lib/sharing/shared_harness_panel.dart`): one window per pane, carried by one of the
/// account's own computers and never by the owner's; a session that watches on arrival and takes
/// only when a person asks, and only on a grant that may type; the owner away, the share ended,
/// write taken back; at most [AppNotifier.sharedWindowsMax] windows; nothing kept past sign-out
/// and no screen in the kept screens' store.
void main() {
  // Pat signs in on this phone, with his own computer `m`. Ann shares harnesses on her computer
  // `om` with him.
  Map<String, Object?> grant(
    String agentId, {
    String permission = 'write',
    String? id,
  }) => {
    'id': id ?? 'grant-$agentId',
    'agentId': agentId,
    'name': 'Fix $agentId',
    'engine': 'claude',
    'expiresAt': '2027-01-15T00:00:00.000Z',
    'permission': permission,
  };

  Machine annMac(
    List<Map<String, Object?>> grants, {
    String status = 'running',
  }) => Machine.fromJson({
    'machineId': 'om',
    'name': 'Ann Mac',
    'authMode': 'remote',
    'status': status,
    'shared': true,
    'ownerName': 'Ann',
    'shares': grants,
  });

  late shared.FakeSharedDial dial;

  /// Every connection a window dialled, in order: the fake dial keeps only each machine's latest.
  late List<shared.ScriptedConn> windows;

  /// Signed in on a fake clock, Pat's `m` [own] and Ann's shares as [grants] say. The machine
  /// list's re-reads are put a day off, so nothing but the test asks again.
  ViewerRig phone(
    FakeAsync async, {
    List<Map<String, Object?>>? grants,
    String own = 'online',
    String owner = 'running',
    KeptScreenStore? kept,
    MemoryKeyValueStore? storage,
  }) {
    dial = shared.FakeSharedDial();
    windows = [];
    final rig = viewerApp(
      storage: storage,
      keptScreenStore: kept,
      sharedWindowDial:
          (
            machineId, {
            required onEvent,
            required onStatus,
            required onBinary,
          }) {
            final conn = dial(
              machineId,
              onEvent: onEvent,
              onStatus: onStatus,
              onBinary: onBinary,
            );
            windows.add(conn as shared.ScriptedConn);
            return conn;
          },
    );
    rig.app
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.api.onMachines = () async => [remoteMachine('m', status: own)];
    rig.api.onShares = () async => [
      annMac(grants ?? [grant('x')], status: owner),
    ];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    unawaited(rig.app.bootstrap());
    async.flushMicrotasks();
    if (own == 'online') {
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      async.flushMicrotasks();
    }
    expect(rig.app.isSharedMachine('om'), isTrue);
    return rig;
  }

  List<Map<String, dynamic>> opensOf(shared.ScriptedConn conn) => [
    for (final (type, payload) in conn.frames)
      if (type == 'terminal_open') payload,
  ];

  /// The session on [agentId]'s pane, measured as its panel measures it.
  TerminalSession sessionOf(
    ViewerRig rig,
    FakeAsync async, [
    String agentId = 'x',
  ]) {
    final session = rig.app.paneOfAgent('om', agentId)!.session!;
    session.reportViewport(80, 24);
    async.flushMicrotasks();
    return session;
  }

  /// A person opens [agentId]: the last connection dialled comes up and its computer opens the
  /// share, [readOnly] its relay's word.
  TerminalSession openShared(
    ViewerRig rig,
    FakeAsync async, {
    String agentId = 'x',
    bool readOnly = false,
  }) {
    unawaited(rig.app.selectAgent('om', agentId));
    async.flushMicrotasks();
    windows.last.up();
    async.flushMicrotasks();
    windows.last.answer(readOnly: readOnly);
    async.flushMicrotasks();
    return sessionOf(rig, async, agentId);
  }

  /// The owner's terminal answering the last open of [agentId] through [conn], and its first
  /// screen: [watching] while [heldBy] holds it.
  void ready(
    FakeAsync async,
    shared.ScriptedConn conn, {
    String agentId = 'x',
    bool watching = false,
    Map<String, dynamic>? heldBy,
  }) {
    final open = opensOf(conn).lastWhere((open) => open['agentId'] == agentId);
    final streamId = newStreamId();
    unawaited(
      conn.event('terminal_ready', {
        'requestId': open['requestId'],
        'agentId': agentId,
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
        if (watching) 'readOnly': true,
        'heldBy': ?heldBy,
      }),
    );
    async.flushMicrotasks();
    unawaited(
      conn.onBinary(
        encodeTerminalLocal(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.keyframe,
            streamId: streamId,
            seq: 0,
            bytes: Uint8List.fromList(utf8.encode('prompt> ')),
            compressed: false,
            cols: 80,
            rows: 24,
          ),
        )!,
      ),
    );
    async.flushMicrotasks();
  }

  /// Words typed in [agentId]'s chat, which is left.
  void typeAndLeave(ViewerRig rig, String machineId, String agentId) {
    final field = TextEditingController();
    final box = SentBox(rig.app.sentMessages, field)
      ..follow(machineId, agentId);
    field.text = 'half a thought';
    box.dispose();
    field.dispose();
    expect(rig.app.sentMessages.box(machineId, agentId), 'half a thought');
  }

  const studio = <String, dynamic>{'kind': 'desktop', 'name': 'Studio'};
  const away = 'Waiting for the owner to reconnect.';

  test('a read agent opens through the account\'s own computer, never the owner\'s', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x', permission: 'read')]);
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      final pane = rig.app.paneOfAgent('om', 'x')!;
      expect(dial.dialled, ['m']);
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.connecting);

      final m = windows.single;
      m.up();
      async.flushMicrotasks();
      expect(m.payloadsOf(sharedWindowOpen), [
        {'machineId': 'om', 'shareId': 'grant-x'},
      ]);
      // Nothing is opened before the computer carries it.
      expect(pane.session, isNull);

      // Even a relay that says it may type is not believed on a read grant.
      m.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.live);
      expect(rig.app.sharedPaneReadOnly(pane), isTrue);
      final session = sessionOf(rig, async);
      expect((session.readOnly, session.guest), (true, true));
      final open = opensOf(m).single;
      expect(open['agentId'], 'x');
      expect(open.containsKey('takeover'), isFalse);
      expect(open.containsKey('client'), isFalse);

      ready(async, m);
      expect(session.hasRenderedFrame, isTrue);
      expect(session.acceptsInput, isFalse);
      // The owner's machine is never dialled, and the account's own socket opened nothing of hers.
      expect(rig.conns.keys, isNot(contains('om')));
      expect([
        for (final open in rig.conn('m').opens) open['agentId'],
      ], isNot(contains('x')));
      rig.app.dispose();
    });
  });

  test('write: arriving watches; a person\'s take control takes; a reconnect watches again', () {
    fakeAsync((async) {
      final rig = phone(async);
      final session = openShared(rig, async);
      final m = windows.single;
      expect(
        rig.app.sharedPaneReadOnly(rig.app.paneOfAgent('om', 'x')!),
        isFalse,
      );
      expect((session.readOnly, session.guest), (false, true));
      expect(opensOf(m).single['takeover'], isFalse);
      ready(async, m, watching: true, heldBy: studio);
      expect(session.watching, isTrue);

      // A person coming back to the page takes nothing.
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      expect(opensOf(m), hasLength(1));

      unawaited(
        rig.app.selectAgent('om', 'x', intent: AttachIntent.takeControl),
      );
      async.flushMicrotasks();
      expect(opensOf(m), hasLength(2));
      expect(opensOf(m).last['takeover'], isTrue);
      ready(async, m);
      expect((session.watching, session.acceptsInput), (false, true));

      // The carrying computer's link drops: the owner's terminal is out of reach meanwhile.
      m.lose();
      async.flushMicrotasks();
      expect(session.status, TerminalSessionStatus.error);
      expect(session.errorMessage, away);

      // Back, the open is no one's gesture: it watches.
      m.up();
      async.flushMicrotasks();
      m.answer(readOnly: false);
      async.flushMicrotasks();
      expect(opensOf(m), hasLength(3));
      expect(opensOf(m).last['takeover'], isFalse);
      expect(rig.app.paneOfAgent('om', 'x')!.session, same(session));
      expect(dial.dialled, ['m']);
      rig.app.dispose();
    });
  });

  test('read: take control sends nothing', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x', permission: 'read')]);
      final session = openShared(rig, async, readOnly: true);
      final m = windows.single;
      ready(async, m, watching: true, heldBy: studio);

      unawaited(
        rig.app.selectAgent('om', 'x', intent: AttachIntent.takeControl),
      );
      async.flushMicrotasks();
      unawaited(rig.app.takeControlOf('om', 'x'));
      async.flushMicrotasks();

      expect(opensOf(m), hasLength(1));
      expect(m.bytes, isEmpty);
      expect(session.watching, isTrue);
      rig.app.dispose();
    });
  });

  test('a write grant the carrying computer answers read opens read only', () {
    fakeAsync((async) {
      final rig = phone(async);
      final session = openShared(rig, async, readOnly: true);
      expect(
        rig.app.sharedPaneReadOnly(rig.app.paneOfAgent('om', 'x')!),
        isTrue,
      );
      expect(session.readOnly, isTrue);
      expect(opensOf(windows.single).single.containsKey('takeover'), isFalse);
      rig.app.dispose();
    });
  });

  test('no computer of the account is on: the pane says so, and opens when one comes back', () {
    fakeAsync((async) {
      final rig = phone(async, own: 'offline');
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      final pane = rig.app.paneOfAgent('om', 'x')!;
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.noComputer);
      expect(dial.dialled, isEmpty);
      expect(pane.session, isNull);

      // Nothing asks again on a clock.
      async.elapse(const Duration(minutes: 5));
      expect(dial.dialled, isEmpty);

      // The machine list says the account's computer is on.
      rig.api.onMachines = () async => [remoteMachine('m')];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(dial.dialled, ['m']);
      windows.single.up();
      async.flushMicrotasks();
      windows.single.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.live);
      expect(pane.session, isNotNull);
      rig.app.dispose();
    });
  });

  test('an own computer its socket finds on looks again', () {
    fakeAsync((async) {
      final rig = phone(async, own: 'offline');
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      final pane = rig.app.paneOfAgent('om', 'x')!;
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.noComputer);

      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      async.flushMicrotasks();
      expect(dial.dialled, ['m']);
      rig.app.dispose();
    });
  });

  test('owner away mid-stream: Waiting for the owner to reconnect., then live again', () {
    fakeAsync((async) {
      final rig = phone(async);
      final session = openShared(rig, async);
      final m = windows.single;
      final pane = rig.app.paneOfAgent('om', 'x')!;
      ready(async, m);

      unawaited(m.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}));
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.ownerAway);
      expect(session.status, TerminalSessionStatus.error);
      expect(session.errorMessage, away);

      async.elapse(const Duration(seconds: 1));
      expect(m.payloadsOf(sharedWindowOpen), hasLength(2));
      m.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.live);
      expect(opensOf(m), hasLength(2));
      expect(opensOf(m).last['takeover'], isFalse);
      expect(pane.session, same(session));
      ready(async, m);
      expect(session.status, TerminalSessionStatus.controlling);
      rig.app.dispose();
    });
  });

  test('the owner\'s computer asleep as the shares say: the pane opens and waits for the owner', () {
    fakeAsync((async) {
      final rig = phone(async, owner: 'offline');
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      final pane = rig.app.paneOfAgent('om', 'x')!;
      expect(dial.dialled, ['m']);
      windows.single.up();
      async.flushMicrotasks();
      windows.single.refuse('OWNER_OFFLINE');
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.ownerAway);

      async.elapse(const Duration(seconds: 1));
      windows.single.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.live);
      expect(pane.session, isNotNull);
      rig.app.dispose();
    });
  });

  test('Access removed and Sharing ended end the pane; no reopen', () {
    fakeAsync((async) {
      final rig = phone(
        async,
        grants: [
          grant('x'),
          grant('y', permission: 'read'),
        ],
      );
      final session = openShared(rig, async);
      final carriedX = windows.single;
      final x = rig.app.paneOfAgent('om', 'x')!;
      ready(async, carriedX);

      unawaited(carriedX.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}));
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(x), SharedWindowStatus.ended);
      expect(rig.app.sharedEndedText(x), 'Access removed');
      expect(session.errorMessage, 'Access removed');
      expect(carriedX.closed, isTrue);

      // Ended before it was ever open: no session at all.
      unawaited(rig.app.selectAgent('om', 'y'));
      async.flushMicrotasks();
      final carriedY = windows.last;
      carriedY.up();
      async.flushMicrotasks();
      carriedY.refuse('SHARING_ENDED');
      async.flushMicrotasks();
      final y = rig.app.paneOfAgent('om', 'y')!;
      expect(rig.app.sharedWindowStatus(y), SharedWindowStatus.ended);
      expect(rig.app.sharedEndedText(y), 'Sharing ended');
      expect(y.session, isNull);

      // Neither opens again, on a clock or when a person comes back to it.
      async.elapse(const Duration(minutes: 5));
      unawaited(rig.app.selectAgent('om', 'x'));
      unawaited(rig.app.selectAgent('om', 'y'));
      async.flushMicrotasks();
      expect(dial.dialled, ['m', 'm']);
      expect(opensOf(carriedX), hasLength(1));
      expect(opensOf(carriedY), isEmpty);
      rig.app.dispose();
    });
  });

  test('a grant gone from the shares ends its pane: Sharing ended', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x'), grant('y')]);
      final session = openShared(rig, async);
      final x = rig.app.paneOfAgent('om', 'x')!;
      ready(async, windows.single);

      rig.api.onShares = () async => [
        annMac([grant('y')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(rig.app.sharedWindowStatus(x), SharedWindowStatus.ended);
      expect(rig.app.sharedEndedText(x), 'Sharing ended');
      expect(session.errorMessage, 'Sharing ended');
      expect(windows.single.closed, isTrue);

      // A person coming back to it while it is still gone opens nothing.
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      expect(windows, hasLength(1));
      expect(rig.app.sharedWindowStatus(x), SharedWindowStatus.ended);

      // Shared again: the person coming back to it opens it again.
      rig.api.onShares = () async => [
        annMac([grant('x'), grant('y')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(windows, hasLength(1));
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      expect(windows, hasLength(2));
      expect(rig.app.sharedWindowStatus(x), SharedWindowStatus.connecting);
      rig.app.dispose();
    });
  });

  test(
    'the owner takes write back: the pane reopens read only on the same window',
    () {
      fakeAsync((async) {
        final rig = phone(async);
        final writing = openShared(rig, async);
        final m = windows.single;
        final pane = rig.app.paneOfAgent('om', 'x')!;
        ready(async, m);

        unawaited(
          m.event('terminal_closed', {
            'code': 'WRITE_REMOVED',
            'streamId': writing.streamId,
          }),
        );
        async.flushMicrotasks();
        expect(rig.app.sharedPaneReadOnly(pane), isTrue);
        final reading = sessionOf(rig, async);
        expect(reading, isNot(same(writing)));
        expect(reading.readOnly, isTrue);
        expect(opensOf(m), hasLength(2));
        expect(opensOf(m).last.containsKey('takeover'), isFalse);
        expect(dial.dialled, ['m']);
        expect(m.closed, isFalse);

        // The shares say read too, later: the pane reads already, and keeps its window.
        rig.api.onShares = () async => [
          annMac([grant('x', permission: 'read')]),
        ];
        unawaited(rig.app.refreshMachines());
        async.flushMicrotasks();
        expect(dial.dialled, ['m']);
        expect(pane.session, same(reading));
        rig.app.dispose();
      });
    },
  );

  test('a shares answer turning the grant read reopens the pane read only', () {
    fakeAsync((async) {
      final rig = phone(async);
      openShared(rig, async);
      final first = windows.single;
      ready(async, first);

      rig.api.onShares = () async => [
        annMac([grant('x', permission: 'read')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(first.closed, isTrue);
      expect(dial.dialled, ['m', 'm']);
      final second = windows.last;
      second.up();
      async.flushMicrotasks();
      second.answer(readOnly: true);
      async.flushMicrotasks();
      final session = sessionOf(rig, async);
      expect(session.readOnly, isTrue);
      expect(opensOf(second).single.containsKey('takeover'), isFalse);

      // A shares answer that changes nothing for it leaves it be.
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(dial.dialled, ['m', 'm']);
      rig.app.dispose();
    });
  });

  test('control given back: the shares are read again and the pane reopens as write', () {
    fakeAsync((async) {
      final rig = phone(async);
      final writing = openShared(rig, async);
      final first = windows.single;
      ready(async, first);
      unawaited(
        first.event('terminal_closed', {
          'code': 'WRITE_REMOVED',
          'streamId': writing.streamId,
        }),
      );
      async.flushMicrotasks();
      expect(sessionOf(rig, async).readOnly, isTrue);
      final reads = rig.api.sharesFetches;

      // The carrying computer read the share again on the owner's word: Can control.
      unawaited(first.event('observer_share_changed'));
      async.flushMicrotasks();
      expect(rig.api.sharesFetches, greaterThan(reads));
      expect(first.closed, isTrue);
      final second = windows.last;
      second.up();
      async.flushMicrotasks();
      second.answer(readOnly: false);
      async.flushMicrotasks();
      expect(sessionOf(rig, async).readOnly, isFalse);
      rig.app.dispose();
    });
  });

  test('write taken back and the shares saying read, then given back: the pane reopens as write', () {
    fakeAsync((async) {
      final rig = phone(async);
      final writing = openShared(rig, async);
      final first = windows.single;
      final pane = rig.app.paneOfAgent('om', 'x')!;
      ready(async, first);
      unawaited(
        first.event('terminal_closed', {
          'code': 'WRITE_REMOVED',
          'streamId': writing.streamId,
        }),
      );
      async.flushMicrotasks();

      // The shares say read now: the window reads already, and stays.
      rig.api.onShares = () async => [
        annMac([grant('x', permission: 'read')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect(windows, hasLength(1));

      // The owner gives Can control back: the relay's word comes while the shares still say read,
      // then the shares say write.
      unawaited(first.event('observer_share_changed'));
      async.flushMicrotasks();
      rig.api.onShares = () async => [
        annMac([grant('x')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();

      expect(first.closed, isTrue);
      final second = windows.last;
      second.up();
      async.flushMicrotasks();
      second.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedPaneReadOnly(pane), isFalse);
      rig.app.dispose();
    });
  });

  test('the owner\'s word reads the shares at most once a minute, and once more at its end when it came again', () {
    final lines = <String>[];
    final before = appLog;
    appLog = _Log(lines);
    addTearDown(() => appLog = before);
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x', permission: 'read')]);
      openShared(rig, async, readOnly: true);
      final m = windows.single;
      ready(async, m, watching: true);
      final reads = rig.api.sharesFetches;
      int capped() => lines.where((line) => line.contains('capped')).length;

      // The first word of a minute reads them at once.
      unawaited(m.event('observer_share_changed'));
      async.flushMicrotasks();
      expect(rig.api.sharesFetches, reads + 1);

      // The rest of that minute reads nothing, and says so once.
      for (var i = 0; i < 20; i++) {
        unawaited(m.event('observer_share_changed'));
        async.elapse(const Duration(seconds: 2));
      }
      expect(rig.api.sharesFetches, reads + 1);
      expect(capped(), 1);

      // At the minute's end, one read for every word it held back.
      async.elapse(const Duration(seconds: 20));
      expect(rig.api.sharesFetches, reads + 2);

      // A word in the minute that read starts is held back again, said once more.
      unawaited(m.event('observer_share_changed'));
      async.flushMicrotasks();
      expect(rig.api.sharesFetches, reads + 2);
      expect(capped(), 2);
      async.elapse(const Duration(minutes: 1));
      expect(rig.api.sharesFetches, reads + 3);

      // A quiet minute after it: nothing more, and the next word reads at once.
      async.elapse(const Duration(minutes: 3));
      expect(rig.api.sharesFetches, reads + 3);
      unawaited(m.event('observer_share_changed'));
      async.flushMicrotasks();
      expect(rig.api.sharesFetches, reads + 4);
      expect(capped(), 2);
      expect(windows, hasLength(1));
      rig.app.dispose();
    });
    for (final line in lines) {
      for (final secret in ['om', 'Ann', 'grant-x', 'Fix x']) {
        expect(line, isNot(contains(secret)));
      }
    }
  });

  test('control given back inside a held-back minute reopens the pane as write at its end', () {
    fakeAsync((async) {
      final rig = phone(async);
      final writing = openShared(rig, async);
      final first = windows.single;
      final pane = rig.app.paneOfAgent('om', 'x')!;
      ready(async, first);
      unawaited(
        first.event('terminal_closed', {
          'code': 'WRITE_REMOVED',
          'streamId': writing.streamId,
        }),
      );
      async.flushMicrotasks();

      // The shares say read; the owner's word reads them again, and they still say read.
      rig.api.onShares = () async => [
        annMac([grant('x', permission: 'read')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      final reads = rig.api.sharesFetches;
      unawaited(first.event('observer_share_changed'));
      async.flushMicrotasks();
      expect(rig.api.sharesFetches, reads + 1);
      expect(windows, hasLength(1));

      // Control given back within the minute: the word is held back.
      rig.api.onShares = () async => [
        annMac([grant('x')]),
      ];
      async.elapse(const Duration(seconds: 10));
      unawaited(first.event('observer_share_changed'));
      async.elapse(const Duration(seconds: 49));
      expect(first.closed, isFalse);

      // The minute's end reads them, and the pane opens again as write.
      async.elapse(const Duration(seconds: 1));
      expect(first.closed, isTrue);
      final second = windows.last;
      second.up();
      async.flushMicrotasks();
      second.answer(readOnly: false);
      async.flushMicrotasks();
      expect(rig.app.sharedPaneReadOnly(pane), isFalse);
      rig.app.dispose();
    });
  });

  test('typed words go with the grant, its window open or not; not with a '
      'window let go to make room, nor with write taken back', () {
    fakeAsync((async) {
      final ids = ['x1', 'x2', 'x3', 'x4', 'x5'];
      final rig = phone(async, grants: [for (final id in ids) grant(id)]);
      String box(String agentId) => rig.app.sentMessages.box('om', agentId);
      for (final id in ids) {
        openShared(rig, async, agentId: id);
        typeAndLeave(rig, 'om', id);
      }
      expect(
        rig.app.sharedWindowStatus(rig.app.paneOfAgent('om', 'x1')!),
        null,
      );
      expect(box('x1'), isNotEmpty);

      rig.api.onShares = () async => [
        annMac([
          grant('x1'),
          grant('x2', permission: 'read'),
          grant('x3', permission: 'read'),
          grant('x4'),
          grant('x5'),
        ]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      for (final id in ids) {
        expect(box(id), isNotEmpty, reason: id);
      }

      // `x1` has no window, `x5` has.
      rig.api.onShares = () async => [
        annMac([grant('x2'), grant('x3'), grant('x4')]),
      ];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect([box('x1'), box('x5')], ['', '']);
      expect(box('x4'), isNotEmpty);

      // Her last grant, and her computer with it.
      rig.api.onShares = () async => const [];
      unawaited(rig.app.refreshMachines());
      async.flushMicrotasks();
      expect([for (final id in ids) box(id)], everyElement(''));
      rig.app.dispose();
    });
  });

  for (final here in [true, false]) {
    test('typed words go with a computer removed '
        '${here ? 'on this phone' : 'elsewhere'}', () {
      fakeAsync((async) {
        final rig = phone(async);
        typeAndLeave(rig, 'm', 'a');
        typeAndLeave(rig, 'om', 'x');
        if (here) {
          rig.api.devicesReadable = true;
          unawaited(rig.app.deleteMachine('m'));
        } else {
          rig.api.onMachines = () async => [remoteMachine('m2')];
          unawaited(rig.app.refreshMachines());
        }
        async.elapse(const Duration(seconds: 30));
        expect(rig.app.stateOf('m'), isNull);
        expect(rig.app.sentMessages.box('m', 'a'), isEmpty);
        expect(rig.app.sentMessages.box('om', 'x'), 'half a thought');
        rig.app.dispose();
      });
    });
  }

  test('a shared agent is never warmed', () {
    fakeAsync((async) {
      final rig = phone(async);
      unawaited(rig.app.warmAgentPane('om', 'x'));
      async.flushMicrotasks();
      expect(rig.app.paneOfAgent('om', 'x'), isNull);
      expect(dial.dialled, isEmpty);
      rig.app.dispose();
    });
  });

  test('at most 4 shared windows: a fifth pane closes the one least recently shown', () {
    fakeAsync((async) {
      final ids = ['x1', 'x2', 'x3', 'x4', 'x5'];
      final rig = phone(async, grants: [for (final id in ids) grant(id)]);
      expect(AppNotifier.sharedWindowsMax, 4);
      for (final id in ids.take(4)) {
        openShared(rig, async, agentId: id);
      }
      // x1 shown again: x2 is now the one shown longest ago.
      unawaited(rig.app.selectAgent('om', 'x1'));
      async.flushMicrotasks();

      openShared(rig, async, agentId: 'x5');
      expect(
        [for (final conn in windows) conn.closed],
        [false, true, false, false, false],
      );
      final x2 = rig.app.paneOfAgent('om', 'x2')!;
      expect(x2.session, isNull);
      expect(rig.app.sharedWindowStatus(x2), isNull);

      // Shown again, it opens again, and the next shown longest ago goes.
      openShared(rig, async, agentId: 'x2');
      expect(
        [for (final conn in windows) conn.closed],
        [false, true, true, false, false, false],
      );
      expect(x2.session, isNotNull);
      rig.app.dispose();
    });
  });

  test('closing the pane closes its window; its screen is kept in memory, not in the kept screens', () {
    fakeAsync((async) {
      final kept = KeptScreenStore();
      final rig = phone(async, kept: kept);
      openShared(rig, async);
      ready(async, windows.single);

      unawaited(rig.app.closePane(rig.app.paneOfAgent('om', 'x')!.id));
      async.flushMicrotasks();
      expect(windows.single.closed, isTrue);
      expect(kept.read('om/x'), isNull);

      // Opened again in this run, its last screen shows until the stream's arrives.
      final again = openShared(rig, async);
      expect(again.showingKeptScreen, isTrue);
      rig.app.dispose();
    });
  });

  test('sign-out closes every shared window', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x'), grant('y'), grant('z')]);
      openShared(rig, async);
      openShared(rig, async, agentId: 'y');
      // One more on its way, its computer not yet up.
      unawaited(rig.app.selectAgent('om', 'z'));
      async.flushMicrotasks();
      expect(windows, hasLength(3));

      unawaited(rig.app.logout());
      async.elapse(const Duration(seconds: 10));
      expect([for (final conn in windows) conn.closed], [true, true, true]);
      rig.app.dispose();
    });
  });

  test('signed out from elsewhere: every shared window closes, and opens again once back', () {
    fakeAsync((async) {
      final rig = phone(async);
      openShared(rig, async);
      ready(async, windows.single);

      rig.app.authFailureForTest('Signed out');
      async.flushMicrotasks();
      expect(windows.single.closed, isTrue);

      unawaited(rig.app.signInWithCode(email: 'pat@example.com', code: '1234'));
      async.elapse(const Duration(seconds: 1));
      expect(rig.app.isSharedMachine('om'), isTrue);
      final session = openShared(rig, async);
      expect(windows, hasLength(2));
      expect(rig.app.paneOfAgent('om', 'x')!.session, same(session));
      expect(opensOf(windows.last), hasLength(1));
      rig.app.dispose();
    });
  });

  test('another account\'s harness never names a tab or reaches the phone\'s state file', () {
    fakeAsync((async) {
      final storage = MemoryKeyValueStore();
      final rig = phone(async, storage: storage);
      openShared(rig, async);
      unawaited(rig.app.flushPaneLayout());
      async.flushMicrotasks();

      expect(rig.app.activeSwarm.name, Swarm.defaultName);
      final written = storage.values.values.join('\n');
      // Ids may be kept (Decision 5); names never.
      expect(written, contains('om'));
      expect(written, isNot(contains('Fix x')));
      expect(written, isNot(contains('Ann')));
      rig.app.dispose();
    });
  });

  test('in a pocket no reopen; back in front, at once', () {
    fakeAsync((async) {
      final rig = phone(async);
      final session = openShared(rig, async);
      final m = windows.single;
      ready(async, m);

      rig.app.handleAppPaused();
      async.flushMicrotasks();
      m.lose();
      async.flushMicrotasks();
      m.up();
      async.flushMicrotasks();
      async.elapse(const Duration(minutes: 1));
      expect(m.payloadsOf(sharedWindowOpen), hasLength(1));
      expect(opensOf(m), hasLength(1));

      rig.app.handleAppResumed();
      async.flushMicrotasks();
      expect(m.payloadsOf(sharedWindowOpen), hasLength(2));
      m.answer(readOnly: false);
      async.flushMicrotasks();
      expect(opensOf(m), hasLength(2));
      expect(opensOf(m).last['takeover'], isFalse);
      expect(session.status, TerminalSessionStatus.opening);
      rig.app.dispose();
    });
  });

  test('a lease that lapsed in a pocket opens again only back in front', () {
    fakeAsync((async) {
      final rig = phone(async);
      final session = openShared(rig, async);
      final m = windows.single;
      ready(async, m);

      rig.app.handleAppPaused();
      async.flushMicrotasks();
      // No beat keeps the lease of a screen nobody is looking at.
      final beats = m.frames.where((f) => f.$1 == 'terminal_alive').length;
      async.elapse(const Duration(seconds: 30));
      expect(m.frames.where((f) => f.$1 == 'terminal_alive'), hasLength(beats));
      unawaited(
        m.event('terminal_closed', {
          'streamId': session.streamId,
          'reason': TerminalSession.leaseLapsedReason,
        }),
      );
      async.flushMicrotasks();
      expect(session.status, TerminalSessionStatus.closed);
      expect(opensOf(m), hasLength(1));

      rig.app.handleAppResumed();
      async.flushMicrotasks();
      expect(opensOf(m), hasLength(2));
      expect(opensOf(m).last['takeover'], isFalse);
      rig.app.dispose();
    });
  });
}

class _Log implements AppLog {
  _Log(this.lines);
  final List<String> lines;

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category $message ${error ?? ''}');
}
