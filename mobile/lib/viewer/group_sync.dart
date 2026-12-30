import 'dart:async';
import 'dart:convert';
import 'dart:math' show max;

import 'package:web_socket_channel/web_socket_channel.dart';

import '../e2ee/bytes.dart';
import '../e2ee/envelope.dart';
import '../e2ee/relay_session_crypto.dart';
import 'code_link.dart' show RelaySocketFactory, defaultRelaySocket;
import 'viewer_key_store.dart';

/// The trust group, on a device with no harness CLI — the viewer's half of `cli/src/lib/e2ee/
/// trustGroup.ts` and `groupSyncer.ts`.
///
/// Every machine and phone of an account that has linked, directly or through another member, trusts
/// every other. Any session this phone opens to a machine is a chance to swap rosters with it
/// (`group_sync`, sealed): the phone learns every machine's key and pins it,
/// and the machine learns the phone and every machine the phone linked, and passes them on.
///
/// By product decision this favours ease over strictness: the members an authenticated peer sends are
/// taken as-is; a computer keeps the key it has here ([ViewerKeyStore.adopt]), and one removed here waits for
/// the person ([GroupTombstone.again]). Its removals are not:
/// those come from the device log, signed by the device that made them (device_log_sync.dart), whose
/// entries ride this same swap. The relay still cannot add anyone, since rosters only cross sealed
/// sessions.

/// A device's entry for ITSELF is stamped older than anything, so any removal beats it — see
/// groupSyncer.ts `SELF_STAMP`.
const int groupSelfStamp = 1;

/// The most devices a roster holds.
const int groupMaxMembers = 256;

/// The most removals it holds of keys the device list no longer names. One whose key it still names always stays; the
/// list names [groupMaxMembers] at most.
const int _maxTombstones = 256;
const Duration _maxClockSkew = Duration(hours: 24);
final RegExp _machineIdPattern = RegExp(r'^[a-f0-9]{32}$');

class GroupMember {
  const GroupMember({
    required this.pub,
    required this.kind,
    required this.label,
    required this.at,
    this.machineId,
  });

  final String pub;
  final String kind; // 'machine' | 'viewer'
  final String label;
  final int at;
  final String? machineId;

  bool get isMachine => kind == 'machine';

  /// Null for anything malformed — the same rule as trustGroup.ts `parseMember`. [own]: as kept here, whatever the
  /// clock says now.
  static GroupMember? tryParse(Object? raw, {DateTime? now, bool own = false}) {
    if (raw is! Map) return null;
    final pub = raw['pub'], at = raw['at'], kind = raw['kind'];
    if (!_isPub(pub) || !_isTime(at, now, own: own)) return null;
    if (kind != 'machine' && kind != 'viewer') return null;
    final id = raw['machineId'];
    final machineId = id is String && _machineIdPattern.hasMatch(id)
        ? id
        : null;
    if (kind == 'machine' && machineId == null) return null;
    return GroupMember(
      pub: pub as String,
      kind: kind as String,
      label: _cleanLabel(raw['label']) ?? machineId ?? 'device',
      at: at as int,
      machineId: kind == 'machine' ? machineId : null,
    );
  }

  Map<String, Object> toJson() => {
    'pub': pub,
    'kind': kind,
    'label': label,
    'at': at,
    'machineId': ?machineId,
  };

  bool sameAs(GroupMember o) =>
      pub == o.pub &&
      kind == o.kind &&
      label == o.label &&
      at == o.at &&
      machineId == o.machineId;
}

class GroupTombstone {
  const GroupTombstone(
    this.pub,
    this.at, {
    this.again,
    this.answered = false,
    this.unanswered,
  });

  final String pub;
  final int at;

  /// When another device says the key was linked again, newer than [at]. It brings nothing back: the device is new
  /// until the person answers, and its removal waits for that.
  final int? again;

  /// The person removed it once more after such a word: no later one is theirs to answer. Kept here only.
  final bool answered;

  /// The head of the device list its removal was signed on, until the list has it. Kept here only.
  final String? unanswered;

  /// [own]: as kept here. Its times are this device's own, whatever the clock says now.
  static GroupTombstone? tryParse(
    Object? raw, {
    DateTime? now,
    bool own = false,
  }) {
    if (raw is! Map) return null;
    final pub = raw['pub'], at = raw['at'], again = raw['again'];
    if (!_isPub(pub) || !_isTime(at, now, own: own)) return null;
    final head = raw['unanswered'];
    return GroupTombstone(
      pub as String,
      at as int,
      again: _isTime(again, now, own: own) && (again as int) > at
          ? again
          : null,
      answered: own && raw['answered'] == true,
      unanswered: own && head is String ? head : null,
    );
  }

  /// [stored]: with what only this device keeps.
  Map<String, Object> toJson({bool stored = false}) => {
    'pub': pub,
    'at': at,
    'again': ?again,
    if (stored && answered) 'answered': true,
    if (stored) 'unanswered': ?unanswered,
  };
}

class GroupRoster {
  const GroupRoster(this.members, this.removed);
  static const empty = GroupRoster([], []);

  final List<GroupMember> members;
  final List<GroupTombstone> removed;

  /// [own]: as kept here ([GroupTombstone.tryParse]).
  static GroupRoster parse(Object? raw, {DateTime? now, bool own = false}) {
    if (raw is! Map) return empty;
    final members = raw['members'], removed = raw['removed'];
    final roster = GroupRoster(
      members is List
          ? members
                .take(groupMaxMembers)
                .map((m) => GroupMember.tryParse(m, now: now, own: own))
                .whereType<GroupMember>()
                .toList()
          : const [],
      removed is List
          ? removed
                .take(groupMaxMembers + _maxTombstones)
                .map((t) => GroupTombstone.tryParse(t, now: now, own: own))
                .whereType<GroupTombstone>()
                .toList()
          : const [],
    );
    return own && raw['over'] == true ? roster._over : roster;
  }

  /// This roster as a build from before wrote it over ours: to that one any newer entry brought a key back, so one
  /// beside its removal is another device's word ([GroupTombstone.again]).
  GroupRoster get _over {
    final at = {for (final m in members) m.pub: m.at};
    final told = {
      for (final t in removed)
        if ((at[t.pub] ?? 0) > t.at) t.pub,
    };
    return GroupRoster(
      [
        for (final m in members)
          if (!told.contains(m.pub)) m,
      ],
      [
        for (final t in removed)
          told.contains(t.pub)
              ? GroupTombstone(t.pub, t.at, again: at[t.pub])
              : t,
      ],
    );
  }

  /// The removals that stand: one whose key is on the list was linked again here since.
  Map<String, GroupTombstone> get standing {
    final here = {for (final m in members) m.pub};
    return {
      for (final t in removed)
        if (!here.contains(t.pub)) t.pub: t,
    };
  }

  /// This roster with [removal] in place of the one it has of that key.
  GroupRoster replacing(GroupTombstone removal) => GroupRoster(members, [
    for (final t in removed) t.pub == removal.pub ? removal : t,
  ]);

  /// This roster with no removal of [pubs].
  GroupRoster without(Set<String> pubs) => GroupRoster(members, [
    for (final t in removed)
      if (!pubs.contains(t.pub)) t,
  ]);

  /// [stored]: with what only this device keeps.
  Map<String, Object> toJson({bool stored = false}) => {
    'members': [for (final m in members) m.toJson()],
    'removed': [for (final t in removed) t.toJson(stored: stored)],
  };
}

/// The trust group as kept here.
Future<GroupRoster> readRoster(ViewerKeyStore keys) async =>
    GroupRoster.parse(await keys.groupRoster(), own: true);

/// Changes the trust group kept here: [change] gets it as it is then, and no other change comes in between.
Future<GroupRoster> changeRoster(
  ViewerKeyStore keys,
  GroupRoster Function(GroupRoster stored) change,
) async {
  var now = GroupRoster.empty;
  await keys.changeGroupRoster((raw) {
    final stored = GroupRoster.parse(raw, own: true);
    now = change(stored);
    return identical(now, stored) ? null : now.toJson(stored: true);
  });
  return now;
}

/// [roster], whose removals carry what another device says of their keys since ([GroupTombstone.again]): [words]
/// are the newest times by key. One the person has answered for already takes none.
GroupRoster _toldAgain(GroupRoster roster, Map<String, int> words) {
  var now = roster;
  for (final t in roster.standing.values) {
    final word = words[t.pub] ?? 0;
    if (t.answered || word <= max(t.at, t.again ?? 0)) continue;
    now = now.replacing(
      GroupTombstone(t.pub, t.at, again: word, unanswered: t.unanswered),
    );
  }
  return now;
}

class GroupMerge {
  const GroupMerge(this.roster, this.upserted);
  final GroupRoster roster;
  final List<GroupMember> upserted;
}

/// trustGroup.ts `mergeRoster`: the newest entry for a key wins, a tombstone beats every entry it is
/// not older than, and a device never takes itself in. The list holds [groupMaxMembers]: the ones
/// there first, then the newest. A removal stays as long as the device list names its key ([named]): it may still have
/// to go off it. Of the others the newest stay: a list takes no key back that it let go.
GroupMerge mergeGroupRoster(
  GroupRoster local,
  GroupRoster incoming,
  String selfPub, {
  required Set<String> named,
}) {
  final tombs = <String, GroupTombstone>{};
  for (final t in [...local.removed, ...incoming.removed]) {
    if (t.pub == selfPub) continue;
    final prev = tombs[t.pub];
    if (prev == null || t.at > prev.at) tombs[t.pub] = t;
  }
  final members = <String, GroupMember>{
    for (final m in local.members)
      if (m.pub != selfPub) m.pub: m,
  };
  final before = Map.of(members);
  for (final m in incoming.members) {
    if (m.pub == selfPub) continue;
    final existing = members[m.pub];
    if (existing == null || m.at > existing.at) members[m.pub] = m;
  }
  members.removeWhere((pub, m) => (tombs[pub]?.at ?? 0) >= m.at);
  final removed = [
    // Linked again since, it is a removal of before: what it waited for is answered.
    for (final t in tombs.values)
      members.containsKey(t.pub) ? GroupTombstone(t.pub, t.at) : t,
  ]..sort((a, b) => b.at.compareTo(a.at));
  int newest(GroupMember a, GroupMember b) => b.at.compareTo(a.at);
  final there = members.values.where((m) => before.containsKey(m.pub)).toList();
  final more = members.values.where((m) => !before.containsKey(m.pub)).toList()
    ..sort(newest);
  final roster = GroupRoster(
    [...there, ...more.take(max(0, groupMaxMembers - there.length))]
      ..sort(newest),
    [
      ...removed.where((t) => named.contains(t.pub)),
      ...removed.where((t) => !named.contains(t.pub)).take(_maxTombstones),
    ],
  );
  final upserted = [
    for (final m in roster.members)
      if (before[m.pub] == null || !before[m.pub]!.sameAs(m)) m,
  ];
  return GroupMerge(roster, upserted);
}

/// [roster] with room for [named], the devices the account's log names: at the limit, the oldest ones
/// that are neither named nor [linked] by the person go for them.
GroupRoster roomForNamed(
  GroupRoster roster,
  Set<String> named,
  Set<String> linked,
) => _roomFor(named, roster, [
  (m) => !named.contains(m.pub) && !linked.contains(m.pub),
]);

/// [roster] with room for [linked], the computers the person linked with this phone: at the limit, the
/// oldest of the others go for them, those the log does not name ([named]) first.
GroupRoster roomForLinked(
  GroupRoster roster,
  Set<String> linked,
  Set<String> named,
) => _roomFor(linked, roster, [
  (m) => !linked.contains(m.pub) && !named.contains(m.pub),
  (m) => !linked.contains(m.pub) && named.contains(m.pub),
]);

/// [roster] without as many as it takes to have [coming] on it: the oldest of the first of [go], then
/// of the next.
GroupRoster _roomFor(
  Set<String> coming,
  GroupRoster roster,
  List<bool Function(GroupMember)> go,
) {
  final there = {for (final m in roster.members) m.pub};
  final over =
      there.length +
      coming.where((pub) => !there.contains(pub)).length -
      groupMaxMembers;
  if (over <= 0) return roster;
  final others = [
    for (final may in go)
      ...roster.members.where(may).toList()
        ..sort((a, b) => a.at.compareTo(b.at)),
  ];
  final gone = {for (final m in others.take(over)) m.pub};
  return GroupRoster([
    for (final m in roster.members)
      if (!gone.contains(m.pub)) m,
  ], roster.removed);
}

/// One roster swap with a machine, as the app calls it — `DirectLink.syncGroup`.
typedef GroupSync = Future<GroupSyncOutcome> Function(
  String machineId, {
  required String label,
});

/// What one exchange changed on this phone.
class GroupSyncOutcome {
  const GroupSyncOutcome({
    this.pinned = const [],
    this.again = false,
    this.done = true,
  });
  static const none = GroupSyncOutcome(done: false);

  /// Whether the machine answered: else it may not have heard what this phone has to say.
  final bool done;

  /// Machines this phone can now reach.
  final List<String> pinned;

  /// Whether a device removed here was told of as linked again, for the first time since.
  final bool again;
}

/// Swaps rosters with one machine over a short-lived sealed session of its own, then pins what it
/// learned. Never throws: a machine that is offline, too old to answer or refuses leaves everything
/// as it was.
Future<GroupSyncOutcome> syncTrustGroup({
  required String machineId,
  required ViewerKeyStore keys,
  required String accessToken,
  required String wsBaseUrl,
  required String autonomousEnv,
  required String label,
  RelaySocketFactory socket = defaultRelaySocket,
  Duration timeout = const Duration(seconds: 20),
  Map<String, Object?>? devlog,
  Future<void> Function(String machinePub, Object? devlog)? onDevlog,

  /// Keys a fork put out of trust here until reviewed (device_log_sync.dart): never pinned or seeded.
  /// Asked again after [onDevlog], which can suspend a key in this very exchange.
  Future<Set<String>> Function()? suspended,

  /// Keys the device log has taken out: in no roster of this phone's, whatever a peer's still says.
  /// Asked again as [suspended] is.
  Future<Set<String>> Function()? removed,

  /// The keys the device log names, this phone's own aside.
  Future<Set<String>> Function()? named,

  /// The devices of the log, as entries stamped with the times asked for by key.
  Future<List<GroupMember>> Function(Map<String, int> at)? listed,

  /// Whether the app is still under the sign-in this was asked under: once it is not, nothing is sent or taken.
  bool Function()? still,
}) async {
  bool same() => still?.call() ?? true;
  WebSocketChannel? channel;
  try {
    final pin = await keys.peer(machineId);
    // While a record of keys cannot be read, whose key is whose is not known: nothing to tell or take.
    if (pin == null || (await keys.machineKeys()).unread)
      return GroupSyncOutcome.none;
    final identity = await keys.identity();
    final selfPub = b64e(identity.pub);
    final seeded = await _seeding(
      keys,
      selfPub,
      await suspended?.call() ?? const {},
      await removed?.call() ?? const {},
      await named?.call() ?? const {},
    );
    final local = seeded(await readRoster(keys));
    final standing = local.standing;
    final self = GroupMember(
      pub: selfPub,
      kind: 'viewer',
      label: label,
      at: groupSelfStamp,
    );
    final crypto = await RelaySessionCrypto.start(
      machineId: machineId,
      identity: identity,
      peerPub: pin.pub,
    );
    // It says what it is (`?client=`; backend lib/wsAttribution.ts, WebSocket roadmap Phase 0).
    final uri = Uri.parse('$wsBaseUrl/api/web-ws').replace(
      queryParameters: {'autonomousEnv': autonomousEnv, 'client': 'group-sync'},
    );
    final ch = channel = socket(uri, [accessToken]);
    final reply = await () async {
      await ch.ready;
      final request = {
        'requestId': b64e(secureRandomBytes(12)),
        'self': self.toJson(),
        // A removal that is over goes to nobody: they would ask about a device that is back. One that waits for the
        // person goes with the entry told of since: a computer from before `again` goes by that.
        ...GroupRoster(
          [
            ...?await listed?.call({
              for (final t in standing.values)
                if (t.again case final again?) t.pub: again,
            }),
            ...local.members,
          ],
          [...standing.values],
        ).toJson(),
        // The device key log's head (device_log_sync.dart): the machine answers with its own.
        'devlog': ?devlog,
      };
      return same() ? _exchange(ch, crypto, machineId, request) : null;
    }().timeout(timeout, onTimeout: () => null);
    if (reply == null || reply['error'] != null || !same()) {
      return GroupSyncOutcome.none;
    }
    if (reply['devlog'] != null)
      await onDevlog?.call(b64e(pin.pub), reply['devlog']);

    final incoming = GroupRoster.parse(reply);
    final theirs = GroupMember.tryParse(reply['self']);
    final gone = await removed?.call() ?? const <String>{};
    final known = await keys.machineKeys();
    // As the roster is now: the log just heard can have taken a key out of it.
    final suspendedNow = await suspended?.call() ?? const <String>{};
    final namedNow = await named?.call() ?? const <String>{};
    final seededNow = await _seeding(
      keys,
      selfPub,
      suspendedNow,
      gone,
      namedNow,
    );
    final words = <String, int>{};
    for (final (pub, at) in [
      for (final m in incoming.members) (m.pub, m.at),
      for (final t in incoming.removed) (t.pub, t.again ?? 0),
    ]) {
      if (!gone.contains(pub)) words[pub] = max(words[pub] ?? 0, at);
    }
    var again = false;
    GroupMerge? merged;
    await changeRoster(keys, (stored) {
      // Nothing else changes the list between this and its write.
      if (!same()) return stored;
      final before = seededNow(stored);
      final now = _toldAgain(before, words);
      final out = now.standing;
      again = out.values.any(
        (t) => t.again != null && before.standing[t.pub]!.again == null,
      );
      final here = {for (final m in now.members) m.pub: m};
      final held = theirs == null ? null : here[theirs.pub];
      // The machine may describe only itself, as the key this phone dialed and verified. Nobody's word brings back
      // one removed here.
      final members = [
        for (final m in incoming.members)
          if (!gone.contains(m.pub) &&
              !out.containsKey(m.pub) &&
              _known(m, known) &&
              !known.unlinkedHere(m.machineId ?? '', m.pub) &&
              _sameAs(here[m.pub], m, known))
            m,
        if (theirs != null &&
            !gone.contains(theirs.pub) &&
            !out.containsKey(theirs.pub) &&
            theirs.machineId == machineId &&
            theirs.pub == b64e(pin.pub))
          // Its own word on which computer it is comes after what the roster has.
          held == null || held.machineId == machineId
              ? theirs
              : GroupMember(
                  pub: theirs.pub,
                  kind: theirs.kind,
                  label: theirs.label,
                  at: max(theirs.at, held.at + 1),
                  machineId: machineId,
                ),
      ];
      final next = merged = mergeGroupRoster(
        now,
        GroupRoster(members, const []),
        selfPub,
        named: namedNow,
      );
      return next.roster;
    });
    final taken = merged;
    if (taken == null) return GroupSyncOutcome.none;
    return GroupSyncOutcome(
      pinned: await _apply(keys, taken, suspendedNow, same),
      again: again,
    );
  } catch (_) {
    return GroupSyncOutcome.none;
  } finally {
    if (channel != null) unawaited(channel.sink.close());
  }
}

/// Whether [m] is under the key this phone has for it, or new here.
bool _known(GroupMember m, MachineKeys known) => switch (m.machineId) {
  null => !known.isComputers(m.pub),
  final id => known.takes(id, m.pub),
};

/// Whether [m] calls its key what it is here: as the roster has it ([held]), else as the keys do.
bool _sameAs(GroupMember? held, GroupMember m, MachineKeys known) =>
    held != null
    ? held.machineId == m.machineId
    : m.machineId == null || !known.isOthers(m.pub, m.machineId!);

/// Folds every machine this phone has pinned into its roster — how a machine this phone linked itself
/// reaches the rest of the group, and how links made before the group existed join it. The links are read
/// first, for the roster as it is once it is changed.
Future<GroupRoster Function(GroupRoster stored)> _seeding(
  ViewerKeyStore keys,
  String selfPub,
  Set<String> suspended,
  Set<String> removed,
  Set<String> named,
) async {
  final machines = await keys.machineKeys();
  final peers = await keys.peers();
  return (read) {
    final stored = GroupRoster([
      for (final m in read.members)
        if (!removed.contains(m.pub) && _known(m, machines)) m,
    ], read.removed);
    // Only pins the roster does not name yet: a pin's `linkedAt` is when THIS device pinned it (the
    // group's own pins included), and folding that in again would restamp the member as new on every
    // swap and push the change around the whole group.
    final known = {for (final m in stored.members) m.pub};
    final pins = [
      for (final p in peers)
        if (!{...known, ...suspended, ...removed}.contains(b64e(p.pub))) p,
    ];
    GroupRoster of(Iterable<MachinePeer> pins) => GroupRoster([
      for (final p in pins)
        ?GroupMember.tryParse({
          'pub': b64e(p.pub),
          'machineId': p.machineId,
          'kind': 'machine',
          'label': p.label.isEmpty ? p.machineId : p.label,
          'at': p.linkedAt.millisecondsSinceEpoch,
        }),
    ], const []);
    // The person's own first: they always have a place.
    final own = of(pins.where((p) => p.byPerson));
    final roomy = roomForLinked(stored, {
      for (final p in peers)
        if (p.byPerson && known.contains(b64e(p.pub))) b64e(p.pub),
      for (final m in own.members) m.pub,
    }, named);
    final seeded = mergeGroupRoster(roomy, own, selfPub, named: named).roster;
    return mergeGroupRoster(seeded, of(pins), selfPub, named: named).roster;
  };
}

/// Pins [machineId] by the group's or the log's word, unless it was removed here meanwhile, or the word no longer
/// counts ([still]). Whether it is pinned.
Future<bool> adoptMember(
  ViewerKeyStore keys,
  String machineId,
  String pub, {
  required String label,
  bool fromLog = false,
  bool Function()? still,
}) => keys.adopt(
  machineId,
  b64d(pub),
  label: label,
  fromLog: fromLog,
  unless: () async =>
      (await readRoster(keys)).standing.containsKey(pub) ||
      !(still?.call() ?? true),
);

Future<List<String>> _apply(
  ViewerKeyStore keys,
  GroupMerge merged,
  Set<String> suspended,
  bool Function() still,
) async {
  final pinned = <String>[];
  for (final m in merged.upserted) {
    final id = m.machineId;
    if (!m.isMachine || id == null || suspended.contains(m.pub)) continue;
    final current = await keys.peer(id);
    if (current != null && b64e(current.pub) == m.pub) continue;
    if (await adoptMember(keys, id, m.pub, label: m.label, still: still)) {
      pinned.add(id);
    }
  }
  return pinned;
}

/// select → hello/welcome → one sealed `group_sync` → its sealed `_result`.
Future<Map<String, dynamic>?> _exchange(
  WebSocketChannel channel,
  RelaySessionCrypto crypto,
  String machineId,
  Map<String, Object?> request,
) async {
  void send(Map<String, dynamic> frame) => channel.sink.add(jsonEncode(frame));
  send({
    'type': 'machine_select',
    'payload': {'machineId': machineId},
  });
  var selected = false;
  await for (final raw in channel.stream) {
    final frame = raw is String ? jsonObjectOf(utf8Bytes(raw)) : null;
    if (frame == null) continue;
    final type = frame['type'];
    final payload = frame['payload'];
    if (!selected) {
      if (type == 'connected' &&
          payload is Map &&
          payload['machineId'] == machineId) {
        selected = true;
        send(crypto.helloFrame());
      } else if (type == 'machine_select_error') {
        return null;
      }
      continue;
    }
    if (type == 'e2e_denied') return null;
    if (type == 'e2e_welcome' && payload is Map<String, dynamic>) {
      if (!await crypto.handleWelcome(payload)) return null;
      send(crypto.wrapOutgoing({'type': 'group_sync', 'payload': request}));
      continue;
    }
    if (type == 'group_sync_result') {
      final opened = crypto.unwrapIncoming(frame);
      final body = opened?['payload'];
      if (body is Map<String, dynamic> &&
          body['requestId'] == request['requestId']) {
        return body;
      }
    }
  }
  return null;
}

bool _isPub(Object? v) {
  if (v is! String || v.length > 64) return false;
  try {
    return b64d(v).length == 32;
  } on FormatException {
    return false;
  }
}

/// Whether [v] is a time an entry may have: no more than [_maxClockSkew] ahead, unless it is this device's [own].
bool _isTime(Object? v, DateTime? now, {required bool own}) =>
    v is int &&
    v > 0 &&
    (own ||
        v <= (now ?? DateTime.now()).add(_maxClockSkew).millisecondsSinceEpoch);

String? _cleanLabel(Object? v) {
  if (v is! String) return null;
  final label = v
      .replaceAll(RegExp(r'[\u0000-\u001f\u007f]'), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  if (label.isEmpty) return null;
  return label.length > 60 ? label.substring(0, 60) : label;
}
