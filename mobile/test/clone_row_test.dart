// A clone tile on the desk shows on the phone too (#5664, AGENTS.md 14): in
// Find, with its tab picked, a row at the tile's place says what the clone is
// doing, with its numbers and Cancel; once its agent is made, the row is the
// agent's, in the same place.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/clone_row.dart';
import 'package:harness_mobile/phone/phone_search_controller.dart';
import 'package:harness_mobile/phone/phone_search_results.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestTimeout;

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';

/// Machine `m`, cloning for a start a Desktop made: each status and watch
/// is held until the test answers it.
class _CloneConn extends PagerConn {
  final asked = <(String, Map<String, dynamic>)>[];
  final statuses = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];
  final watches = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// How a Cancel ends without its machine's answer, while set.
  Object? cancelFails;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    asked.add((type, Map.of(payload)));
    final held = Completer<Map<String, dynamic>>();
    switch (type) {
      case 'agent_create_status':
        statuses.add((Map.of(payload), held));
        return held.future;
      case 'project_clone_watch':
        watches.add((Map.of(payload), held));
        return held.future;
      case 'project_clone_cancel' when cancelFails != null:
        return Future.error(cancelFails!);
      case 'project_clone_cancel':
        return Future.value({'cancelled': true});
    }
    return super.request(type, payload: payload, timeout: timeout);
  }

  void end() {
    for (final (_, held) in [...statuses, ...watches]) {
      if (!held.isCompleted) held.completeError(TimeoutException('ended'));
    }
  }
}

final _creationId = 'c1'.padRight(32, '0');

DeskCloneRef _clone(
  String creationId, {
  String name = 'big-repo',
  String machineId = 'm',
}) => DeskCloneRef(
  machineId: machineId,
  creationId: creationId,
  repository: 'owner/$name',
  engine: 'claude',
  index: 1,
);

DeskTab _work(List<DeskCloneRef> clones) => DeskTab(
  id: 't1',
  name: 'Work',
  nameIsCustom: true,
  panes: const [
    DeskPaneRef(machineId: 'm', agentId: 'a'),
    DeskPaneRef(machineId: 'm', agentId: 'b'),
  ],
  clones: clones,
);

Future<(AppNotifier, _CloneConn, PhoneSearchController)> _find(
  WidgetTester tester, {
  List<DeskCloneRef>? clones,
}) async {
  final conn = _CloneConn();
  final app = (await tester.runAsync(
    () => deskApp(
      conn,
      opensTerminals: false,
      tabs: [
        _work(clones ?? [_clone(_creationId)]),
      ],
    ),
  ))!;
  final search = PhoneSearchController(notifier: app, modes: false);
  addTearDown(() {
    conn.end();
    search.dispose();
    app.dispose();
  });
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: PhoneSearchResults(notifier: app, controller: search),
      ),
    ),
  );
  await tester.pump();
  // The person picks the tab.
  await tester.tap(find.text('Work'));
  await tester.pump();
  return (app, conn, search);
}

/// Find closes. Opening it reached the machines: their timers run out.
Future<void> _close(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 30));
}

/// The machine answers the status the phone asked for.
Future<void> _answer(
  WidgetTester tester,
  _CloneConn conn,
  Map<String, dynamic> answer,
) async {
  conn.statuses.single.$2.complete({'creationId': _creationId, ...answer});
  await tester.pump();
  await tester.pump();
}

/// Close on the failed row: it goes, and leaves the desk.
Future<void> _closeRow(WidgetTester tester, AppNotifier app) async {
  await tester.tap(find.text('Close'));
  await tester.pump();
  await tester.pump();
  expect(find.text('Close'), findsNothing);
  expect(deskApiOf(app).written.map((op) => op['op']), ['clone.remove']);
  expect(app.deskTabs.single.clones, isEmpty);
}

double _top(WidgetTester tester, Finder finder) => tester.getTopLeft(finder).dy;

void main() {
  testWidgets('the tab shows the clone at its place with its numbers; Cancel '
      'stops it and the row goes', (tester) async {
    final (app, conn, search) = await _find(tester);
    final row = find.text('Cloning owner/big-repo');
    expect(row, findsOneWidget);
    // Between the tab's first and second harness, where the Desktop has it.
    final rows = [
      for (final row in search.rows)
        if (row.entry case final entry?
            when entry.agent.id == 'a' || entry.agent.id == 'b')
          (entry.agent.id, row.title),
    ]..sort((x, y) => x.$1.compareTo(y.$1));
    final first = find.text(rows.first.$2).first;
    final second = find.text(rows.last.$2).first;
    expect(_top(tester, row), greaterThan(_top(tester, first)));
    expect(_top(tester, row), lessThan(_top(tester, second)));

    // The phone asks how the start goes, then follows the clone.
    expect(conn.statuses.single.$1, {'creationId': _creationId});
    conn.statuses.single.$2.complete({
      'creationId': _creationId,
      'state': 'pending',
    });
    await tester.pump();
    expect(conn.watches.single.$1, {'repositoryUrl': 'owner/big-repo'});
    conn.watches.single.$2.complete({
      'revision': 3,
      'clone': {
        'repository': 'owner/big-repo',
        'phase': 'receiving',
        'percent': 48,
        'bytes': 1300000000,
        'secondsLeft': 120,
      },
    });
    await tester.pump();
    await tester.pump();
    expect(find.text('48% · 1.3 GB · 2m left'), findsOneWidget);

    // Cancel: the machine stops it, and the row leaves the tab everywhere.
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    final cancel = conn.asked.where((a) => a.$1 == 'project_clone_cancel');
    expect(cancel.single.$2, {'repositoryUrl': 'owner/big-repo'});
    conn.statuses.last.$2.complete({
      'creationId': _creationId,
      'state': 'failed',
      'failure': {'code': 'CLONE_CANCELLED'},
    });
    await tester.pump();
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    expect(deskApiOf(app).written, [
      {
        'op': 'clone.remove',
        'tabId': 't1',
        'machineId': 'm',
        'creationId': _creationId,
      },
    ]);
    expect(app.deskTabs.single.clones, isEmpty);
    await _close(tester);
  });

  testWidgets('once its agent is made, the row is the agent\'s, at the same '
      'place', (tester) async {
    final (app, conn, _) = await _find(tester);
    expect(find.text('Cloning owner/big-repo'), findsOneWidget);
    conn.statuses.single.$2.complete({
      'creationId': _creationId,
      'state': 'created',
      'agent': {
        'id': 'big',
        'name': 'big-repo',
        'engine': 'claude',
        'terminal': {'available': true},
      },
    });
    await tester.pump();
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    expect(find.textContaining('big-repo'), findsOneWidget);
    expect(deskApiOf(app).written, [
      {
        'op': 'clone.remove',
        'tabId': 't1',
        'machineId': 'm',
        'creationId': _creationId,
      },
      {
        'op': 'pane.add',
        'tabId': 't1',
        'machineId': 'm',
        'agentId': 'big',
        'index': 1,
      },
    ]);
    expect(app.deskTabs.single.panes.map((p) => p.agentId), ['a', 'big', 'b']);
    await _close(tester);
  });

  testWidgets('a phone that hears late that the agent is made, after the '
      'person moved it to another tab, does not put it back', (tester) async {
    final (app, conn, _) = await _find(tester);
    // Meanwhile a Desktop filled the tile, and the agent was moved.
    final desk = deskApiOf(app);
    desk
      ..revision += 1
      ..tabs = [
        _work(const []),
        deskTab('t2', 'Other', ['big']),
      ];
    await _answer(tester, conn, {
      'state': 'created',
      'agent': {
        'id': 'big',
        'name': 'big-repo',
        'engine': 'claude',
        'terminal': {'available': true},
      },
    });
    expect(desk.written, isEmpty);
    expect(app.deskTabs.map((tab) => tab.tiles.length), [2, 1]);
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    await _close(tester);
  });

  testWidgets('Cancel while the agent waits for the desk: the row goes, and '
      'the agent stays out of the tab', (tester) async {
    final (app, conn, _) = await _find(tester);
    final desk = deskApiOf(app);
    final reads = desk.readGate = Completer<void>();
    await _answer(tester, conn, {
      'state': 'created',
      'agent': {
        'id': 'big',
        'name': 'big-repo',
        'engine': 'claude',
        'terminal': {'available': true},
      },
    });
    expect(find.text('Cloning owner/big-repo'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    expect(conn.asked.where((a) => a.$1 == 'project_clone_cancel'), isEmpty);
    desk.readGate = null;
    reads.complete();
    await tester.pump();
    await tester.pump(const Duration(seconds: 6));
    expect(desk.written.map((op) => op['op']), ['clone.remove']);
    expect(app.deskTabs.single.panes.map((p) => p.agentId), ['a', 'b']);
    expect(app.stateOf('m')!.agents.map((a) => a.id), contains('big'));
    await _close(tester);
  });

  testWidgets('a start that failed shows its line; Close takes the tile off '
      'the desk', (tester) async {
    final (app, conn, _) = await _find(tester);
    await _answer(tester, conn, {
      'state': 'failed',
      'failure': {'code': 'CLONE_DISK_FULL'},
    });
    expect(
      find.text("Test host's disk is full. Free some space, then retry."),
      findsOneWidget,
    );
    expect(find.text('Cancel'), findsNothing);
    await _closeRow(tester, app);
    await _close(tester);
  });

  for (final (state, line) in [
    ('missing', 'This start is no longer on Test host.'),
    (
      'unconfirmed',
      'Lost track of this start on Test host. It may be running there.',
    ),
  ]) {
    testWidgets('$state once the clone is over ends in its line, asks no '
        'more, and stays on the desk until Close', (tester) async {
      final (app, conn, _) = await _find(tester);
      Map<String, dynamic> status() => {
        'creationId': _creationId,
        'state': state,
      };
      if (state == 'unconfirmed') {
        // Its clone runs on: the numbers and Cancel stay.
        conn.statuses.single.$2.complete(status());
        await tester.pump();
        conn.watches.single.$2.complete({
          'revision': 2,
          'clone': {
            'repository': 'owner/big-repo',
            'phase': 'receiving',
            'percent': 48,
          },
        });
        await tester.pump();
        await tester.pump();
        expect(find.text('48%'), findsOneWidget);
        expect(find.text('Cancel'), findsOneWidget);
        conn.watches.last.$2.complete({'revision': 0, 'clone': null});
        await tester.pump();
      }
      conn.statuses.last.$2.complete(status());
      await tester.pump();
      await tester.pump();
      expect(find.text(line), findsOneWidget);
      expect(find.text('Cancel'), findsNothing);
      List<String> about() => [
        for (final (type, _) in conn.asked)
          if (type == 'agent_create_status' || type.startsWith('project_clone'))
            type,
      ];
      final asked = about().length;
      await tester.pump(const Duration(minutes: 1));
      expect(about(), hasLength(asked));
      expect(deskApiOf(app).written, isEmpty);
      expect(app.deskTabs.single.clones, hasLength(1));
      await _closeRow(tester, app);
      await _close(tester);
    });
  }

  testWidgets('an agent made and then gone reads as on the Desktop, with '
      'Close', (tester) async {
    final (app, conn, _) = await _find(tester);
    await _answer(tester, conn, {
      'state': 'unavailable',
      'createdAgentId': 'gone',
    });
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    expect(
      find.text('This harness started but is no longer available.'),
      findsOneWidget,
    );
    expect(conn.watches, isEmpty, reason: 'nothing is left to follow');
    await _closeRow(tester, app);
    await _close(tester);
  });

  testWidgets('an agent this phone cannot place ends in its line with Close, '
      'never a dead row', (tester) async {
    final (app, conn, _) = await _find(tester);
    // Made, with nothing of the agent this phone can read.
    await _answer(tester, conn, {'state': 'created'});
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    expect(
      find.text('This harness started but is no longer available.'),
      findsOneWidget,
    );
    await _closeRow(tester, app);
    await _close(tester);
  });

  testWidgets('a clone back on the desk beside its agent leaves; the agent '
      'stays once', (tester) async {
    final (app, conn, _) = await _find(tester);
    // `b` is the agent the clone made, filled in by a Desktop already.
    await _answer(tester, conn, {
      'state': 'created',
      'agent': {
        'id': 'b',
        'name': 'b',
        'engine': 'claude',
        'terminal': {'available': true},
      },
    });
    expect(deskApiOf(app).written.map((op) => op['op']), ['clone.remove']);
    expect(app.deskTabs.single.clones, isEmpty);
    expect(app.deskTabs.single.panes.map((p) => p.agentId), ['a', 'b']);
    await _close(tester);
  });

  testWidgets('at 390 points a failed row says its whole line, with Close '
      'beside its name; a harness row keeps one line', (tester) async {
    tester.view
      ..physicalSize = const Size(390, 844)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final (_, conn, search) = await _find(tester);
    await _answer(tester, conn, {
      'state': 'failed',
      'failure': {'code': 'CLONE_UNREACHABLE'},
    });
    RenderParagraph words(Finder text) => tester.renderObject<RenderParagraph>(
      find.descendant(of: text, matching: find.byType(RichText)),
    );
    final line = words(
      find.text(
        'Could not reach GitHub from Test host. Check the connection, then '
        'retry.',
      ),
    );
    expect(line.didExceedMaxLines, isFalse, reason: 'what to do is the end');
    expect(line.size.height, greaterThan(20), reason: 'more than one line');
    expect(
      tester.getCenter(find.text('Close')).dy,
      moreOrLessEquals(
        tester.getCenter(find.text('owner/big-repo')).dy,
        epsilon: 2,
      ),
    );
    final agent = search.rows.firstWhere((row) => row.entry?.agent.id == 'a');
    expect(words(find.text(agent.title)).maxLines, 1);
    await _close(tester);
  });

  testWidgets('a machine that is offline: Close takes the tile off the desk; '
      'back, the row has its Cancel again', (tester) async {
    final (app, conn, _) = await _find(tester);
    expect(find.text('Cancel'), findsOneWidget);
    void online(bool value) {
      app.stateOf('m')!.nodeOnline = value;
      app.notifyListeners();
    }

    online(false);
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsOneWidget);
    expect(find.text('Cancel'), findsNothing);
    expect(find.text('Close'), findsOneWidget);
    online(true);
    await tester.pump();
    expect(find.text('Cancel'), findsOneWidget);
    expect(find.text('Close'), findsNothing);
    online(false);
    await tester.pump();
    await _closeRow(tester, app);
    expect(conn.asked.where((a) => a.$1 == 'project_clone_cancel'), isEmpty);
    await _close(tester);
  });

  testWidgets('a status its machine never answers changes nothing, and an '
      'entry that left the desk is never put back', (tester) async {
    final (app, conn, _) = await _find(tester);
    conn.statuses.single.$2.completeError(TimeoutException('status'));
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsOneWidget);
    expect(find.text('Cancel'), findsOneWidget);
    expect(deskApiOf(app).written, isEmpty);
    // Closed on a Desktop.
    deskApiOf(app)
      ..tabs = [_work(const [])]
      ..revision += 1;
    await tester.runAsync(() => syncDesk(app));
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsNothing);
    await tester.runAsync(() => syncDesk(app));
    expect(deskApiOf(app).written, isEmpty);
    expect(app.deskTabs.single.clones, isEmpty);
    await _close(tester);
  });

  testWidgets('a Cancel its machine never answers becomes Close', (
    tester,
  ) async {
    final (app, conn, _) = await _find(tester);
    conn.cancelFails = const WsRequestTimeout('project_clone_cancel');
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Cloning owner/big-repo'), findsOneWidget);
    expect(deskApiOf(app).written, isEmpty);
    await _closeRow(tester, app);
    await _close(tester);
  });

  testWidgets('a connection that drops during a Cancel leaves the row its '
      'Cancel, to press again', (tester) async {
    final (app, conn, _) = await _find(tester);
    conn.cancelFails = Exception('WS disconnected');
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Close'), findsNothing);
    conn.cancelFails = null;
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    expect(
      conn.asked.where((a) => a.$1 == 'project_clone_cancel'),
      hasLength(2),
    );
    expect(deskApiOf(app).written, isEmpty);
    await _close(tester);
  });

  testWidgets('a clone of a machine this phone does not have closes', (
    tester,
  ) async {
    final (app, _, _) = await _find(
      tester,
      clones: [_clone(_creationId, machineId: 'gone')],
    );
    expect(find.text('Cancel'), findsNothing);
    await _closeRow(tester, app);
    await _close(tester);
  });

  testWidgets('21 clones drawn: 19 are followed, Cancel works on the others, '
      'and one that ends lets the next be followed', (tester) async {
    tester.view
      ..physicalSize = const Size(390, 4000)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    String id(int i) => 'c${i.toString().padLeft(2, '0')}x'.padRight(32, '0');
    final (app, conn, _) = await _find(
      tester,
      clones: [for (var i = 0; i < 21; i++) _clone(id(i), name: 'repo-$i')],
    );
    List<Object?> followed() => [
      for (final (asked, _) in conn.statuses) asked['creationId'],
    ];
    Finder row(int i) => find.ancestor(
      of: find.text('Cloning owner/repo-$i'),
      matching: find.byType(CloneRow),
    );
    expect(find.byType(CloneRow), findsNWidgets(21));
    expect(followed(), hasLength(19));
    final waiting = [
      for (var i = 0; i < 21; i++)
        if (!followed().contains(id(i))) i,
    ];

    // A row past them says its line alone, with nothing that moves, and its
    // Cancel stops its own clone.
    final (last, next) = (waiting.last, waiting.first);
    expect(
      find.descendant(
        of: row(last),
        matching: find.byType(LinearProgressIndicator),
      ),
      findsNothing,
    );
    await tester.tap(
      find.descendant(of: row(last), matching: find.text('Cancel')),
    );
    await tester.pump();
    expect(conn.asked.where((a) => a.$1 == 'project_clone_cancel').single.$2, {
      'repositoryUrl': 'owner/repo-$last',
    });
    expect(followed().last, id(last), reason: 'asked how it ended');
    conn.statuses.last.$2.complete({
      'creationId': id(last),
      'state': 'cancelled',
    });
    await tester.pump();
    await tester.pump();
    expect(find.text('Cloning owner/repo-$last'), findsNothing);
    expect(followed(), isNot(contains(id(next))));

    // One that failed is drawn still, and no longer counts.
    conn.statuses.first.$2.complete({
      'creationId': conn.statuses.first.$1['creationId'],
      'state': 'failed',
      'failure': {'code': 'CLONE_TIMEOUT'},
    });
    await tester.pump();
    await tester.pump();
    expect(find.text('Close'), findsOneWidget);
    expect(followed().last, id(next));
    expect(app.deskTabs.single.clones, hasLength(20));
    await _close(tester);
  });
}
