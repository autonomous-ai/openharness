// #5664: two and three of the person's Desktops, and the phone, on one desk.
// They start, move, add, close, cancel and retry at random while clones end,
// and every request, read and write lands and answers in a random order. Each
// seed is one such day, the same on every run. Then nobody acts any more, and:
// - the writes stop;
// - every Desktop shows the desk's tabs and tiles, in the desk's order;
// - no agent is lost, or shown twice;
// - no window closed a tab nobody closed there.
// The two-Desktop file (clone_pane_desk_test.dart) has each case by itself.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/github_repository.dart';
import 'package:harness/core/project_folder.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/clone_pane.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/harness_placement.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/desk_api.dart' show applyBackendDeskOps;
import 'swarm_state_test.dart' show createApp;

/// What a day has beside its Desktops.
class _Day {
  const _Day(
    this.name, {
    this.failed = const [],
    this.desktops = 2,
    this.phone = false,
    this.tabs = false,
    this.full = false,
    this.oldBackend = false,
    this.loses = 0,
  });

  final String name;

  /// Seeds that found a fault once, run beside the first [_first].
  final List<int> failed;
  final int desktops;

  /// The phone fills, cancels and drops clone tiles too.
  final bool phone;

  /// Tabs are opened, closed and reordered, and tiles moved between them.
  final bool tabs;

  /// A tab starts 4 tiles short of the desk's cap.
  final bool full;

  /// A backend from before clone tiles: a write naming one is refused whole.
  final bool oldBackend;

  /// How often a write is lost on its way, and as often its answer.
  final double loses;
}

const _first = 16;

const _days = [
  _Day('two Desktops', failed: [72, 147, 203, 304]),
  _Day('three Desktops', desktops: 3, failed: [192, 309, 381, 386]),
  _Day(
    'three Desktops and the phone',
    desktops: 3,
    phone: true,
    failed: [139, 158, 335],
  ),
  _Day('writes and answers lost', phone: true, loses: .1, failed: [57, 78]),
  _Day('tabs', phone: true, tabs: true),
  _Day('a full tab', full: true, failed: [49, 120, 341, 706]),
  _Day('a backend without clone tiles', oldBackend: true, failed: [26, 47, 59]),
];

/// Something on its way, a step at a time: each step of it, in order, happens
/// when its turn is drawn.
class _Job {
  _Job(this.steps);
  final List<void Function()> steps;
}

/// A start as its machine knows it.
class _Start {
  _Start(this.agent, this.repository);
  final String agent;
  final String repository;
  String state = 'pending';
}

class _World {
  _World(this.day, int seed) : random = Random(seed);

  final _Day day;
  final Random random;
  final jobs = <_Job>[];
  final log = <String>[];

  /// Set once nobody acts any more: nothing is lost from then on.
  bool calm = false;

  // The desk.
  DeskDoc doc = const DeskDoc(revision: 1, tabs: []);
  int writes = 0;
  final closedTabs = <String>{};

  /// The tabs a person closed, or whose last tile they closed, by window.
  final pressed = <(String, String)>{};
  final faults = <String>[];

  // The machine.
  final starts = <String, _Start>{};
  final creates = <String, Completer<Map<String, dynamic>>>{};
  final watches = <(String, Completer<Map<String, dynamic>>)>[];

  Map<String, dynamic> desk() => jsonDecode(
    jsonEncode({
      'revision': doc.revision,
      'tabs': [for (final tab in doc.tabs) tab.toJson()],
    }),
  ) as Map<String, dynamic>;

  void apply(String who, List<Map<String, dynamic>> ops) {
    for (final op in ops) {
      if (op['op'] != 'tab.close') continue;
      closedTabs.add('${op['id']}');
      if (!pressed.contains((who, op['id']))) {
        faults.add('$who closed tab ${op['id']}, where nobody did');
      }
    }
    doc = DeskDoc(
      revision: doc.revision + 1,
      tabs: applyBackendDeskOps(doc.tabs, ops),
    );
  }

  /// [answer] a moment after [happens], each in its turn.
  Future<T> later<T>(T Function() happens) {
    final answered = Completer<T>();
    late T answer;
    jobs.add(_Job([() => answer = happens(), () => answered.complete(answer)]));
    return answered.future;
  }

  void step() {
    if (jobs.isEmpty) return;
    final job = jobs[random.nextInt(jobs.length)];
    job.steps.removeAt(0)();
    if (job.steps.isEmpty) jobs.remove(job);
  }

  Map<String, dynamic> status(String id) => {
    'creationId': id,
    ...switch (starts[id]?.state) {
      null => {'state': 'missing'},
      'created' => {
        'state': 'created',
        'agent': {
          'id': starts[id]!.agent,
          'name': 'n',
          'engine': 'codex',
          'terminalAvailable': true,
        },
      },
      'failed' => {
        'state': 'failed',
        'failure': {'code': 'CLONE_UNREACHABLE'},
      },
      'cancelled' => {
        'state': 'failed',
        'failure': {'code': 'CLONE_CANCELLED'},
      },
      _ => {'state': 'pending'},
    },
  };

  Map<String, dynamic>? watched(String repository) {
    final start = starts.values
        .where((start) => start.repository == repository)
        .lastOrNull;
    if (start == null || start.state == 'pending') return null;
    final phase = start.state == 'created' ? 'done' : start.state;
    return {
      'revision': 2,
      'clone': {'phase': phase},
    };
  }

  void end(String id, String state) {
    final start = starts[id]!;
    if (start.state != 'pending') return;
    start.state = state;
    log.add('$id (${start.agent}) $state');
    final create = creates.remove(id)!;
    jobs.add(_Job([() => create.complete(status(id))]));
    for (final watch in watches.toList()) {
      if (watch.$1 != start.repository) continue;
      watches.remove(watch);
      final answer = watched(start.repository)!;
      jobs.add(_Job([() => watch.$2.complete(answer)]));
    }
  }
}

/// The desk, as one screen reaches it.
class _Api extends ApiClient {
  _Api(this.world, this.who)
    : super(config: AppConfig.dev, session: AuthSession());

  final _World world;
  final String who;

  @override
  Future<Map<String, dynamic>?> desk() => world.later(world.desk);

  @override
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) {
    world.writes++;
    final sent = (jsonDecode(jsonEncode(ops)) as List)
        .cast<Map<String, dynamic>>();
    world.log.add('$who writes ${[for (final op in sent) _said(op)]}');
    final names = sent.any(
      (op) =>
          '${op['op']}'.startsWith('clone.') ||
          (op['tabs'] as List? ?? const []).any(
            (tab) => (tab as Map).containsKey('clones'),
          ),
    );
    final answered = Completer<Map<String, dynamic>?>();
    void fails(Object error, {bool lands = false}) => world.jobs.add(
      _Job([
        if (lands) () => world.apply(who, sent),
        () => answered.completeError(error),
      ]),
    );
    final luck = world.calm ? 1.0 : world.random.nextDouble();
    if (world.day.oldBackend && names) {
      fails(ApiException('refused', status: 400));
    } else if (luck < world.day.loses) {
      fails(Exception('lost'));
    } else if (luck < world.day.loses * 2) {
      fails(Exception('answer lost'), lands: true);
    } else {
      return world.later(() {
        world.apply(who, sent);
        return world.desk();
      });
    }
    return answered.future;
  }

  static String _said(Map<String, dynamic> op) => [
    op['op'],
    ?(op['agentId'] ?? op['creationId'] ?? op['id']),
    ?op['index'],
  ].join(' ');

  @override
  Future<Map<String, dynamic>?> readAgentMessageTabs() async => null;
}

/// The machine that clones, as one screen reaches it.
class _Machine extends WsConn {
  _Machine(this.world)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final _World world;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    final id = '${payload['creationId']}';
    final url = payload['repositoryUrl'];
    final repository = url == null
        ? ''
        : GitHubRepository.parse('$url')!.slug.split('/').last;
    switch (type) {
      case 'agent_create':
        // It may land after the status asked beside it.
        final create = Completer<Map<String, dynamic>>();
        world.jobs.add(
          _Job([
            () {
              world.starts[id] = _Start('g$repository', repository);
              world.creates[id] = create;
            },
          ]),
        );
        return create.future;
      case 'agent_create_status':
        return world.later(() => world.status(id));
      case 'project_clone_watch':
        if (world.watched(repository) case final over?) {
          return world.later(() => over);
        }
        final watch = Completer<Map<String, dynamic>>();
        world.watches.add((repository, watch));
        return watch.future;
      case 'project_clone_cancel':
        return world.later(() {
          final running = [
            for (final MapEntry(:key, :value) in world.starts.entries)
              if (value.repository == repository && value.state == 'pending')
                key,
          ];
          for (final id in running) {
            world.end(id, 'cancelled');
          }
          return {'cancelled': running.isNotEmpty};
        });
    }
    return Future.value(switch (type) {
      'engines_probe' => {'engines': []},
      'dsh_list' => {'dsh': []},
      'codex_profiles_list' => {'profiles': []},
      'fs_list_dir' => {'path': '/home/dev', 'entries': []},
      _ => const {},
    });
  }
}

/// The phone, by what it writes (`mobile/lib/state/phone_desk.dart`): it reads
/// the desk, then a clone tile it knows the end of leaves every tab that holds
/// it, its agent in its place.
class _Phone {
  _Phone(this.world) : api = _Api(world, 'phone');
  final _World world;
  final _Api api;
  bool busy = false;

  Future<void> act() async {
    if (busy) return;
    busy = true;
    try {
      final doc = DeskDoc.fromJson(await api.desk())!;
      for (final tab in doc.tabs) {
        for (final clone in tab.clones) {
          final start = world.starts[clone.creationId];
          if (start == null || start.state == 'failed') continue;
          if (start.state == 'pending') {
            if (world.random.nextInt(4) > 0) continue;
            world.log.add('the phone cancels ${start.repository}');
            world.end(clone.creationId, 'cancelled');
          }
          await api.deskOps([
            {'op': 'clone.remove', 'tabId': tab.id, ...clone.idJson},
            if (start.state == 'created')
              {
                'op': 'pane.add',
                'tabId': tab.id,
                'machineId': 'm',
                'agentId': start.agent,
                'index': tab.tiles
                    .takeWhile((tile) => tile.key != clone.key)
                    .whereType<DeskPaneRef>()
                    .length,
              },
          ]);
          return;
        }
      }
    } catch (_) {
      // Lost: the next time it acts it reads the desk again.
    } finally {
      busy = false;
    }
  }
}

const _one = '11111111111111111111111111111111';
const _two = '22222222222222222222222222222222';

String _nameOf(TerminalPane pane) =>
    pane.agentId ?? 'clone ${pane.clone?.creationId}';

/// A day at the Desktops; what went wrong, or null.
class _Run {
  _Run(this.tester, this.day, int seed) : world = _World(day, seed);

  final WidgetTester tester;
  final _Day day;
  final _World world;
  final desktops = <String, AppNotifier>{};

  /// Every tab each tile was ever shown in, by its name.
  final seenIn = <String, Set<String>>{};
  final placed = <String>{};

  /// Closed by hand: an agent, or a clone tile with nothing left to stop: a
  /// failed one (or one retried), or one whose agent waited for the desk.
  final closed = <String>{};

  /// The windows a tile was moved to another tab in. Two at once may put an
  /// agent in two tabs, as ever: each writes its own add and remove.
  final carriers = <String, Set<String>>{};
  int _agents = 200, _repositories = 0;

  Random get random => world.random;
  T _pick<T>(List<T> of) => of[random.nextInt(of.length)];

  Future<String?> run() async {
    DeskPaneRef agent(String id) {
      placed.add(id);
      return DeskPaneRef(machineId: 'm', agentId: id);
    }

    world.doc = DeskDoc(
      revision: 1,
      tabs: [
        DeskTab(
          id: _one,
          name: 'One',
          nameIsCustom: true,
          panes: [
            for (var i = 0; i < (day.full ? deskMaxPanes - 4 : 3); i++)
              agent('a$i'),
          ],
        ),
        DeskTab(
          id: _two,
          name: 'Two',
          nameIsCustom: true,
          panes: [agent('a198'), agent('a199')],
        ),
      ],
    );
    for (final who in ['A', 'B', 'C'].take(day.desktops)) {
      final app = createApp(
        connectionForTest: (_) => _Machine(world),
        agents: 260,
      )..api = _Api(world, who);
      app.machineStates['m']!.nodeOnline = null;
      desktops[who] = app;
      unawaited(app.deskStartForTest());
    }
    await _settle();
    final phone = _Phone(world);
    for (var step = 0; step < 60; step++) {
      switch (random.nextInt(100)) {
        case < 30:
          _press();
        case < 70:
          world.step();
        case < 85:
          unawaited(_pick(desktops.values.toList()).deskFetchForTest());
        case < 92:
          final pending = world.creates.keys.toList();
          if (pending.isEmpty) break;
          world.end(
            _pick(pending),
            random.nextInt(4) == 0 ? 'failed' : 'created',
          );
        case < 98:
          if (day.phone) unawaited(phone.act());
        default:
          await tester.pump(const Duration(seconds: 7));
      }
      await tester.pump();
      _look();
    }

    // Nobody acts now.
    world.calm = true;
    var writes = 0;
    for (var round = 0; round < 8; round++) {
      writes = world.writes;
      await _settle();
      await tester.pump(const Duration(minutes: 1));
      await _settle();
      for (final app in desktops.values) {
        unawaited(app.deskFetchForTest());
        await _settle();
      }
    }
    _look();
    if (world.writes != writes) world.faults.add('the writes do not stop');
    _compare();
    _count();

    // The windows close, and every timer theirs runs out.
    for (final held in [
      ...world.creates.values,
      for (final (_, watch) in world.watches) watch,
    ]) {
      held.completeError(TimeoutException('ended'));
    }
    await tester.pump();
    for (final app in desktops.values) {
      app.dispose();
    }
    await tester.pump(const Duration(minutes: 1));
    if (world.faults.isEmpty) return null;
    return [...world.faults.toSet(), ...world.log].join('\n');
  }

  Future<void> _settle() async {
    for (var i = 0; i < 400 && world.jobs.isNotEmpty; i++) {
      world.step();
      await tester.pump();
    }
  }

  /// A person at one of the Desktops does one thing.
  void _press() {
    final who = _pick(desktops.keys.toList());
    final app = desktops[who]!;
    final tabs = app.swarms.where((tab) => isDeskId(tab.id)).toList();
    if (tabs.isEmpty) return;
    final full = tabs.where((tab) => tab.id == _one && day.full).firstOrNull;
    final tab = full != null && random.nextInt(5) > 0 ? full : _pick(tabs);
    final room = tab.panes.length < deskMaxPanes;
    void says(String what) => world.log.add('$who $what');
    app.selectSwarm(tab.id);
    switch (random.nextInt(day.tabs ? 100 : 88)) {
      case < 33 when tab.panes.length > 1:
        final pane = _pick(tab.panes);
        final by = random.nextInt(5) - 2;
        says('moves ${_nameOf(pane)} by $by');
        app.focusPane(pane.id);
        app.movePaneBy(by);
      case < 46 when room && _agents < 260:
        final agent = 'a${_agents++}';
        says('adds $agent');
        placed.add(agent);
        (seenIn[agent] ??= {}).add(tab.id);
        unawaited(app.assignAgentToPane(null, 'm', agent, swarmId: tab.id));
      case < 70 when room && _repositories < 12:
        final repository = 'r${_repositories++}';
        final newTab = day.tabs && random.nextInt(5) == 0;
        says('starts $repository${newTab ? ' in a new tab' : ''}');
        unawaited(
          app.createAgent(
            'm',
            engine: 'codex',
            folder: '',
            projectFolder: ProjectFolderRequest.remote(
              GitHubRepository.parse('owner/$repository')!,
            ),
            swarmId: tab.id,
            placement: newTab ? HarnessPlacement.newTab : null,
          ),
        );
      case < 78 when tab.panes.length > 1:
        final agents = tab.panes.where((pane) => pane.agentId != null);
        if (agents.isEmpty) return;
        final pane = _pick(agents.toList());
        says('closes ${pane.agentId}');
        closed.add(pane.agentId!);
        unawaited(app.closePane(pane.id, swarmId: tab.id));
      case >= 78 && < 88:
        final clones = tab.panes.where((pane) => pane.clone != null);
        if (clones.isEmpty) return;
        final pane = _pick(clones.toList());
        final follow = app.cloneFollow(pane.id);
        final failed = follow?.failure != null;
        if (follow?.stoppable != true) closed.add(_nameOf(pane));
        if (failed && pane.clone!.startedHere && random.nextBool()) {
          says('retries ${_nameOf(pane)}');
          app.retryClonePane(pane.id);
        } else if (day.tabs || tab.panes.length > 1) {
          says('presses × on ${_nameOf(pane)}');
          world.pressed.add((who, tab.id));
          unawaited(app.requestClosePane(pane.id));
        }
      case >= 88 && < 92 when tabs.length > 1:
        says('closes tab ${tab.id}');
        world.pressed.add((who, tab.id));
        unawaited(app.closeSwarm(tab.id));
      case >= 92 && < 97 when tabs.length > 1 && tab.panes.length > 1:
        final pane = _pick(tab.panes);
        final to = _pick(tabs.where((other) => other != tab).toList());
        says('moves ${_nameOf(pane)} to tab ${to.id}');
        (carriers[_nameOf(pane)] ??= {}).add(who);
        app.movePaneToSwarm(
          pane.id,
          to.id,
          sourceSwarmId: tab.id,
          follow: false,
        );
      case >= 97:
        app.reorderSwarm(tab.id, random.nextInt(tabs.length));
    }
  }

  /// No tab shows a tile twice, at any moment.
  void _look() {
    for (final MapEntry(key: who, value: app) in desktops.entries) {
      for (final tab in app.swarms) {
        final shown = <String>{};
        for (final pane in tab.panes) {
          final name = _nameOf(pane);
          (seenIn[name] ??= {}).add(tab.id);
          if (!shown.add(name)) {
            world.faults.add('$who shows $name twice in tab ${tab.id}');
          }
        }
      }
    }
  }

  /// Every Desktop shows the desk.
  void _compare() {
    final desk = {for (final tab in world.doc.tabs) tab.id: tab};
    for (final MapEntry(key: who, value: app) in desktops.entries) {
      final tabs = app.swarms.where(
        (tab) => isDeskId(tab.id) || desk.containsKey(tab.id),
      );
      final ids = [for (final tab in tabs) tab.id];
      if ('$ids' != '${desk.keys.toList()}') {
        world.faults.add('$who has tabs $ids, the desk ${desk.keys.toList()}');
      }
      for (final tab in tabs) {
        // A tile the desk does not take is its window's alone.
        final mine = [
          for (final pane in tab.panes)
            if (pane.clone?.onDesk != CloneOnDesk.refused) _nameOf(pane),
        ];
        final theirs = [
          for (final tile in desk[tab.id]?.tiles ?? const <DeskTileRef>[])
            switch (tile) {
              DeskPaneRef() => tile.agentId,
              DeskCloneRef() => 'clone ${tile.creationId}',
            },
        ];
        if ('$mine' != '$theirs') {
          world.faults.add('$who has ${tab.id} as $mine, the desk $theirs');
        }
      }
    }
  }

  /// Every agent is on the desk once, and every clone that has none is a tile
  /// somewhere, but for what a person closed or the cap kept out.
  void _count() {
    final onDesk = [
      for (final tab in world.doc.tabs)
        for (final pane in tab.panes) pane.agentId,
    ];
    for (final agent in onDesk.toSet()) {
      if (onDesk.where((id) => id == agent).length > 1 &&
          (carriers[agent] ?? const {}).length < 2) {
        world.faults.add('$agent is in two tabs');
      }
    }
    bool gone(String name) =>
        closed.contains(name) ||
        (seenIn[name] ?? const {}).any(world.closedTabs.contains);
    for (final agent in placed) {
      if (onDesk.contains(agent) || gone(agent)) continue;
      if (day.full && int.parse(agent.substring(1)) >= 200) continue;
      world.faults.add('$agent is lost');
    }
    final tiles = {
      for (final app in desktops.values)
        for (final pane in app.allPanes) _nameOf(pane),
    };
    for (final MapEntry(key: id, value: start) in world.starts.entries) {
      final tile = 'clone $id';
      if (start.state == 'cancelled' || gone(tile) || gone(start.agent)) {
        continue;
      }
      if (start.state == 'created') {
        if (day.full || onDesk.contains(start.agent)) continue;
        world.faults.add('${start.agent} is lost');
      } else if (!tiles.contains(tile)) {
        world.faults.add('$tile (${start.state}) is lost');
      }
    }
  }
}

void main() {
  for (final day in _days) {
    testWidgets('${day.name}: nothing is lost, doubled or closed unasked, and '
        'every Desktop ends as the desk', (tester) async {
      for (final seed in [for (var i = 0; i < _first; i++) i, ...day.failed]) {
        expect(
          await _Run(tester, day, seed).run(),
          isNull,
          reason: '${day.name}, seed $seed',
        );
      }
    });
  }
}
