/// The desk: the account's tabs, the same on every computer.
///
/// The backend holds one document per user — `{ revision, tabs[] }`, each tab
/// `{ id, name, nameIsCustom?, panes: [{machineId, agentId}], clones? }`, the
/// clones being its tiles still cloning a repository for their agent — and changes it
/// through small idempotent ops (backend `lib/desk.ts` is the authority; the
/// copy of its rules here is for optimistic re-application only). This file is
/// the pure half: what a tab looks like on the wire, how two snapshots differ
/// as ops, and how ops apply to a snapshot. `AppNotifier` owns the other half —
/// turning `swarms` into a snapshot and a snapshot back into `swarms`.
///
/// What is NOT on the desk, by decision (owner, 2026-09-21): the active tab,
/// focus, zoom, pinned slots, composer visibility, drafts, Recently Closed,
/// the Store tab and orchestrator tabs. Pane order, presets and divider
/// proportions are shared; viewport dimensions and terminal metrics stay local.
library;

import 'dart:convert';
import 'dart:math';

/// The one cap on a tab: the most panes it holds, signed in or out, mirroring
/// the backend's `DESK_MAX_PANES` (the desk drops a `pane.add` past it) and
/// the phone's `deskMaxPanes`. A tab counts its tiles, harnesses and viewers
/// alike, so the desk's count of harnesses never binds first. A ceiling, not
/// a target: every terminal keeps its floor of 40 columns and 12 rows and the
/// pane area scrolls past it. ⌘1–⌘9 select tabs, not panes, so the digits do
/// not bound it.
const int deskMaxPanes = 128;

/// The most tiles a tab lays out with the whole Layout palette or sizes by
/// hand, mirroring the backend's `DESK_MAX_ARRANGED_TILES`. Past it a tab is
/// Main left or List and keeps no arrangement, which the desk could not carry
/// anyway: 16 arrangements of 128 tiles a tab would put a full seed over the
/// 2 MiB body bound ([deskWriteMaxBytes]).
const int deskMaxArrangedTiles = 20;

/// The most ops one desk write carries: the backend's `deskOpsBodySchema`
/// takes `.max(200)` (`backend/src/lib/desk.ts`) and refuses the whole write
/// past it.
const int deskWriteMaxOps = 200;

/// The most bytes one desk write's body may hold: the bound on
/// `POST /api/desk/ops` in the daemon's route table (`maxBodyBytes` in
/// `cli/src/core/api.ts`) and in the backend (`OPS_BODY_LIMIT` in
/// `backend/src/routes/desk.ts`), from #4963. A copy, held to both by
/// `mobile/test/desk_write_bound_test.dart`.
const int deskWriteMaxBytes = 2 * 1024 * 1024;

/// How many refused ops a window remembers ([DeskSyncState.refused]), the
/// oldest forgotten first: enough for any one session's refusals, bounded so a
/// stream of them cannot grow it.
const int deskRefusedMemory = 50;

/// How many ops from the front of [pending] the next desk write carries: as
/// many as fit [maxOps] and a body (`{"ops":[…]}`, UTF-8 JSON as Dio sends it)
/// of at most [maxBytes]. 0 for an empty queue, else at least 1: an op over
/// the bound on its own goes alone, and its refusal is handled as any other.
int deskWriteLength(
  List<Map<String, dynamic>> pending, {
  int maxOps = deskWriteMaxOps,
  int maxBytes = deskWriteMaxBytes,
}) {
  if (pending.isEmpty) return 0;
  // `{"ops":[` and `]}`.
  var bytes = 10 + utf8.encode(jsonEncode(pending.first)).length;
  var count = 1;
  while (count < pending.length && count < maxOps) {
    // A comma before each op after the first.
    final next = bytes + 1 + utf8.encode(jsonEncode(pending[count])).length;
    // A body of exactly the bound goes: the daemon and Fastify refuse only
    // what is over it.
    if (next > maxBytes) break;
    bytes = next;
    count++;
  }
  return count;
}

/// One tile of a tab on the desk: an agent ([DeskPaneRef]), or a start from
/// a repository still cloning for its agent ([DeskCloneRef]).
sealed class DeskTileRef {
  const DeskTileRef();
  String get machineId;

  /// One per tile in a tab; an agent's and a clone's never meet.
  String get key;
}

class DeskPaneRef extends DeskTileRef {
  const DeskPaneRef({required this.machineId, required this.agentId});
  @override
  final String machineId;
  final String agentId;

  @override
  String get key => '$machineId\u0000$agentId';

  Map<String, dynamic> toJson() => {'machineId': machineId, 'agentId': agentId};

  static DeskPaneRef? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final machineId = raw['machineId'];
    final agentId = raw['agentId'];
    if (machineId is! String || machineId.isEmpty) return null;
    if (agentId is! String || agentId.isEmpty) return null;
    return DeskPaneRef(machineId: machineId, agentId: agentId);
  }

  @override
  bool operator ==(Object other) =>
      other is DeskPaneRef &&
      other.machineId == machineId &&
      other.agentId == agentId;

  @override
  int get hashCode => Object.hash(machineId, agentId);
}

final _creationIdShape = RegExp(r'^[A-Za-z0-9_-]{16,96}$');
final _repositoryShape = RegExp(
  r'^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$',
);
final _engineShape = RegExp(r'^[A-Za-z0-9._-]{1,64}$');

/// A clone tile's [DeskTileRef.key].
String deskCloneKey(String machineId, String creationId) =>
    '$machineId\u0000clone\u0000$creationId';

/// A start from a repository whose agent does not exist yet (#5664): the
/// tile that clones, on the desk so every computer and the phone show it,
/// until its agent fills it. [index] is its place among the tab's tiles,
/// agents and clones together ([DeskTab.tiles]). The backend's
/// `deskCloneSchema`: only `owner/name`, never the address or the task.
class DeskCloneRef extends DeskTileRef {
  const DeskCloneRef({
    required this.machineId,
    required this.creationId,
    required this.repository,
    required this.engine,
    required this.index,
  });
  @override
  final String machineId;
  final String creationId, repository, engine;
  final int index;

  @override
  String get key => deskCloneKey(machineId, creationId);

  Map<String, dynamic> toJson() => {
    'machineId': machineId,
    'creationId': creationId,
    'repository': repository,
    'engine': engine,
    'index': index,
  };

  /// What `clone.move` and `clone.remove` name it by.
  Map<String, dynamic> get idJson => {
    'machineId': machineId,
    'creationId': creationId,
  };

  DeskCloneRef at(int index) => DeskCloneRef(
    machineId: machineId,
    creationId: creationId,
    repository: repository,
    engine: engine,
    index: index,
  );

  static DeskCloneRef? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final machineId = raw['machineId'];
    final creationId = raw['creationId'];
    final repository = raw['repository'];
    final engine = raw['engine'];
    final index = raw['index'];
    if (machineId is! String || machineId.isEmpty) return null;
    if (creationId is! String || !_creationIdShape.hasMatch(creationId)) {
      return null;
    }
    if (repository is! String ||
        !_repositoryShape.hasMatch(repository) ||
        repository.endsWith('/.') ||
        repository.endsWith('/..')) {
      return null;
    }
    if (engine is! String || !_engineShape.hasMatch(engine)) return null;
    if (index is! int || index < 0 || index > deskMaxPanes) return null;
    return DeskCloneRef(
      machineId: machineId,
      creationId: creationId,
      repository: repository,
      engine: engine,
      index: index,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is DeskCloneRef &&
      other.machineId == machineId &&
      other.creationId == creationId &&
      other.repository == repository &&
      other.engine == engine &&
      other.index == index;

  @override
  int get hashCode =>
      Object.hash(machineId, creationId, repository, engine, index);
}

/// How a tab's tiles are laid out, the same on every computer (owner,
/// 2026-09-22: "máy kia không có layout"). `presets` is pane count → the named
/// shape's id; `sizes` is the window's arrangement keys → tiles as fractions of
/// the canvas, which is what lets a window of any size draw them. Kept as the
/// wire's JSON: the window turns it into `presets`/`paneSizes` and back.
/// `sizes["N:manual"]` is the common desktop/hn geometry: ordered
/// [left, top, right, bottom] slots corresponding to the tab's pane references.
/// Explicit edits replace it; a viewport resize only scales it. Older render
/// keys and presets remain readable for migration.
class DeskLayout {
  const DeskLayout({this.presets = const {}, this.sizes = const {}});
  final Map<String, String> presets;
  final Map<String, List<List<double>>> sizes;

  bool get isEmpty => presets.isEmpty && sizes.isEmpty;

  Map<String, dynamic> toJson() => {
    if (presets.isNotEmpty) 'presets': Map<String, String>.from(presets),
    if (sizes.isNotEmpty)
      'sizes': {
        for (final e in sizes.entries)
          e.key: [
            for (final tile in e.value) [...tile],
          ],
      },
  };

  static DeskLayout? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final presets = <String, String>{};
    if (raw['presets'] is Map) {
      for (final e in (raw['presets'] as Map).entries) {
        if (e.key is String && e.value is String) presets[e.key] = e.value;
      }
    }
    final sizes = <String, List<List<double>>>{};
    if (raw['sizes'] is Map) {
      for (final e in (raw['sizes'] as Map).entries) {
        if (e.key is! String || e.value is! List) continue;
        final tiles = <List<double>>[];
        for (final tile in e.value as List) {
          if (tile is! List || tile.length != 4 || tile.any((v) => v is! num)) {
            tiles.clear();
            break;
          }
          tiles.add([for (final v in tile) (v as num).toDouble()]);
        }
        if (tiles.isNotEmpty) sizes[e.key] = tiles;
      }
    }
    return DeskLayout(presets: presets, sizes: sizes);
  }

  /// The comparison the diff makes: the JSON, key order fixed.
  String get fingerprint => _canonical(toJson());

  static String _canonical(Object? value) {
    if (value is Map) {
      final keys = value.keys.map((k) => k.toString()).toList()..sort();
      return '{${keys.map((k) => '$k:${_canonical(value[k])}').join(',')}}';
    }
    if (value is List) return '[${value.map(_canonical).join(',')}]';
    return '$value';
  }
}

class DeskTab {
  const DeskTab({
    required this.id,
    required this.name,
    this.nameIsCustom = false,
    this.panes = const [],
    this.layout,
    this.clones = const [],
  });
  final String id;
  final String name;
  final bool nameIsCustom;
  final List<DeskPaneRef> panes;
  final DeskLayout? layout;

  /// The tab's tiles still cloning for their agent (#5664). Apart from
  /// [panes], which stay agents only, so an older app reads the tab as ever.
  final List<DeskCloneRef> clones;

  DeskTab copyWith({
    String? name,
    bool? nameIsCustom,
    List<DeskPaneRef>? panes,
    DeskLayout? layout,
    List<DeskCloneRef>? clones,
  }) => DeskTab(
    id: id,
    name: name ?? this.name,
    nameIsCustom: nameIsCustom ?? this.nameIsCustom,
    panes: panes ?? this.panes,
    layout: layout ?? this.layout,
    clones: clones ?? this.clones,
  );

  /// The tab's tiles in order: its agents, each clone at its index (lowest
  /// first, at the end past them).
  List<DeskTileRef> get tiles => _tiles(panes, clones);

  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    if (nameIsCustom) 'nameIsCustom': true,
    'panes': [for (final p in panes) p.toJson()],
    if (layout != null && !layout!.isEmpty) 'layout': layout!.toJson(),
    if (clones.isNotEmpty) 'clones': [for (final c in clones) c.toJson()],
  };

  static DeskTab? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final name = raw['name'];
    if (id is! String || id.isEmpty || name is! String) return null;
    final panes = <DeskPaneRef>[];
    final seen = <String>{};
    if (raw['panes'] is List) {
      for (final item in raw['panes'] as List) {
        final pane = DeskPaneRef.fromJson(item);
        if (pane != null && seen.add(pane.key)) panes.add(pane);
      }
    }
    return DeskTab(
      id: id,
      name: name,
      nameIsCustom: raw['nameIsCustom'] == true,
      panes: panes,
      layout: DeskLayout.fromJson(raw['layout']),
      clones: _clonesFrom(raw['clones']),
    );
  }
}

String _layoutFingerprint(DeskLayout? layout) =>
    layout == null || layout.isEmpty ? '' : layout.fingerprint;

/// A tab's clones as read: each start once (the first), malformed ones left
/// out.
List<DeskCloneRef> _clonesFrom(Object? raw) {
  if (raw is! List) return const [];
  final clones = <DeskCloneRef>[];
  final seen = <String>{};
  for (final item in raw) {
    final clone = DeskCloneRef.fromJson(item);
    if (clone != null && seen.add(clone.key)) clones.add(clone);
  }
  return clones;
}

List<DeskTileRef> _tiles(List<DeskPaneRef> panes, List<DeskCloneRef> clones) {
  final tiles = <DeskTileRef>[...panes];
  final placed = [...clones]..sort((a, b) => a.index.compareTo(b.index));
  for (final clone in placed) {
    tiles.insert(clone.index.clamp(0, tiles.length), clone);
  }
  return tiles;
}

class DeskDoc {
  const DeskDoc({required this.revision, required this.tabs});
  final int revision;
  final List<DeskTab> tabs;

  static DeskDoc? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final revision = raw['revision'];
    if (revision is! int) return null;
    final tabs = <DeskTab>[];
    final seen = <String>{};
    if (raw['tabs'] is List) {
      for (final item in raw['tabs'] as List) {
        final tab = DeskTab.fromJson(item);
        if (tab != null && seen.add(tab.id)) tabs.add(tab);
      }
    }
    return DeskDoc(revision: revision, tabs: tabs);
  }
}

/// A desk id: a tab that has been on the desk (or is bound for it) carries a
/// random 128-bit id, never the per-window `swarm-N` two computers would both
/// mint. `isDeskId` is how a restored layout from before the desk is told apart.
String newDeskId() {
  final random = Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}

final _deskIdShape = RegExp(r'^[0-9a-f]{32}$');
bool isDeskId(String id) => _deskIdShape.hasMatch(id);

/// A shared tab's id, as the daemon's `roster.ts` schema accepts it (24
/// hex). It is never a desk tab's id: a member's desk tab is derived from it
/// (`memberDeskTabId`, 1c R1), a desk id in shape.
final _sharedTabIdShape = RegExp(r'^[0-9a-f]{24}$');
bool isSharedTabId(String id) => _sharedTabIdShape.hasMatch(id);

/// The ops that turn [before] into [after], in an order the backend applies
/// left to right: closes first, then creates, then renames and pane changes,
/// then order. Names are compared only where the person named the tab —
/// a derived name is each window's own to derive.
List<Map<String, dynamic>> deskDiff(List<DeskTab> before, List<DeskTab> after) {
  final ops = <Map<String, dynamic>>[];
  final beforeById = {for (final t in before) t.id: t};
  final afterById = {for (final t in after) t.id: t};

  for (final old in before) {
    if (!afterById.containsKey(old.id)) {
      ops.add({'op': 'tab.close', 'id': old.id});
    }
  }
  for (var i = 0; i < after.length; i++) {
    final tab = after[i];
    if (beforeById.containsKey(tab.id)) continue;
    ops.add({
      'op': 'tab.create',
      'id': tab.id,
      'name': tab.name,
      if (tab.nameIsCustom) 'nameIsCustom': true,
      'index': i,
    });
    for (var j = 0; j < tab.panes.length; j++) {
      ops.add({
        'op': 'pane.add',
        'tabId': tab.id,
        ...tab.panes[j].toJson(),
        'index': j,
      });
    }
    if (tab.layout != null && !tab.layout!.isEmpty) {
      ops.add({
        'op': 'tab.layout',
        'id': tab.id,
        'layout': tab.layout!.toJson(),
      });
    }
    for (final clone in tab.clones) {
      ops.add({'op': 'clone.add', 'tabId': tab.id, ...clone.toJson()});
    }
  }
  for (final tab in after) {
    final old = beforeById[tab.id];
    if (old == null) continue;
    if (tab.nameIsCustom && (tab.name != old.name || !old.nameIsCustom)) {
      ops.add({
        'op': 'tab.rename',
        'id': tab.id,
        'name': tab.name,
        'nameIsCustom': true,
      });
    }
    // The layout travels whole: one drag on this computer is the layout on the others.
    if (_layoutFingerprint(tab.layout) != _layoutFingerprint(old.layout)) {
      ops.add({
        'op': 'tab.layout',
        'id': tab.id,
        'layout': (tab.layout ?? const DeskLayout()).toJson(),
      });
    }
    // A clone leaves before any pane lands: its agent filling it is one more
    // pane in a tab that may be full.
    final newClones = {for (final c in tab.clones) c.key: c};
    final oldClones = {for (final c in old.clones) c.key: c};
    for (final clone in old.clones) {
      if (!newClones.containsKey(clone.key)) {
        ops.add({'op': 'clone.remove', 'tabId': tab.id, ...clone.idJson});
      }
    }
    final oldKeys = old.panes.map((p) => p.key).toSet();
    final newKeys = tab.panes.map((p) => p.key).toSet();
    for (final p in old.panes) {
      if (!newKeys.contains(p.key)) {
        ops.add({'op': 'pane.remove', 'tabId': tab.id, ...p.toJson()});
      }
    }
    for (var j = 0; j < tab.panes.length; j++) {
      final p = tab.panes[j];
      if (!oldKeys.contains(p.key)) {
        ops.add({'op': 'pane.add', 'tabId': tab.id, ...p.toJson(), 'index': j});
      }
    }
    // Order among the panes both sides have: move the ones out of place.
    final kept = old.panes
        .where((p) => newKeys.contains(p.key))
        .map((p) => p.key)
        .toList();
    final wanted = tab.panes
        .where((p) => oldKeys.contains(p.key))
        .map((p) => p.key)
        .toList();
    if (!_sameOrder(kept, wanted)) {
      for (var j = 0; j < tab.panes.length; j++) {
        if (oldKeys.contains(tab.panes[j].key)) {
          ops.add({
            'op': 'pane.move',
            'tabId': tab.id,
            ...tab.panes[j].toJson(),
            'index': j,
          });
        }
      }
    }
    // The clones: the new ones placed, then the kept ones moved, where the
    // order the desk would show differs. The order, not the number: an agent
    // that left changes a clone's number and not its place.
    final placed = [
      for (final clone in tab.clones)
        if (!oldClones.containsKey(clone.key)) clone,
    ];
    for (final clone in placed) {
      ops.add({'op': 'clone.add', 'tabId': tab.id, ...clone.toJson()});
    }
    final shown = _tiles(tab.panes, [
      for (final clone in old.clones)
        if (newClones.containsKey(clone.key)) clone,
      ...placed,
    ]);
    if (!_sameOrder(
      [for (final tile in shown) tile.key],
      [for (final tile in tab.tiles) tile.key],
    )) {
      for (final clone in tab.clones) {
        if (oldClones[clone.key] case final was?
            when was.index != clone.index) {
          ops.add({
            'op': 'clone.move',
            'tabId': tab.id,
            ...clone.idJson,
            'index': clone.index,
          });
        }
      }
    }
  }
  // Tab order, over the tabs both sides have.
  final keptTabs = before
      .where((t) => afterById.containsKey(t.id))
      .map((t) => t.id)
      .toList();
  final wantedTabs = after
      .where((t) => beforeById.containsKey(t.id))
      .map((t) => t.id)
      .toList();
  if (!_sameOrder(keptTabs, wantedTabs)) {
    for (var i = 0; i < after.length; i++) {
      if (beforeById.containsKey(after[i].id)) {
        ops.add({'op': 'tab.move', 'id': after[i].id, 'index': i});
      }
    }
  }
  return ops;
}

bool _sameOrder(List<String> a, List<String> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// The backend's rules, replayed here so a window can lay its unacknowledged
/// ops over a document that arrived meanwhile. Idempotent; an op on a tab
/// that is gone changes nothing.
List<DeskTab> applyDeskOps(List<DeskTab> tabs, List<Map<String, dynamic>> ops) {
  var next = [
    for (final t in tabs)
      t.copyWith(panes: [...t.panes], clones: [...t.clones]),
  ];
  int at(String id) => next.indexWhere((t) => t.id == id);
  int clamp(Object? index, int length) =>
      index is int ? index.clamp(0, length) : length;
  for (final op in ops) {
    switch (op['op']) {
      case 'tab.create':
        final id = op['id'] as String;
        if (at(id) >= 0) break;
        next.insert(
          clamp(op['index'], next.length),
          DeskTab(
            id: id,
            name: op['name'] as String,
            nameIsCustom: op['nameIsCustom'] == true,
            panes: [],
            clones: [],
          ),
        );
      case 'tab.close':
        final i = at(op['id'] as String);
        if (i >= 0) next.removeAt(i);
      case 'tab.rename':
        final i = at(op['id'] as String);
        if (i < 0) break;
        next[i] = next[i].copyWith(
          name: op['name'] as String,
          nameIsCustom: op['nameIsCustom'] == true || next[i].nameIsCustom,
        );
      case 'tab.move':
        final i = at(op['id'] as String);
        if (i < 0) break;
        final tab = next.removeAt(i);
        next.insert(clamp(op['index'], next.length), tab);
      case 'pane.add':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final pane = DeskPaneRef.fromJson(op);
        if (pane == null || next[i].panes.contains(pane)) break;
        next[i].panes.insert(clamp(op['index'], next[i].panes.length), pane);
      case 'pane.remove':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final pane = DeskPaneRef.fromJson(op);
        if (pane != null) next[i].panes.remove(pane);
      case 'pane.move':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final pane = DeskPaneRef.fromJson(op);
        if (pane == null) break;
        final j = next[i].panes.indexOf(pane);
        if (j < 0) break;
        next[i].panes.removeAt(j);
        next[i].panes.insert(clamp(op['index'], next[i].panes.length), pane);
      case 'tab.layout':
        final i = at(op['id'] as String);
        if (i < 0) break;
        next[i] = next[i].copyWith(
          layout: DeskLayout.fromJson(op['layout']) ?? const DeskLayout(),
        );
      case 'clone.add':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final clone = DeskCloneRef.fromJson(op);
        if (clone == null) break;
        final clones = next[i].clones;
        if (clones.any((c) => c.key == clone.key)) break;
        if (next[i].panes.length + clones.length < deskMaxPanes) {
          clones.add(clone);
        }
      case 'clone.move':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final clones = next[i].clones;
        final key = deskCloneKey('${op['machineId']}', '${op['creationId']}');
        final j = clones.indexWhere((c) => c.key == key);
        if (j >= 0) clones[j] = clones[j].at(op['index'] as int);
      case 'clone.remove':
        final i = at(op['tabId'] as String);
        if (i < 0) break;
        final key = deskCloneKey('${op['machineId']}', '${op['creationId']}');
        next[i].clones.removeWhere((c) => c.key == key);
      case 'seed':
        for (final raw in (op['tabs'] as List? ?? const [])) {
          final tab = DeskTab.fromJson(raw);
          if (tab == null || at(tab.id) >= 0) continue;
          next.add(
            tab.copyWith(panes: [...tab.panes], clones: [...tab.clones]),
          );
        }
    }
  }
  return next;
}

/// What a window holds about its sync with the desk: the last snapshot it and
/// the desk agreed on, the ops it has sent that the desk has not yet answered,
/// and the desk's revision as last heard.
class DeskSyncState {
  int revision = 0;
  List<DeskTab> synced = const [];
  final List<Map<String, dynamic>> pending = [];
  bool enabled = false;
  bool inFlight = false;
  int failures = 0;

  /// Each op the route refused for good, as its JSON, oldest first. A refused
  /// change the read cannot undo on screen is diffed again on every apply;
  /// remembered, it is not sent again. An apply that undoes it forgets it
  /// ([keepRefused]).
  final Set<String> refused = {};

  /// Remembers [ops] as refused, forgetting the oldest past
  /// [deskRefusedMemory]. True when it forgot any.
  bool rememberRefused(Iterable<Map<String, dynamic>> ops) {
    refused.addAll(ops.map(jsonEncode));
    var forgot = false;
    while (refused.length > deskRefusedMemory) {
      refused.remove(refused.first);
      forgot = true;
    }
    return forgot;
  }

  /// Forgets every refused op but those among [again].
  void keepRefused(Iterable<Map<String, dynamic>> again) {
    final kept = {for (final op in again) jsonEncode(op)};
    refused.retainWhere(kept.contains);
  }

  /// Whether an op of the same JSON was refused.
  bool wasRefused(Map<String, dynamic> op) => refused.contains(jsonEncode(op));

  /// The ids of the tabs a refused `seed` carried: this window's own until
  /// [reset], so the next sign-in or start seeds them again.
  final Set<String> untracked = {};

  void reset() {
    revision = 0;
    synced = const [];
    pending.clear();
    enabled = false;
    inFlight = false;
    failures = 0;
    refused.clear();
    untracked.clear();
  }
}
