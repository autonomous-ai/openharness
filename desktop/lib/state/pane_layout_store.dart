import 'dart:async';
import 'dart:convert';

import '../core/github_repository.dart';
import '../core/harness_file_store.dart';
import '../core/local_key_value_store.dart';
import 'desk_sync.dart' show deskMaxPanes;
import 'pane_preset.dart';
import 'terminal_pane.dart';
import 'swarm.dart';

/// Remembers which agents were on screen, so reopening the app returns to the
/// desk it was left on rather than to whatever happens to load first.
///
/// Only the intent is stored — machine and agent ids. Sizes, sessions and
/// stream ids are all facts about a particular run and would be lies by the
/// next one.
class PaneLayoutStore {
  PaneLayoutStore({LocalKeyValueStore? storage})
    : _storage = storage ?? HarnessFileStore.shared;

  static const _key = 'terminal_pane_layout';

  /// Chosen shapes, by tile count. A SECOND key rather than a field on the
  /// layout entries: the two answer different questions — which agents were
  /// open, and what shape the grid was in — and the entry schema above already
  /// refuses anything it does not recognise, so widening it would make an old
  /// build drop a new build's whole layout rather than just the part it cannot
  /// use.
  ///
  /// A third key, `terminal_pane_splits`, is written by older builds and no
  /// longer read: dividers were draggable and their positions were remembered.
  /// Nothing deletes it — a downgrade would want it back, and a few hundred
  /// bytes of dead JSON costs less than a file this build has to migrate.
  static const _presetsKey = 'terminal_pane_presets';

  /// Which computer this window is showing. Absent or empty is every machine.
  /// A separate key from the desk: the desk stays the account's full tab list,
  /// and this is only the window's choice of which of those tabs to draw.
  static const machineProfileKey = 'machine_profile_v1';

  /// The clone tiles (#5664), apart from the desk: a tile with no agent yet
  /// is this computer's to follow, never synced, and an older build that
  /// reads the layout key never sees one.
  static const _clonePanesKey = 'clone_panes_v1';

  final LocalKeyValueStore _storage;
  LocalKeyValueStore get storage => _storage;
  Future<void> _cloneSave = Future<void>.value();

  /// The clone tiles saved last, malformed entries dropped, at most
  /// [deskMaxPanes] per tab. A file that cannot be read is no tiles.
  Future<List<ClonePaneRecord>> loadClonePanes() async {
    try {
      final raw = await _storage.read(_clonePanesKey);
      if (raw == null || raw.isEmpty) return const [];
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      final records = <ClonePaneRecord>[];
      final perTab = <String, int>{};
      for (final item in decoded) {
        final record = ClonePaneRecord.fromJson(item);
        if (record == null) continue;
        final count = perTab[record.swarmId] ?? 0;
        if (count == deskMaxPanes) continue;
        perTab[record.swarmId] = count + 1;
        records.add(record);
      }
      return records;
    } catch (_) {
      return const [];
    }
  }

  /// Saved in order: a later list never lands under an earlier one.
  Future<void> saveClonePanes(List<ClonePaneRecord> records) {
    final snapshot = jsonEncode([for (final r in records) r.toJson()]);
    return _cloneSave = _cloneSave.then((_) async {
      try {
        await _storage.write(_clonePanesKey, snapshot);
      } catch (_) {
        // Kept for this run: the tile is on screen and followed either way.
      }
    });
  }

  String? _pendingSwarmSnapshot;
  Completer<void>? _swarmSave;

  Future<void> flushSwarms() => _swarmSave?.future ?? Future<void>.value();

  /// Failure is silent and lands on an empty layout, which is exactly the
  /// first-run state. A corrupt state file is a reason to open the app the way
  /// a new user sees it, not a reason to refuse to start.
  ///
  /// The one cap on a tab ([deskMaxPanes]) is enforced on the way in: a file
  /// written by a future build that allows more must not make this one try to
  /// open terminals it has nowhere to put.
  Future<List<PaneLayoutEntry>> load() async {
    try {
      final raw = await _storage.read(_key);
      if (raw == null || raw.isEmpty) return const [];
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      final entries = <PaneLayoutEntry>[];
      for (final item in decoded) {
        final entry = PaneLayoutEntry.fromJson(item);
        // One agent cannot be in two tiles: the daemon keeps a single
        // controller per agent, so a duplicate would take its own twin over the
        // moment both opened. Dropping it here means a hand-edited or
        // downgraded file cannot produce that fight.
        if (entry == null ||
            entries.any(
              (existing) =>
                  existing.machineId == entry.machineId &&
                  existing.agentId == entry.agentId,
            )) {
          continue;
        }
        entries.add(entry);
        if (entries.length == deskMaxPanes) break;
      }
      return entries;
    } catch (_) {
      return const [];
    }
  }

  /// Chosen shapes, by tile count. An id this build does not know is dropped —
  /// a shape it cannot draw is worse than the default it can.
  Future<Map<int, PanePreset>> loadPresets() async {
    try {
      final raw = await _storage.read(_presetsKey);
      if (raw == null || raw.isEmpty) return const {};
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return const {};
      final out = <int, PanePreset>{};
      for (final entry in decoded.entries) {
        final count = int.tryParse(entry.key.toString());
        if (count == null || count < 2 || count > deskMaxPanes) continue;
        final preset = PanePreset.byId(entry.value?.toString());
        if (preset == null) continue;
        if (!preset.supportsCount(count)) continue;
        out[count] = preset;
      }
      return out;
    } catch (_) {
      return const {};
    }
  }

  /// The id this computer's own machine was last served under, so a launch can
  /// tell whether the saved tiles still name it.
  ///
  /// The desk is keyed by machine id, and this computer's changes with the
  /// account (see [rekeyMachine]). A sign-in or sign-out inside the app re-keys
  /// as it happens; one that happened while the app was CLOSED — `harness
  /// logout` in a terminal, a session that expired overnight — cannot, so the
  /// next launch compares what it remembers against what the daemon now serves
  /// and re-keys then. Without this, every tile waits forever for a machine
  /// that no longer exists under that name.
  static const _localMachineKey = 'local_machine_id';

  Future<String?> loadLocalMachineId() async {
    try {
      final raw = await _storage.read(_localMachineKey);
      return raw == null || raw.isEmpty ? null : raw;
    } catch (_) {
      return null;
    }
  }

  Future<void> saveLocalMachineId(String machineId) async {
    try {
      await _storage.write(_localMachineKey, machineId);
    } catch (_) {
      // Remembered for this run only; the next launch re-keys from the file.
    }
  }

  /// Move every saved tile on machine [from] to machine [to] — and, with
  /// [dropOthers], leave out every tile on any other machine.
  ///
  /// The one case this exists for: THIS computer changes id when the account
  /// under it does. Signed out the daemon serves it under the computer id,
  /// signed in under the account's machineId, and a sign-in or sign-out swaps
  /// the two. The tiles are intent about this computer either way; the id is a
  /// fact about the daemon. Rewriting the file and restoring from it is how the
  /// desk follows without inventing a second, live way to re-key a tile.
  ///
  /// [dropOthers] is the sign-out: a guest has no machine to attach a remote
  /// tile to, and a tile waiting forever reads as broken, not as signed out.
  /// Returns false when the rewritten layout could not be saved. Callers must
  /// retain the old machine identity and retry before restoring account content.
  Future<bool> rekeyMachine({
    required String from,
    required String to,
    bool dropOthers = false,
  }) async {
    await flushSwarms();
    final saved = await loadSwarms();
    if (saved == null) return true;
    var changed = false;
    final swarms = saved['swarms'];
    if (swarms is! List) return true;
    for (final raw in swarms) {
      if (raw is! Map || raw['panes'] is! List) continue;
      final kept = <Object?>[];
      for (final item in (raw['panes'] as List)) {
        if (item is! Map) continue;
        final machineId = item['machineId'];
        if (machineId == from) {
          kept.add({...item, 'machineId': to});
          changed = changed || from != to;
        } else if (!dropOthers || machineId == to) {
          kept.add(item);
        } else {
          changed = true;
        }
      }
      raw['panes'] = kept;
    }
    if (!changed) return true;
    try {
      await _storage.write('swarm_layout_v1', jsonEncode(saved));
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>?> loadSwarms() async {
    try {
      final value = await _storage.read('swarm_layout_v1');
      if (value == null) return null;
      final decoded = jsonDecode(value);
      if (decoded is! Map<String, dynamic> ||
          decoded['version'] != 1 ||
          decoded['swarms'] is! List) {
        return null;
      }
      return decoded;
    } catch (_) {
      return null;
    }
  }

  /// Migrate only explicit navigation history from earlier builds. Discovery
  /// alone never earns a place in the monitor.
  Future<List<(String, String)>> loadMonitorHarnesses(
    Map<String, dynamic>? layout,
  ) async {
    final result = <(String, String)>[];
    final known = layout?['monitorHarnesses'];
    if (known is List) {
      for (final entry in known.take(4096)) {
        if (entry is List &&
            entry.length == 2 &&
            entry[0] is String &&
            entry[1] is String &&
            (entry[0] as String).length <= 256 &&
            (entry[1] as String).length <= 256) {
          result.add((entry[0] as String, entry[1] as String));
        }
      }
    } else {
      try {
        final raw = await storage.read('swarm_recent_v1');
        final recent = raw == null ? null : jsonDecode(raw);
        if (recent is List) {
          for (final id in recent.take(64)) {
            if (id is! String || !id.startsWith('agent:') || id.length > 520) {
              continue;
            }
            final parts = id.substring(6).split('\u0000');
            if (parts.length == 2) result.add((parts[0], parts[1]));
          }
        }
      } catch (_) {
        /* A missing history is an empty history. */
      }
    }
    return result;
  }

  /// Whether [layout] may be restored for [account].
  ///
  /// A browser is shared by whoever signs in on it, and the tabs it saved are
  /// the last account's: their names and harness history must not open under
  /// another one, nor be seeded into its desk. A layout from before owners were
  /// recorded, or a sign-in whose account is not known yet, keeps the old
  /// behaviour; a known account never takes another account's tabs.
  static bool restorableFor(Map<String, dynamic> layout, String? account) {
    final owner = layout['owner'];
    return owner is! String || account == null || owner == account;
  }

  Future<void> saveSwarms(
    List<Swarm> swarms,
    String activeId, {
    Iterable<(String, String)> monitorHarnesses = const [],
    String? owner,
  }) {
    // Capture each request before yielding, but keep only the latest snapshot
    // while a write is pending. Holding a navigation key must not queue a full
    // state-file rewrite for every intermediate focus or tab selection.
    try {
      _pendingSwarmSnapshot = jsonEncode({
        'version': 1,
        'owner': ?owner,
        'activeId': activeId,
        'swarms': swarms.map((s) => s.toJson()).toList(),
        'monitorHarnesses': [
          for (final (machine, agent) in monitorHarnesses) [machine, agent],
        ],
      });
    } catch (_) {
      return Future<void>.value();
    }
    final active = _swarmSave;
    if (active != null) return active.future;
    final completion = Completer<void>();
    _swarmSave = completion;
    unawaited(_drainSwarmSnapshots(completion));
    return completion.future;
  }

  Future<void> _drainSwarmSnapshots(Completer<void> completion) async {
    while (_pendingSwarmSnapshot != null) {
      final snapshot = _pendingSwarmSnapshot!;
      _pendingSwarmSnapshot = null;
      try {
        await _storage.write('swarm_layout_v1', snapshot);
      } catch (_) {
        // Keep the current desk usable when storage is unavailable. A newer
        // queued snapshot still gets its own attempt.
      }
    }
    // Clear synchronously before completing: a save requested by a completion
    // listener must start a fresh drain rather than join an already-ended one.
    _swarmSave = null;
    completion.complete();
  }

  Future<String?> loadMachineProfile() async {
    try {
      final raw = await _storage.read(machineProfileKey);
      if (raw == null || raw.isEmpty) return null;
      return raw;
    } catch (_) {
      return null;
    }
  }

  Future<void> saveMachineProfile(String? machineId) async {
    try {
      await _storage.write(machineProfileKey, machineId ?? '');
    } catch (_) {
      // The choice still applies for this run.
    }
  }
}

/// One clone tile as a restart needs it: where it was and which start it
/// follows. No address and no task: [repository] is `owner/name`, which a
/// Retry after a restart sends with [engine] alone.
class ClonePaneRecord {
  const ClonePaneRecord({
    required this.machineId,
    required this.swarmId,
    required this.index,
    required this.creationId,
    required this.repository,
    required this.engine,
  });

  final String machineId, swarmId, creationId, repository, engine;

  /// The tile's place in its tab.
  final int index;

  Map<String, Object> toJson() => {
    'machineId': machineId,
    'swarmId': swarmId,
    'index': index,
    'creationId': creationId,
    'repository': repository,
    'engine': engine,
  };

  static ClonePaneRecord? fromJson(Object? raw) {
    if (raw is! Map) return null;
    String? text(String key, int max) => switch (raw[key]) {
      final String value when value.isNotEmpty && value.length <= max => value,
      _ => null,
    };
    final machineId = text('machineId', 256),
        swarmId = text('swarmId', 256),
        creationId = text('creationId', 128),
        repository = text('repository', 200),
        engine = text('engine', 128);
    final index = raw['index'];
    if (machineId == null ||
        swarmId == null ||
        creationId == null ||
        repository == null ||
        engine == null ||
        index is! int ||
        index < 0 ||
        index >= deskMaxPanes ||
        GitHubRepository.parse(repository)?.slug != repository) {
      return null;
    }
    return ClonePaneRecord(
      machineId: machineId,
      swarmId: swarmId,
      index: index,
      creationId: creationId,
      repository: repository,
      engine: engine,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is ClonePaneRecord &&
      other.machineId == machineId &&
      other.swarmId == swarmId &&
      other.index == index &&
      other.creationId == creationId &&
      other.repository == repository &&
      other.engine == engine;

  @override
  int get hashCode =>
      Object.hash(machineId, swarmId, index, creationId, repository, engine);
}
