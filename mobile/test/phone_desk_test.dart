import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/phone_desk.dart';

/// A backend holding one desk document, which answers ops the way `routes/desk.ts`
/// does: apply them, bump the revision, hand back what that produced.
class _Backend {
  _Backend({this.tabs = const []});

  List<DeskTab> tabs;
  int _revision = 0;
  int reads = 0;

  /// Every op this backend was ever sent, in order — the phone's side of the
  /// conversation.
  final List<Map<String, dynamic>> received = [];

  /// Every write's ops, one list per write, refused or taken.
  final List<List<Map<String, dynamic>>> batches = [];

  /// Statuses the next writes are refused with, first first, as the API client
  /// throws them: a 400 or 413 the same body can never pass, a 409 or 503 it
  /// can later. A refused write changes nothing.
  final List<int> refusals = [];

  /// Set to hold every write until it completes: the write is out, and what the
  /// phone does meanwhile queues behind it.
  Completer<void>? writeGate;

  /// Set to refuse the next write the way a daemon that has lost its session
  /// does: with nothing.
  bool refuseWrites = false;

  /// Set to fail every call, as a phone with no network does.
  bool offline = false;

  Map<String, dynamic> get _doc => {
    'revision': _revision,
    'tabs': [for (final tab in tabs) tab.toJson()],
  };

  Future<Map<String, dynamic>?> read() async {
    if (offline) throw StateError('no network');
    reads++;
    return _doc;
  }

  Future<Map<String, dynamic>?> write(List<Map<String, dynamic>> ops) async {
    if (offline) throw StateError('no network');
    received.addAll(ops);
    batches.add(List.of(ops));
    final gate = writeGate;
    if (gate != null) await gate.future;
    if (refusals.isNotEmpty) {
      throw ApiException('refused', status: refusals.removeAt(0));
    }
    if (refuseWrites) return null;
    tabs = applyDeskOps(tabs, ops);
    _revision++;
    return _doc;
  }

  /// Another computer changing the tabs.
  void edit(List<Map<String, dynamic>> ops) {
    tabs = applyDeskOps(tabs, ops);
    _revision++;
  }
}

DeskTab _tab(String id, String name, List<String> agentIds) => DeskTab(
  id: id,
  name: name,
  panes: [
    for (final agentId in agentIds)
      DeskPaneRef(machineId: 'm', agentId: agentId),
  ],
);

List<String> _agentsOf(PhoneDesk desk, String tabId) => [
  for (final pane in desk.tabs.firstWhere((tab) => tab.id == tabId).panes)
    pane.agentId,
];

String _nameOf(List<DeskTab> tabs, String tabId) =>
    tabs.firstWhere((tab) => tab.id == tabId).name;

/// The app's log, kept with each entry's level, so a test reads what the desk
/// warned about and checks no entry carries a tab's content.
class _Log implements AppLog {
  final entries =
      <({AppLogLevel level, String category, String message, Object? error})>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => entries.add((
    level: level,
    category: category,
    message: message,
    error: error,
  ));

  List<String> get deskWarnings => [
    for (final entry in entries)
      if (entry.category == 'desk' && entry.level == AppLogLevel.warn)
        entry.message,
  ];
}

void main() {
  late _Backend backend;
  late PhoneDesk desk;
  late _Log log;
  late AppLog before;
  var changes = 0;
  var refusedNotices = 0;

  /// Every pick handed on to be kept, in order (null = All).
  final picks = <String?>[];

  PhoneDesk deskOver(
    _Backend backend, {
    Duration? poll,
    int writeMaxBytes = deskWriteMaxBytes,
    DateTime Function() now = DateTime.now,
  }) => PhoneDesk(
    read: backend.read,
    write: backend.write,
    onChanged: () => changes++,
    onPicked: picks.add,
    onRefused: () => refusedNotices++,
    // The shipped net: a test that reads on the clock runs it in fake time.
    pollInterval: poll ?? PhoneDesk.safetyNetInterval,
    writeMaxBytes: writeMaxBytes,
    now: now,
  );

  setUp(() {
    changes = 0;
    refusedNotices = 0;
    picks.clear();
    before = appLog;
    appLog = log = _Log();
    addTearDown(() => appLog = before);
    backend = _Backend(
      tabs: [
        _tab('t1', 'Desktop', ['a', 'b']),
        _tab('t2', 'Docker', ['c']),
      ],
    );
    desk = deskOver(backend);
    addTearDown(() => desk.dispose());
  });

  Future<void> join() async {
    desk.ensure();
    await pumpEventQueue();
  }

  test('a phone with no desk yet has no tabs, and says so', () {
    expect(desk.enabled, isFalse);
    expect(desk.tabs, isEmpty);
  });

  test('joining reads the desk once and keeps its tabs in order', () async {
    await join();

    expect(desk.enabled, isTrue);
    expect([for (final tab in desk.tabs) tab.name], ['Desktop', 'Docker']);
    expect(_agentsOf(desk, 't1'), ['a', 'b']);
    expect(backend.reads, 1);

    // Joined already: a second call is the no-op every sign-in path relies on.
    desk.ensure();
    await pumpEventQueue();
    expect(backend.reads, 1);
  });

  // A launch holds its fallback until [PhoneDesk.settled] — so the join's LAST
  // notice has to find it settled, or nothing wakes that launch until the poll.
  test('the last notice of a join finds the desk settled', () async {
    for (final offline in [false, true]) {
      backend.offline = offline;
      final settledAtNotice = <bool>[];
      late final PhoneDesk watched;
      watched = PhoneDesk(
        read: backend.read,
        write: backend.write,
        onChanged: () => settledAtNotice.add(watched.settled),
      );
      addTearDown(watched.dispose);

      watched.ensure();
      expect(watched.settled, isFalse);
      await pumpEventQueue();

      expect(settledAtNotice.last, isTrue, reason: 'offline: $offline');
    }
  });

  test('a tab in List keeps its panes in the desk\'s order', () async {
    // The Desktop's List stores `list` for every count 2..20; the phone reads
    // no layout, so it shows the tab's panes in the desk's order and writes
    // nothing back.
    var revision = 0;
    var order = ['a3', 'a1', 'a0', 'a2'];
    Map<String, dynamic> doc() => {
      'revision': revision,
      'tabs': [
        {
          ..._tab('list', 'Team', order).toJson(),
          'layout': {
            'presets': {for (var n = 2; n <= 20; n++) '$n': 'list'},
          },
        },
      ],
    };
    final writes = <List<Map<String, dynamic>>>[];
    final listed = PhoneDesk(
      read: () async => doc(),
      write: (ops) async {
        writes.add(ops);
        return doc();
      },
      onChanged: () {},
    );
    addTearDown(listed.dispose);

    listed.ensure();
    await pumpEventQueue();
    expect(_agentsOf(listed, 'list'), ['a3', 'a1', 'a0', 'a2']);

    // A row moved in List on a computer is a pane.move: the phone follows it.
    order = ['a0', 'a3', 'a1', 'a2'];
    revision = 1;
    listed.noticeRevision(1);
    await pumpEventQueue();
    expect(_agentsOf(listed, 'list'), ['a0', 'a3', 'a1', 'a2']);
    expect(writes, isEmpty);
  });

  test(
    'a read that fails leaves the phone without tabs, and it can join later',
    () async {
      backend.offline = true;
      await join();
      expect(desk.enabled, isFalse);

      backend.offline = false;
      await join();
      expect(desk.enabled, isTrue);
      expect(desk.tabs, hasLength(2));
    },
  );

  test(
    'desk_changed only fetches for a revision the phone has not seen',
    () async {
      await join();
      final afterJoin = backend.reads;

      // The same revision, once per machine the phone is connected to.
      desk.noticeRevision(0);
      desk.noticeRevision(0);
      await pumpEventQueue();
      expect(backend.reads, afterJoin);

      backend.edit([
        {'op': 'tab.create', 'id': 't3', 'name': 'Research', 'index': 2},
      ]);
      desk.noticeRevision(1);
      await pumpEventQueue();
      expect(backend.reads, afterJoin + 1);
      expect(
        [for (final tab in desk.tabs) tab.name],
        ['Desktop', 'Docker', 'Research'],
      );
    },
  );

  test('an agent created on the phone joins the tab the phone is in', () async {
    await join();
    desk.note('t2');

    desk.adopt((machineId: 'm', agentId: 'new'));

    // Believed at once, so the strip and the swipe list have it this frame.
    expect(_agentsOf(desk, 't2'), ['c', 'new']);
    await pumpEventQueue();
    expect(backend.received, [
      {'op': 'pane.add', 'tabId': 't2', 'machineId': 'm', 'agentId': 'new'},
    ]);
    expect(_agentsOf(desk, 't2'), ['c', 'new']);
  });

  test('an agent created outside every tab changes nothing', () async {
    await join();
    // The group for the agents no tab holds — see `desk_groups.dart`.
    desk.note(null);

    desk.adopt((machineId: 'm', agentId: 'new'));
    await pumpEventQueue();

    expect(backend.received, isEmpty);
  });

  // ⚠️ The regression this is here for: Find narrowed to Docker, New Harness tapped over an agent
  // of Desktop — and the new agent landed in Desktop, the tab of the agent on screen.
  test(
    'an agent made for a tab handed in joins that tab, and the pick stays',
    () async {
      await join();
      desk.note('t1');
      picks.clear();

      desk.adopt((machineId: 'm', agentId: 'new'), tabId: 't2');

      expect(_agentsOf(desk, 't1'), ['a', 'b']);
      expect(_agentsOf(desk, 't2'), ['c', 'new']);
      expect(desk.activeTabId, 't1');
      expect(picks, isEmpty);
      await pumpEventQueue();
      expect(backend.received, [
        {'op': 'pane.add', 'tabId': 't2', 'machineId': 'm', 'agentId': 'new'},
      ]);
    },
  );

  for (final name in <String?>[null, '   ']) {
    test('an unnamed new tab writes the current placeholder ($name)', () async {
      await join();

      final id = desk.createTabFor((
        machineId: 'm',
        agentId: 'new',
      ), name: name);
      await pumpEventQueue();

      expect(id, isNotNull);
      expect(desk.tabs.last.name, 'New Tab');
      expect(desk.tabs.last.nameIsCustom, isFalse);
      expect(backend.received, [
        {
          'op': 'tab.create',
          'id': id,
          'name': 'New Tab',
          'nameIsCustom': false,
          'index': 2,
        },
        {'op': 'pane.add', 'tabId': id, 'machineId': 'm', 'agentId': 'new'},
      ]);
    });
  }

  // Find's `+` after the last tab chip: the desktop's New Tab.
  test('an agent made from the + after the tabs opens a tab of its own, and the phone is in it', () async {
    await join();
    desk.note('t1');

    desk.adopt(
      (machineId: 'm', agentId: 'new'),
      name: 'Fix login',
      newTab: true,
    );

    expect(
      [for (final tab in desk.tabs) tab.name],
      ['Desktop', 'Docker', 'Fix login'],
    );
    final made = desk.tabs.last;
    expect(_agentsOf(desk, made.id), ['new']);
    expect(made.nameIsCustom, isFalse);
    expect(_agentsOf(desk, 't1'), ['a', 'b']);
    expect(desk.activeTabId, made.id);
    await pumpEventQueue();
    expect(backend.received.map((op) => op['op']), ['tab.create', 'pane.add']);
    expect(backend.received.last['agentId'], 'new');
  });

  test('a tab of its own wins over a tab picked by hand', () async {
    await join();
    desk.note('t1');

    desk.adopt((machineId: 'm', agentId: 'new'), tabId: 't2', newTab: true);
    await pumpEventQueue();

    expect(desk.tabs, hasLength(3));
    expect(_agentsOf(desk, 't2'), ['c']);
    expect(_agentsOf(desk, desk.tabs.last.id), ['new']);
    expect(desk.activeTabId, desk.tabs.last.id);
  });

  test('a tab of its own is for that agent alone, not the next', () async {
    await join();
    desk.note('t2');

    desk.adopt((machineId: 'm', agentId: 'new'), newTab: true);
    final made = desk.tabs.last.id;
    // The next agent made on the phone — a fork, a form opened later — joins the tab the phone
    // is in, which is the new one now.
    desk.adopt((machineId: 'm', agentId: 'next'));
    await pumpEventQueue();

    expect(desk.tabs, hasLength(3));
    expect(_agentsOf(desk, made), ['new', 'next']);
  });

  test('a phone with no desk makes no tab for a new agent', () async {
    // Never joined: the desk has not answered, so nothing can be written.
    desk.adopt((machineId: 'm', agentId: 'new'), newTab: true);
    await pumpEventQueue();

    expect(desk.tabs, isEmpty);
    expect(backend.received, isEmpty);
  });

  test(
    'a tab handed to a new harness counts on All too, and moves no pick',
    () async {
      await join();
      desk.note(null);

      desk.adopt((machineId: 'm', agentId: 'new'), tabId: 't2');
      await pumpEventQueue();

      expect(_agentsOf(desk, 't2'), ['c', 'new']);
      expect(desk.activeTabId, isNull);
      expect(picks, isEmpty);
      expect(backend.received.map((op) => op['tabId']), ['t2']);
    },
  );

  test('a picked tab closed on another computer meanwhile leaves the agent in the tab the phone is in', () async {
    await join();
    desk.note('t1');
    backend.edit([
      {'op': 'tab.close', 'id': 't2'},
    ]);
    await desk.refresh();

    desk.adopt((machineId: 'm', agentId: 'new'), tabId: 't2');
    await pumpEventQueue();

    expect(_agentsOf(desk, 't1'), ['a', 'b', 'new']);
    expect(desk.activeTabId, 't1');
    expect(backend.received, [
      {'op': 'pane.add', 'tabId': 't1', 'machineId': 'm', 'agentId': 'new'},
    ]);
  });

  test('an agent deleted on the phone leaves every tab that held it', () async {
    backend = _Backend(
      tabs: [
        _tab('t1', 'Desktop', ['a', 'b']),
        _tab('t2', 'Docker', ['b']),
      ],
    );
    desk = deskOver(backend);
    await join();

    desk.drop((machineId: 'm', agentId: 'b'));
    await pumpEventQueue();

    expect(_agentsOf(desk, 't1'), ['a']);
    expect(_agentsOf(desk, 't2'), isEmpty);
    expect(backend.received.map((op) => op['tabId']), ['t1', 't2']);
  });

  test(
    'a tab closed on the phone leaves the desk, and the phone with it',
    () async {
      await join();
      desk.note('t1');

      desk.closeTab('t1');
      await pumpEventQueue();

      expect([for (final tab in desk.tabs) tab.id], ['t2']);
      expect(backend.received, [
        {'op': 'tab.close', 'id': 't1'},
      ]);
      expect([for (final tab in backend.tabs) tab.id], ['t2']);
      // Out of it: the agent on screen decides again which tab the phone is in.
      expect(desk.activeTabId, isNull);
    },
  );

  test('closing another tab leaves the phone in the one it is in', () async {
    await join();
    desk.note('t1');

    desk.closeTab('t2');
    await pumpEventQueue();

    expect([for (final tab in desk.tabs) tab.id], ['t1']);
    expect(desk.activeTabId, 't1');
  });

  test('every change of the pick is handed on to be kept, All included, and nothing else is', () async {
    await join();

    desk.select('t2');
    desk.note('t1');
    desk.select('t1');
    desk.select(null);

    expect(picks, ['t2', 't1', null]);
  });

  test('a tab made here becomes the pick', () async {
    await join();

    final id = desk.createTabFor((machineId: 'm', agentId: 'new'));

    expect(id, isNotNull);
    expect(desk.activeTabId, id);
    expect(picks.last, id);
  });

  test(
    'closing the picked tab makes All the pick; closing another leaves it',
    () async {
      await join();
      desk.select('t1');

      desk.closeTab('t2');
      expect(picks, ['t1']);

      desk.closeTab('t1');
      expect(picks, ['t1', null]);
    },
  );

  test('the pick read back at launch is taken only while nothing is picked, and is not handed on', () async {
    await join();
    final drawn = changes;

    desk.restore('t2');

    expect(desk.activeTabId, 't2');
    expect(picks, isEmpty);
    expect(changes, drawn);

    desk.select('t1');
    desk.restore('t2');

    expect(desk.activeTabId, 't1');
  });

  test('signing out makes All the pick', () async {
    await join();
    desk.note('t1');

    desk.reset();

    expect(picks.last, isNull);
  });

  test('closing a tab that is gone, or with no desk, writes nothing', () async {
    desk.closeTab('t1');
    await pumpEventQueue();
    expect(backend.received, isEmpty);

    await join();
    desk.closeTab('gone');
    await pumpEventQueue();

    expect(backend.received, isEmpty);
    expect(desk.tabs, hasLength(2));
  });

  test(
    'a tab renamed on the phone keeps the name every computer shows',
    () async {
      await join();

      desk.renameTab('t2', '  Deep work ');
      await pumpEventQueue();

      expect(backend.received, [
        {
          'op': 'tab.rename',
          'id': 't2',
          'name': 'Deep work',
          'nameIsCustom': true,
        },
      ]);
      final renamed = desk.tabs.firstWhere((tab) => tab.id == 't2');
      expect(renamed.name, 'Deep work');
      expect(renamed.nameIsCustom, isTrue);
    },
  );

  test('a name the desk would refuse is never sent', () async {
    await join();

    // The backend takes 80 at most (`DESK_NAME_MAX`), and would refuse every
    // op in the write with it.
    desk.renameTab('t2', 'x' * (PhoneDesk.nameMaxLength + 1));
    desk.renameTab('t2', '   ');
    await pumpEventQueue();

    expect(backend.received, isEmpty);
    expect(desk.enabled, isTrue);

    desk.renameTab('t2', 'x' * PhoneDesk.nameMaxLength);
    await pumpEventQueue();
    expect(backend.received, hasLength(1));
  });

  test(
    'a write held up by the network is kept and replayed, not dropped',
    () async {
      await join();
      desk.note('t2');
      backend.offline = true;

      desk.adopt((machineId: 'm', agentId: 'new'));
      await pumpEventQueue();

      // Shown as done here, and still owed to the backend.
      expect(_agentsOf(desk, 't2'), ['c', 'new']);
      expect(backend.received, isEmpty);

      // A document arriving meanwhile does not undo it: the unsent op is laid
      // back over whatever the desk says.
      backend.offline = false;
      backend.edit([
        {'op': 'pane.add', 'tabId': 't1', 'machineId': 'm', 'agentId': 'd'},
      ]);
      await desk.refresh();

      expect(_agentsOf(desk, 't1'), ['a', 'b', 'd']);
      expect(_agentsOf(desk, 't2'), ['c', 'new']);
    },
  );

  test('a write the backend will not take stops the phone writing', () async {
    await join();
    desk.note('t1');
    backend.refuseWrites = true;

    desk.adopt((machineId: 'm', agentId: 'new'));
    await pumpEventQueue();

    expect(desk.enabled, isFalse);
    expect(backend.received, hasLength(1));

    desk.adopt((machineId: 'm', agentId: 'later'));
    await pumpEventQueue();
    expect(backend.received, hasLength(1));
  });

  test('a foreground phone keeps reading the desk on its own', () async {
    // ⚠️ The regression this is here for: a phone left on one screen never saw
    // a tab made on a computer. `desk_changed` reaches a phone only over a
    // machine's relay socket, so a backend that does not forward it — or a
    // moment with no machine connected — delivered nothing, and the reading of
    // the desk this app made at launch was the last one it ever made.
    desk = deskOver(backend, poll: const Duration(milliseconds: 10));
    await join();
    expect(desk.tabs, hasLength(2));

    backend.edit([
      {'op': 'tab.create', 'id': 't3', 'name': 'test', 'index': 2},
    ]);
    await Future<void>.delayed(const Duration(milliseconds: 40));

    expect(
      [for (final tab in desk.tabs) tab.name],
      ['Desktop', 'Docker', 'test'],
    );

    // And nothing while the app is in somebody's pocket.
    desk.pause();
    backend.edit([
      {'op': 'tab.close', 'id': 't3'},
    ]);
    final reads = backend.reads;
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(backend.reads, reads);
    expect(desk.tabs, hasLength(3));
  });

  group('the safety net', () {
    /// To [time] since the test began.
    void at(FakeAsync async, Duration time) =>
        async.elapse(time - async.elapsed);

    Duration minutes(int m, [int s = 0]) => Duration(minutes: m, seconds: s);

    test("the desk's own read is a 15-minute safety net", () {
      fakeAsync((async) {
        expect(PhoneDesk.safetyNetInterval, const Duration(minutes: 15));
        final backend = _Backend(tabs: [_tab('t1', 'Desktop', [])]);
        // The constructor's own default, not the fixture's.
        final desk = PhoneDesk(
          read: backend.read,
          write: backend.write,
          onChanged: () {},
        );
        desk.ensure();
        async.flushMicrotasks();
        expect(backend.reads, 1);

        at(async, minutes(14, 59));
        expect(backend.reads, 1);
        at(async, minutes(15));
        expect(backend.reads, 2);
        at(async, minutes(30));
        expect(backend.reads, 3);
        desk.dispose();
      });
    });

    test("a desk_changed reads a newer revision at once, between the safety "
        "net's reads", () {
      fakeAsync((async) {
        final backend = _Backend(tabs: [_tab('t1', 'Desktop', [])]);
        final desk = deskOver(backend);
        desk.ensure();
        async.flushMicrotasks();

        at(async, minutes(1));
        expect(backend.reads, 1);
        backend.edit([
          {'op': 'tab.create', 'id': 't2', 'name': 'Docker', 'index': 1},
        ]);
        desk.noticeRevision(backend._revision);
        async.flushMicrotasks();
        expect(backend.reads, 2);
        expect(desk.tabs, hasLength(2));

        // Another machine's socket carrying the same frame: nothing to fetch.
        desk.noticeRevision(backend._revision);
        async.flushMicrotasks();
        expect(backend.reads, 2);
        desk.dispose();
      });
    });

    test('in a pocket a push reads the desk but arms nothing; the return '
        'reads and arms the net', () {
      fakeAsync((async) {
        final backend = _Backend(tabs: [_tab('t1', 'Desktop', [])]);
        final desk = deskOver(backend);
        desk.ensure();
        async.flushMicrotasks();
        expect(backend.reads, 1);

        desk.pause();
        backend.edit([
          {'op': 'tab.create', 'id': 't2', 'name': 'Docker', 'index': 1},
        ]);
        desk.noticeRevision(backend._revision);
        async.flushMicrotasks();
        expect(backend.reads, 2);

        at(async, const Duration(hours: 1));
        expect(backend.reads, 2);

        unawaited(desk.resume());
        async.flushMicrotasks();
        expect(backend.reads, 3);
        async.elapse(const Duration(minutes: 15));
        expect(backend.reads, 4);
        desk.dispose();
      });
    });

    test('a sign-in after a sign-out arms the net again', () {
      fakeAsync((async) {
        final backend = _Backend(tabs: [_tab('t1', 'Desktop', [])]);
        final desk = deskOver(backend);
        desk.ensure();
        async.flushMicrotasks();

        desk.reset();
        desk.ensure();
        async.flushMicrotasks();
        expect(backend.reads, 2);

        async.elapse(const Duration(minutes: 15));
        expect(backend.reads, 3);
        desk.dispose();
      });
    });
  });

  test('a tab picked by hand is remembered', () async {
    await join();

    desk.select('t2');
    expect(desk.activeTabId, 't2');
    expect(changes, greaterThan(0));

    // And the screen's own reading of which tab it ended up in overwrites it,
    // without asking for a redraw of what is already drawn.
    final drawn = changes;
    desk.note('t1');
    expect(desk.activeTabId, 't1');
    expect(changes, drawn);
  });

  test(
    'signing out takes the tabs, the tab you were in, and the unsent writes',
    () async {
      await join();
      desk.note('t1');
      backend.offline = true;
      desk.adopt((machineId: 'm', agentId: 'new'));
      await pumpEventQueue();

      desk.reset();

      expect(desk.enabled, isFalse);
      expect(desk.tabs, isEmpty);
      expect(desk.activeTabId, isNull);

      // The write belonged to the account that left: the next one must not send it.
      backend.offline = false;
      await pumpEventQueue();
      expect(backend.received, isEmpty);
    },
  );

  // ── a write the desk refuses for good (#4966) ────────────────────────────

  for (final status in [400, 413]) {
    test(
      'a write refused with $status is dropped, logged by count, read again, and the next write is sent',
      () async {
        await join();
        final reads = backend.reads;
        backend.refusals.add(status);

        desk.renameTab('t1', 'Secret plan');
        await pumpEventQueue();

        // The desk's name again: the read put back what the desk holds.
        expect(_nameOf(desk.tabs, 't1'), 'Desktop');
        expect(backend.reads, reads + 1);
        expect(refusedNotices, 1);
        expect(log.deskWarnings, ['write refused ($status, 1 ops), dropped']);
        for (final entry in log.entries.where((e) => e.category == 'desk')) {
          final text = '${entry.message} ${entry.error ?? ''}';
          expect(text, isNot(contains('Secret plan')));
          expect(text, isNot(contains('t1')));
        }

        desk.renameTab('t1', 'Lab');
        await pumpEventQueue();

        expect(_nameOf(backend.tabs, 't1'), 'Lab');
        expect(_nameOf(desk.tabs, 't1'), 'Lab');
      },
    );
  }

  test(
    'a write made while a refused one is out is sent after the read',
    () async {
      await join();
      final reads = backend.reads;
      backend.writeGate = Completer<void>();
      backend.refusals.add(400);

      desk.renameTab('t1', 'Secret plan');
      await pumpEventQueue();
      desk.addToTab('t2', (machineId: 'm', agentId: 'z'));
      await pumpEventQueue();
      // The rename is out; the agent waits behind it.
      expect(backend.batches, hasLength(1));

      backend.writeGate!.complete();
      await pumpEventQueue();

      expect(backend.reads, reads + 1);
      expect(backend.batches.skip(1).expand((batch) => batch), [
        {'op': 'pane.add', 'tabId': 't2', 'machineId': 'm', 'agentId': 'z'},
      ]);
      expect(
        [
          for (final pane in backend.tabs.firstWhere((t) => t.id == 't2').panes)
            pane.agentId,
        ],
        ['c', 'z'],
      );
      expect(_nameOf(desk.tabs, 't1'), 'Desktop');
      expect(_agentsOf(desk, 't2'), ['c', 'z']);
    },
  );

  test('409, 503 and no network keep the write and retry it', () {
    for (final (failure, fail) in <(String, void Function(_Backend))>[
      ('409', (backend) => backend.refusals.add(409)),
      ('503', (backend) => backend.refusals.add(503)),
      ('no network', (backend) => backend.offline = true),
    ]) {
      fakeAsync((async) {
        final backend = _Backend(
          tabs: [
            _tab('t1', 'Desktop', ['a']),
          ],
        );
        final desk = deskOver(backend);
        desk.ensure();
        async.flushMicrotasks();
        final reads = backend.reads;
        log.entries.clear();
        fail(backend);

        desk.renameTab('t1', 'Kept');
        async.flushMicrotasks();

        expect(_nameOf(desk.tabs, 't1'), 'Kept', reason: failure);
        expect(_nameOf(backend.tabs, 't1'), 'Desktop', reason: failure);
        expect(backend.reads, reads, reason: failure);
        expect(refusedNotices, 0, reason: failure);
        expect(log.deskWarnings, [
          startsWith('write failed (1 ops, retry in 5s)'),
        ], reason: failure);

        // Nothing failing now: the retry carries it.
        backend.offline = false;
        async.elapse(const Duration(seconds: 5));
        expect(_nameOf(backend.tabs, 't1'), 'Kept', reason: failure);
        desk.dispose();
      });
    }
  });

  test('250 queued writes go as one of 200, then one of 50', () async {
    await join();
    backend.writeGate = Completer<void>();

    desk.renameTab('t1', 'Out');
    await pumpEventQueue();
    for (var i = 0; i < 250; i++) {
      desk.renameTab('t1', 'n$i');
    }
    backend.writeGate!.complete();
    await pumpEventQueue();

    expect([for (final batch in backend.batches) batch.length], [1, 200, 50]);
    expect(
      [
        for (final batch in backend.batches.skip(1))
          for (final op in batch) op['name'],
      ],
      [for (var i = 0; i < 250; i++) 'n$i'],
    );
    expect(_nameOf(backend.tabs, 't1'), 'n249');
  });

  test('a queue past the body bound goes in writes within it', () async {
    desk = deskOver(backend, writeMaxBytes: 600);
    await join();
    backend.writeGate = Completer<void>();
    // 60 characters: about 120 bytes of JSON each, so 12 are past 600 together.
    String name(int i) => 'name $i'.padRight(60, '.');

    desk.renameTab('t1', 'Out');
    await pumpEventQueue();
    for (var i = 0; i < 12; i++) {
      desk.renameTab('t1', name(i));
    }
    backend.writeGate!.complete();
    await pumpEventQueue();

    for (final batch in backend.batches) {
      expect(
        utf8.encode(jsonEncode({'ops': batch})).length,
        lessThanOrEqualTo(600),
      );
    }
    // The first write, and at least two after it.
    expect(backend.batches.length, greaterThanOrEqualTo(3));
    expect(
      [
        for (final batch in backend.batches.skip(1))
          for (final op in batch) op['name'],
      ],
      [for (var i = 0; i < 12; i++) name(i)],
    );
  });

  test('two refusals within a minute say so once; one after a minute says so again', () async {
    var at = DateTime(2026, 12, 9, 9);
    desk = deskOver(backend, now: () => at);
    await join();
    backend.refusals.addAll([400, 400]);

    desk.renameTab('t1', 'One');
    await pumpEventQueue();
    at = at.add(const Duration(seconds: 30));
    desk.renameTab('t1', 'Two');
    await pumpEventQueue();

    // Each refusal is logged; the person is told once.
    expect(log.deskWarnings, hasLength(2));
    expect(refusedNotices, 1);

    // A minute after the one shown, though not after the one kept quiet.
    at = at.add(const Duration(seconds: 31));
    backend.refusals.add(400);
    desk.renameTab('t1', 'Three');
    await pumpEventQueue();

    expect(log.deskWarnings, hasLength(3));
    expect(refusedNotices, 2);
  });

  test('a clock set back does not keep the line quiet', () async {
    var at = DateTime(2026, 12, 9, 9);
    desk = deskOver(backend, now: () => at);
    await join();
    backend.refusals.add(400);
    desk.renameTab('t1', 'One');
    await pumpEventQueue();
    expect(refusedNotices, 1);

    // The phone's clock goes back an hour, set by hand or corrected.
    at = at.subtract(const Duration(hours: 1));
    backend.refusals.add(400);
    desk.renameTab('t1', 'Two');
    await pumpEventQueue();
    expect(refusedNotices, 2);
  });

  test('a refusal that answers after a sign-out does nothing', () async {
    await join();
    final reads = backend.reads;
    backend.writeGate = Completer<void>();

    desk.renameTab('t1', 'Secret plan');
    await pumpEventQueue();
    desk.reset();
    backend.refusals.add(400);
    backend.writeGate!.complete();
    await pumpEventQueue();

    expect(refusedNotices, 0);
    expect(backend.reads, reads);
    expect(
      log.deskWarnings.where((line) => line.startsWith('write refused')),
      isEmpty,
    );
    expect(desk.tabs, isEmpty);
  });
}
