import 'dart:async';
import 'dart:convert';
import 'dart:math' show max;
import 'dart:typed_data';

import '../core/harness_file_store.dart';
import '../core/local_key_value_store.dart';
import '../e2ee/bytes.dart';
import '../e2ee/keys.dart';
import 'group_sync.dart' show changeRoster, readRoster;

/// A machine this device linked to, and the identity it pinned for it — the
/// same shape as the harness CLI's `machinePeers.json` rows.
class MachinePeer {
  const MachinePeer({
    required this.machineId,
    required this.pub,
    required this.linkedAt,
    this.label = '',
    this.byPerson = false,
  });

  final String machineId;
  final Uint8List pub;
  final String label;
  final DateTime linkedAt;

  /// The person linked it with this phone, and not the trust group or the device log.
  final bool byPerson;

  /// Null for a row that is not one — a damaged file loses that row, not every link.
  static MachinePeer? tryParse(Object? json) {
    if (json is! Map) return null;
    final machineId = json['machineId'], pub = json['pub'];
    final linkedAt = json['linkedAt'], label = json['label'];
    if (machineId is! String || pub is! String || linkedAt is! int) return null;
    try {
      return MachinePeer(
        machineId: machineId,
        pub: b64d(pub),
        label: label is String ? label : '',
        linkedAt: DateTime.fromMillisecondsSinceEpoch(linkedAt),
        byPerson: json['byPerson'] == true,
      );
    } on FormatException {
      return null;
    }
  }

  Map<String, Object> toJson() => {
    'machineId': machineId,
    'pub': b64e(pub),
    'label': label,
    'linkedAt': linkedAt.millisecondsSinceEpoch,
    if (byPerson) 'byPerson': true,
  };
}

/// The key each computer has here ([pinned]), or had when its pin went ([former]), by machine id.
class MachineKeys {
  const MachineKeys(this.pinned, this.former, {this.unread = false});

  /// A record of them is there and cannot be read: which key a computer not in [pinned] had is not known,
  /// so none is taken for it until [ViewerKeyStore.mendKeys].
  final bool unread;

  final Map<String, String> pinned;
  final Map<String, ({String pub, bool letGo})> former;

  String? keyOf(String machineId) =>
      pinned[machineId] ?? former[machineId]?.pub;

  /// Whether [pub] is, or was, a computer's key here: only the log names it as anything else.
  bool isComputers(String pub) =>
      pinned.containsValue(pub) || former.values.any((was) => was.pub == pub);

  /// The most keys kept of computers that are gone. Those not let go are all kept: from this many on, a
  /// computer new here is only the person's to link, or the log's to name while one let go is among them.
  static const formerKept = 256;

  /// Whether [pub] may be [machineId]'s key with no link by the person: the computer is new here, it
  /// is the key it has, or the log names it ([fromLog]) after it let the last one go.
  bool takes(String machineId, String pub, {bool fromLog = false}) {
    if (pinned[machineId] case final has?) return has == pub;
    if (unread) return false;
    return switch (former[machineId]) {
      null =>
        (fromLog || pinned.containsValue(pub) || !isComputers(pub)) &&
            !_formerFull(fromLog),
      final was => was.letGo ? fromLog : was.pub == pub,
    };
  }

  /// Whether [machineId] was unlinked here and [pub] is the key it had: one the log let go is the log's
  /// to name again, but this one only the person's link brings back.
  bool unlinkedHere(String machineId, String? pub) {
    final was = pinned.containsKey(machineId) ? null : former[machineId];
    return was != null && !was.letGo && was.pub == pub;
  }

  /// Whether a computer not among [former] may be one that was forgotten: with [formerKept] there, those
  /// linked again too. The log may name one while any of them is let go.
  bool _formerFull(bool fromLog) =>
      former.values.where((was) => !fromLog || !was.letGo).length >= formerKept;

  /// Whether [pub] is, or was, another computer's key here and not [machineId]'s.
  bool isOthers(String pub, String machineId) =>
      isComputers(pub) &&
      pinned[machineId] != pub &&
      former[machineId]?.pub != pub;
}

/// This device's E2EE identity and the machines it has linked — what the harness CLI keeps under
/// its `e2e/` directory, kept here where there is no CLI.
///
/// TODO(security): the identity seed lives in the state file — 0600 on a desktop, the app sandbox
/// on iOS — the protection the CLI gives its own and less than Keychain/DPAPI would. Moving it
/// into the platform keystore is a follow-up.
class ViewerKeyStore {
  ViewerKeyStore({LocalKeyValueStore? storage})
    : _storage = storage ?? HarnessFileStore.shared;

  final LocalKeyValueStore _storage;
  Future<E2eeIdentity>? _identity;

  /// The linked machines, held after the first read — the same treatment
  /// [identity] has always had, and for a sharper reason.
  ///
  /// [peers] is on the dial path: every connection, and every RECONNECT, asks
  /// for the peer before it opens a socket (`viewerRelayCodecs`). Uncached, a
  /// phone waking to four machines that each redial takes four exclusive locks
  /// on `state.json` and four full parses of it — in series, because the store
  /// queues them — while the screen says "Connecting to your computer…".
  ///
  /// Every write goes through [_write], which replaces this, so the cache cannot
  /// outlive a link or an unlink. It is per-instance and the app builds one
  /// store (`ViewerServices`), so there is no second copy to go stale.
  Future<List<MachinePeer>>? _peers;

  static const _seedKey = 'viewer_e2ee_identity_seed';
  static const _peersKey = 'viewer_e2ee_machine_peers';
  static const _groupKey = 'viewer_e2ee_group';

  /// There from the first trust group written with [_groupMark] on: one without it was then written by a build
  /// from before, over ours.
  static const _groupMarkedKey = 'viewer_e2ee_group_marked';
  static const _groupMark = {'v': 2};

  /// The key each computer had here when its pin went: `{machineId: {pub, letGo}}`, up to
  /// [MachineKeys.formerKept] of them.
  static const _formerKey = 'viewer_e2ee_former_machine_keys';
  static const _devLogKey = 'viewer_e2ee_devlog';
  static const _devLogArchiveKey = 'viewer_e2ee_devlog_archive';
  static const _signInKey = 'viewer_e2ee_sign_in';
  static const _signInAcctKey = 'viewer_e2ee_sign_in_acct';

  /// Minted on first use and kept: every linked machine has pinned it.
  Future<E2eeIdentity> identity() => _identity ??= _heldUnlessItFails(
    _loadOrMintIdentity(),
    forget: (failed) {
      if (identical(_identity, failed)) _identity = null;
    },
  );

  Future<E2eeIdentity> _loadOrMintIdentity() async {
    final stored = await _storage.read(_seedKey);
    if (stored != null) return E2eeIdentity.fromSeed(b64d(stored));
    final minted = await E2eeIdentity.generate();
    await _storage.write(_seedKey, b64e(minted.seed));
    return minted;
  }

  /// Newest link first. Read once and held — see [_peers].
  Future<List<MachinePeer>> peers() => _peers ??= _heldUnlessItFails(
    _readPeers(),
    forget: (failed) {
      if (identical(_peers, failed)) _peers = null;
    },
  );

  /// [pending], to be held as the answer — unless it fails, in which case it is let go of.
  ///
  /// ⚠️ **A failed read is not an answer.** The store throws when the state file is locked or
  /// caught mid-rename, and both reads held here are on the dial path (`viewerRelayCodecs` asks
  /// before every connect and reconnect). Held, that one rejected future was handed to every dial
  /// after it for the life of the process: a machine that met a locked file once never connected
  /// again until the app was killed — the very failure `WsConn.connect` keeps retryable on purpose.
  static Future<T> _heldUnlessItFails<T>(
    Future<T> pending, {
    required void Function(Future<T> failed) forget,
  }) {
    // A listener of its own, so the caller still sees the failure and nothing goes unhandled.
    unawaited(
      pending.then<void>((_) {}, onError: (Object _) => forget(pending)),
    );
    return pending;
  }

  /// Whether the record [_peers] was read from is there and cannot be read, or not every row of it.
  bool _peersUnread = false;

  static Object? _decoded(String raw) {
    try {
      return jsonDecode(raw);
    } on FormatException {
      return null;
    }
  }

  Future<List<MachinePeer>> _readPeers() async {
    final raw = await _storage.read(_peersKey);
    _peersUnread = false;
    if (raw == null) return const [];
    final decoded = _decoded(raw);
    _peersUnread = decoded is! List;
    if (decoded is! List) return const [];
    final peers = decoded
        .map(MachinePeer.tryParse)
        .whereType<MachinePeer>()
        .toList();
    _peersUnread = peers.length < decoded.length;
    return peers..sort((a, b) => b.linkedAt.compareTo(a.linkedAt));
  }

  Future<MachinePeer?> peer(String machineId) async {
    for (final peer in await peers()) {
      if (peer.machineId == machineId) return peer;
    }
    return null;
  }

  /// The changes to what is trusted here, one after another: each reads what it writes back.
  Future<void> _changes = Future.value();

  Future<T> _change<T>(Future<T> Function() body) {
    final run = _changes.then((_) => body());
    _changes = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  /// The person linked [machineId] with this phone: its key from here on, whatever it was before. One
  /// they linked earlier is kept as the key it had. Anything else that names a key goes through [adopt].
  /// False, and nothing changes, when it no longer counts by then ([still]).
  Future<bool> pin(
    String machineId,
    List<int> pub, {
    String label = '',
    bool Function()? still,
  }) => _change(() async {
    if (!(still?.call() ?? true)) return false;
    final had = await peer(machineId);
    if (had != null && had.byPerson && b64e(had.pub) != b64e(pub)) {
      await _remember(machineId, b64e(had.pub), letGo: false);
    }
    final key = b64e(pub);
    final removal = (await readRoster(this)).standing[key];
    await _pin(machineId, pub, label, byPerson: true, after: removal?.at ?? 0);
    if (removal != null) {
      await changeRoster(this, (stored) => stored.without({key}));
    }
    return true;
  });

  Future<void> _pin(
    String machineId,
    List<int> pub,
    String label, {
    bool byPerson = false,
    int after = 0,
  }) async {
    final now = DateTime.now();
    // Newer than its removal here ([after]), which can say a later time than the clock does: for the others, who
    // take no time more than a day ahead.
    final past = DateTime.fromMillisecondsSinceEpoch(after + 1);
    final ahead = past.isAfter(now) && past.difference(now).inHours < 24;
    await _write([
      for (final peer in await peers())
        if (peer.machineId != machineId) peer,
      MachinePeer(
        machineId: machineId,
        pub: Uint8List.fromList(pub),
        label: label,
        linkedAt: ahead ? past : now,
        byPerson: byPerson,
      ),
    ]);
  }

  /// Pins [machineId] by the word of the trust group or the device log ([fromLog]), unless another
  /// key is known for it here ([MachineKeys.takes]) or [unless] says so by then: false, and nothing changes.
  Future<bool> adopt(
    String machineId,
    List<int> pub, {
    String label = '',
    bool fromLog = false,
    Future<bool> Function()? unless,
  }) => _change(() async {
    if (await unless?.call() ?? false) return false;
    final known = await machineKeys();
    if (!known.takes(machineId, b64e(pub), fromLog: fromLog)) return false;
    if (known.pinned[machineId] != b64e(pub)) await _pin(machineId, pub, label);
    return true;
  });

  /// False when [machineId] was not linked. Its key is kept as the one it had.
  Future<bool> unlink(String machineId) => _change(() async {
    final pinned = (await peer(machineId))?.pub;
    if (pinned == null) return false;
    await _forget(machineId, b64e(pinned), letGo: false);
    return true;
  });

  /// Unlinks every computer whose key here is [pub], and answers them. No word links it again before [removed],
  /// which keeps its removal.
  Future<List<String>> unlinkKey(
    String pub, {
    required Future<void> Function() removed,
  }) => _change(() async {
    final gone = [
      for (final p in await peers())
        if (b64e(p.pub) == pub) p.machineId,
    ];
    for (final machineId in gone) {
      await _forget(machineId, pub, letGo: false);
    }
    await removed();
    return gone;
  });

  /// What the account's log says became of these computers' keys here ([former]): each is unpinned,
  /// and one let go has the next key the log names taken as any new computer's, that one only. One
  /// linked since [before] was read keeps its link. Answers the computers that were pinned until now.
  Future<List<String>> unpin(
    MachineKeys before,
    Map<String, ({String pub, bool letGo})> former,
  ) => _change(() async {
    final pinned = (await machineKeys()).pinned;
    final gone = <String>[];
    for (final MapEntry(key: machineId, value: was) in former.entries) {
      if (pinned[machineId] != before.pinned[machineId]) continue;
      await _forget(machineId, was.pub, letGo: was.letGo);
      if (pinned.containsKey(machineId)) gone.add(machineId);
    }
    return gone;
  });

  /// The key first, then the pin: cut in between, the pin still says which key it is.
  Future<void> _forget(
    String machineId,
    String pub, {
    required bool letGo,
  }) async {
    await _remember(machineId, pub, letGo: letGo);
    final current = await peers();
    if (current.any((peer) => peer.machineId == machineId)) {
      await _write([
        for (final peer in current)
          if (peer.machineId != machineId) peer,
      ]);
    }
  }

  Future<void> _remember(
    String machineId,
    String pub, {
    required bool letGo,
  }) async {
    final read = await _former();
    final former = {...read.rows}..remove(machineId);
    final all = [
      ...former.entries,
      MapEntry(machineId, (pub: pub, letGo: letGo)),
    ];
    // Only ones let go are forgotten, the first first.
    final held = all.where((e) => !e.value.letGo),
        free = all.where((e) => e.value.letGo);
    final over = max(0, all.length - MachineKeys.formerKept);
    await _writeFormer(
      Map.fromEntries([...held, ...free.skip(over)]),
      whole: read.whole,
    );
  }

  /// Not [whole]: it goes on as one that cannot be read, by a row that is none.
  Future<void> _writeFormer(
    Map<String, ({String pub, bool letGo})> rows, {
    required bool whole,
  }) => _storage.write(
    _formerKey,
    jsonEncode({
      for (final e in rows.entries)
        e.key: {'pub': e.value.pub, 'letGo': e.value.letGo},
      if (!whole) '': null,
    }),
  );

  /// The rows that can be read. Not [whole] when the record is there and not every row of it can.
  Future<({Map<String, ({String pub, bool letGo})> rows, bool whole})>
  _former() async {
    final raw = await _storage.read(_formerKey);
    const none = <String, ({String pub, bool letGo})>{};
    if (raw == null) return (rows: none, whole: true);
    final decoded = _decoded(raw);
    if (decoded is! Map) return (rows: none, whole: false);
    final rows = {
      for (final e in decoded.entries)
        if ((e.key, e.value) case (
          final String id,
          {'pub': final String pub, 'letGo': final bool letGo},
        ))
          id: (pub: pub, letGo: letGo),
    };
    return (rows: rows, whole: rows.length == decoded.length);
  }

  /// While [MachineKeys.unread]: a new record, in which each of [listed] (the computers on the account's
  /// list) that is not linked here had a key nobody knows, so only the person's link gives it one.
  /// Whether there was anything to mend.
  Future<bool> mendKeys(Iterable<String> listed) => _change(() async {
    final known = await machineKeys();
    if (!known.unread) return false;
    if (_peersUnread) await _write(await peers());
    await _writeFormer({
      ...(await _former()).rows,
      for (final id in listed)
        if (!known.pinned.containsKey(id)) id: (pub: '', letGo: false),
    }, whole: true);
    return true;
  });

  /// The key each computer has here, or had when its pin went.
  Future<MachineKeys> machineKeys() async {
    final former = await _former();
    final pinned = {
      for (final peer in await peers()) peer.machineId: b64e(peer.pub),
    };
    return MachineKeys(
      pinned,
      former.rows,
      unread: !former.whole || _peersUnread,
    );
  }

  /// The trust group as this phone last knew it (`group_sync.dart`), as stored JSON; null when
  /// there is none yet or it cannot be read. `over`: a build from before wrote it over this one's.
  Future<Object?> groupRoster() async {
    final raw = await _storage.read(_groupKey);
    if (raw == null) return null;
    try {
      final group = jsonDecode(raw);
      return group is Map && await _isOver(group)
          ? {...group, 'over': true}
          : group is Map
          ? ({...group}..remove('v'))
          : group;
    } on FormatException {
      return null;
    }
  }

  Future<bool> _isOver(Map<Object?, Object?> group) async =>
      group['v'] != _groupMark['v'] &&
      await _storage.read(_groupMarkedKey) != null;

  bool _groupMarked = false;

  Future<void> _writeGroup(Map<Object?, Object?> group) async {
    await _storage.write(_groupKey, jsonEncode({...group, ..._groupMark}));
    if (_groupMarked) return;
    if (await _storage.read(_groupMarkedKey) == null)
      await _storage.write(_groupMarkedKey, '1');
    _groupMarked = true;
  }

  Future<void> writeGroupRoster(Map<String, Object> roster) =>
      changeGroupRoster((_) => roster);

  /// The changes to the trust group, one after another. [pin] and [writeTrust] wait for them inside [_change]:
  /// nothing in here may wait for that one.
  Future<void> _groupChanges = Future.value();

  Future<T> _changeGroup<T>(Future<T> Function() body) {
    final run = _groupChanges.then((_) => body());
    _groupChanges = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  /// Writes what [change] makes of the trust group as stored then ([groupRoster]); null leaves it.
  Future<void> changeGroupRoster(
    Map<String, Object>? Function(Object? stored) change,
  ) => _changeGroup(() async {
    final roster = change(await groupRoster());
    if (roster != null) await _writeGroup(roster);
  });

  /// This device's verified copy of the account's device key log (`device_log_sync.dart`), as stored
  /// JSON; null when there is none yet or it cannot be read.
  Future<Object?> deviceLog() async {
    final raw = await _storage.read(_devLogKey);
    if (raw == null) return null;
    try {
      return jsonDecode(raw);
    } on FormatException {
      return null;
    }
  }

  Future<void> writeDeviceLog(Map<String, Object?> log) =>
      _storage.write(_devLogKey, jsonEncode(log));

  /// The device key logs of accounts this device was signed in to before, by account id, as stored
  /// JSON; empty when there are none or they cannot be read.
  Future<Map<String, Object?>> deviceLogArchive() async {
    final raw = await _storage.read(_devLogArchiveKey);
    if (raw == null) return {};
    try {
      final decoded = jsonDecode(raw);
      return decoded is Map ? decoded.cast<String, Object?>() : {};
    } on FormatException {
      return {};
    }
  }

  Future<void> writeDeviceLogArchive(Map<String, Object?> archive) =>
      _storage.write(_devLogArchiveKey, jsonEncode(archive));

  /// Which sign-in by hand this device is under (`device_log_sync.dart` keeps its marks per sign-in);
  /// null when none was recorded.
  Future<String?> signInEpoch() => _storage.read(_signInKey);

  Future<void> writeSignInEpoch(String epoch) =>
      _storage.write(_signInKey, epoch);

  /// The account the sign-in by hand [epoch] was made to, as the profile said right after it; null
  /// when none was recorded for that sign-in (one recorded for an earlier sign-in never answers).
  Future<String?> signInAcct(String epoch) async {
    final raw = await _storage.read(_signInAcctKey);
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map &&
          decoded['epoch'] == epoch &&
          decoded['acct'] is String) {
        return decoded['acct'] as String;
      }
    } on FormatException {
      // Unreadable: none recorded.
    }
    return null;
  }

  Future<void> writeSignInAcct(String epoch, String acct) => _storage.write(
    _signInAcctKey,
    jsonEncode({'epoch': epoch, 'acct': acct}),
  );

  /// What this device trusts — its pins, the keys of those gone and its trust group — as stored:
  /// kept with an account's device key log when this device signs in to another one ([writeTrust]
  /// puts it back).
  Future<Map<String, Object?>> trustSnapshot() async => {
    'peers': await _storage.read(_peersKey),
    'group': await _storage.read(_groupKey),
    'former': await _storage.read(_formerKey),
    if (await groupRoster() case {'over': true}) 'over': true,
  };

  /// Trust exactly what [snapshot] ([trustSnapshot]) holds; an empty one trusts nothing. The held
  /// pins ([_peers]) are let go of on both sides of the write, so none is believed from before it.
  Future<void> writeTrust(Map<Object?, Object?> snapshot) =>
      _change(() => _changeGroup(() => _writeTrust(snapshot)));

  Future<void> _writeTrust(Map<Object?, Object?> snapshot) async {
    await _put(_formerKey, snapshot['former']);
    _peers = null;
    try {
      await _put(_peersKey, snapshot['peers']);
    } finally {
      _peers = null;
    }
    await _put(_groupKey, snapshot['group']);
    // One kept before the mark was there is as this build found it.
    if (snapshot['over'] != true) {
      if (await groupRoster() case {'over': true} && final Map group) {
        await _writeGroup({...group}..remove('over'));
      }
    }
  }

  Future<void> _put(String key, Object? value) =>
      value is String ? _storage.write(key, value) : _storage.delete(key);

  /// This device was removed from the account's device key log: its identity is spent. The next one
  /// minted is a new device, which every other device announces as one. The log as this device
  /// verified it stays, with every mark on it: signing in again to the same account goes on from there.
  Future<void> forgetIdentity() async {
    _identity = null;
    await _storage.delete(_seedKey);
  }

  /// The one path that changes the peer list, so the one place the cache is
  /// replaced.
  ///
  /// ⚠️ The cache is dropped BEFORE the write and reseeded only once it lands.
  /// Seeding first would publish a list that a failed write never persisted, and
  /// this app would then dial a machine it believes it linked until it was
  /// relaunched. Dropping first costs at most one re-read on the next dial; both
  /// orders keep [peers] sorted, because the reseeded list is sorted here the
  /// same way [_readPeers] sorts the file.
  Future<void> _write(List<MachinePeer> peers) async {
    // What the links said is lost from here on: the other record says so until [mendKeys]. One it has as
    // let go can have been linked since.
    if (_peersUnread) {
      await _writeFormer({
        for (final e in (await _former()).rows.entries)
          e.key: (pub: e.value.pub, letGo: false),
      }, whole: false);
    }
    _peers = null;
    await _storage.write(
      _peersKey,
      jsonEncode([for (final peer in peers) peer.toJson()]),
    );
    _peersUnread = false;
    final sorted = [...peers]..sort((a, b) => b.linkedAt.compareTo(a.linkedAt));
    _peers = Future.value(sorted);
  }
}
