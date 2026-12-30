import 'dart:convert';

import 'package:flutter/widgets.dart' show StringCharacters;

import '../core/relative_time.dart';
import '../e2ee/keys.dart' show fingerprint;
import '../viewer/device_log.dart';
import '../viewer/device_log_sync.dart';

/// One device on the account, as the Devices list draws it — whichever end verified the log: this
/// computer's daemon (a desktop build, `GET /api/devices`) or this app itself (a viewer build,
/// `viewer/device_log_sync.dart`).
class AccountDevice {
  const AccountDevice({
    required this.pub,
    required this.label,
    required this.kind,
    required this.machineId,
    required this.addedAt,
    required this.fingerprint,
    required this.self,
    this.lastSeen,
    this.seq,
    this.pending = false,
    this.suspended = false,
    this.waits,
    this.otherKey = false,
    this.heldBy,
    this.confirmedOn,
  });

  final String pub;
  final String label;

  /// `machine` | `viewer`.
  final String kind;
  final String machineId;
  final DateTime addedAt;
  final String fingerprint;

  /// This computer (or this app).
  final bool self;

  /// When this key last opened an E2EE session, as the backend saw it; null when it does not know.
  final DateTime? lastSeen;

  /// The log entry that added it; null when the daemon predates the field.
  final int? seq;

  /// Joined after this end did and nobody marked it as seen.
  final bool pending;

  /// Not trusted here after a fork, until the list is reviewed.
  final bool suspended;

  /// A computer that needs a new sign-in. Null when the daemon predates the field:
  /// [AppNotifier.waitsForLink] then goes by why it can't be opened.
  final bool? waits;

  /// Another key than the one trusted here holds its place.
  final bool otherKey;

  /// The device whose removal it waits over, by the name that device gave itself. Null when not known.
  final String? heldBy;

  /// What the device that said "It's mine" for it was called, when another of the person's devices
  /// confirmed it while it was new here ('' when it had no name); null when none did.
  final String? confirmedOn;

  bool get isMachine => kind == 'machine';

  /// The list itself says it needs a new sign-in. One that is suspended waits for the review first.
  bool get heldBack => !suspended && (waits == true || otherKey);

  AccountDevice withLastSeen(DateTime? at) => AccountDevice(
    pub: pub,
    label: label,
    kind: kind,
    machineId: machineId,
    addedAt: addedAt,
    fingerprint: fingerprint,
    self: self,
    lastSeen: at,
    seq: seq,
    pending: pending,
    suspended: suspended,
    waits: waits,
    otherKey: otherKey,
    heldBy: heldBy,
    confirmedOn: confirmedOn,
  );

  static AccountDevice? fromDaemon(Object? raw) {
    if (raw is! Map) return null;
    final pub = raw['pub'],
        label = raw['label'],
        kind = raw['kind'],
        machineId = raw['machineId'];
    final addedAt = raw['addedAt'], fp = raw['fingerprint'], self = raw['self'];
    if (pub is! String ||
        label is! String ||
        kind is! String ||
        addedAt is! int ||
        fp is! String)
      return null;
    final confirmed = raw['confirmed'];
    return AccountDevice(
      pub: pub,
      label: label,
      kind: kind,
      machineId: machineId is String ? machineId : '',
      addedAt: signedTime(addedAt),
      fingerprint: fp,
      self: self == true,
      seq: raw['seq'] is int ? raw['seq'] as int : null,
      pending: raw['pending'] == true,
      suspended: raw['suspended'] == true,
      waits: raw['waits'] is bool ? raw['waits'] as bool : null,
      otherKey: raw['otherKey'] == true,
      heldBy: _plainName(raw['heldBy']),
      // A daemon that predates "It's mine" for the account sends none.
      confirmedOn: confirmed is Map && confirmed['label'] is String
          ? confirmed['label'] as String
          : null,
    );
  }

  static AccountDevice fromRow(DeviceLogRow row) => AccountDevice(
    pub: row.member.pub,
    label: row.member.label,
    kind: row.member.kind,
    machineId: row.member.machineId,
    addedAt: signedTime(row.member.addedAt),
    fingerprint: row.fingerprint,
    self: row.self,
    seq: row.member.seq,
    pending: row.pending,
    suspended: row.suspended,
    confirmedOn: row.confirmed?.label,
  );
}

/// Another key holds this computer's id on the account, so this computer cannot register (a desktop
/// build's daemon says so; `device_conflict`).
class DeviceConflict {
  const DeviceConflict({
    required this.pub,
    required this.label,
    required this.fingerprint,
    required this.addedAt,
    required this.afterJoin,
  });

  final String pub;
  final String label;
  final String fingerprint;
  final DateTime addedAt;

  /// The holder was added after this computer joined: someone took its place.
  final bool afterJoin;

  /// The listing's `conflict` and the `device_conflict` frame's payload are the same object.
  static DeviceConflict? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final pub = raw['pub'],
        label = raw['label'],
        fp = raw['fingerprint'],
        addedAt = raw['addedAt'];
    if (pub is! String || fp is! String || addedAt is! int) return null;
    return DeviceConflict(
      pub: pub,
      label: label is String ? label : '',
      fingerprint: fp,
      addedAt: signedTime(addedAt),
      afterJoin: raw['afterJoin'] == true,
    );
  }
}

/// What Machines says of [conflict].
String deviceConflictSentence(DeviceConflict conflict) {
  final label = conflict.label.trim();
  final holder =
      '${label.isEmpty ? 'A device' : label} · ${conflict.fingerprint}';
  return conflict.afterJoin
      ? 'Another key took this computer’s place on your account after it joined: $holder. '
            'If you did not set up Harness here again, remove that key from another device now.'
      : 'This computer is held by another key on your account: $holder. If that was an earlier '
            'install of this computer, remove it from another device: this computer '
            'joins on its own once it is gone.';
}

/// Why a computer can't be opened, as this computer's daemon says it in the reason of the close.
enum LinkAsk {
  removed('MACHINE_REMOVED'),
  setUpAgain('MACHINE_SET_UP_AGAIN'),
  tooMany('TOO_MANY'),
  otherCode('E2EE_WELCOME_INVALID'),
  refused('E2E_DENIED');

  const LinkAsk(this.reason);
  final String reason;

  /// Null for a reason that says no more than that it can't, as an older daemon's does.
  static LinkAsk? of(String reason) =>
      values.where((ask) => ask.reason == reason).firstOrNull;
}

/// What the person can do about a computer that can't be opened.
enum LinkStep {
  devices('Your devices'),
  retry('Try again'),
  remove('Remove');

  const LinkStep(this.label);
  final String label;
}

/// Why a computer can't be opened, and what to do.
class LinkWords {
  const LinkWords(
    this.text, {
    this.title,
    this.state,
    String? line,
    this.more = const [],
    this.steps = const [],
  }) : line = line ?? title ?? text;

  /// A word for its state, where the words stand whole under it and need no [line].
  final String? state;

  final String? title;
  final String text;

  /// The small lines under it.
  final List<String> more;

  /// Its buttons, the first of them the main one.
  final List<LinkStep> steps;

  /// Where one line is all there is room for: the title, else the text, unless it has its own.
  final String line;
}

/// What a removal of [name] that failed says, whatever failed: that goes to the log.
String removalFailedMessage(String name) => 'Couldn’t remove $name. Try again.';

/// A computer that can't be opened, where a word or two is all there is room for.
const notConnected = 'Not connected';

/// The words for the computer [name], which can't be opened for [ask], or whose [device] on the account's
/// list waits. [here] is this computer's name; [review] and [tooMany] are about this one's own place on
/// the list. A reason nobody knows here says the least, and so does any of a computer [shared] with this
/// account: only its owner can mend it. [onKeyPage]: said on its key's own page, where **Remove** takes
/// that key alone.
LinkWords linkWords(
  String name,
  LinkAsk? ask, {
  AccountDevice? device,
  String here = 'this computer',
  bool shared = false,
  bool review = false,
  bool tooMany = false,
  bool onKeyPage = false,
}) {
  name = _computerName(name);
  here = _plainName(here) ?? 'this computer';
  if (ask == LinkAsk.tooMany) {
    return const LinkWords(
      'Your account has too many devices. Remove ones you no longer use.',
      steps: [LinkStep.devices],
    );
  }
  if (!shared && (ask == LinkAsk.setUpAgain || device?.heldBack == true)) {
    final by = switch (device?.heldBy) {
      final by? => '$by, a device you haven’t confirmed',
      null => 'a device you haven’t confirmed',
    };
    // Of one another key holds the place of, that key alone may go. One taken out is held back with its next key
    // too, unless it comes back as a new computer.
    final todo = switch (device?.otherKey == true) {
      _ when !onKeyPage => 'remove $name and sign in on it again.',
      true => 'remove that key.',
      false => 'remove $name in Machines and sign in on it again.',
    };
    final why = device?.otherKey == true
        ? 'Another key holds $name’s place on your account.'
        : 'Its access was removed by $by.';
    return LinkWords(
      '$why Check your devices, then $todo',
      title: '$name needs a new sign-in',
      steps: const [LinkStep.devices, LinkStep.remove],
    );
  }
  // With a key on the list again it was signed in since: not removed any more.
  if (!shared && ask == LinkAsk.removed && device == null) {
    final removed = '$name was removed from your account.';
    return LinkWords(
      '$removed Sign in to Harness on it again, or remove it here.',
      state: 'Removed',
      line: removed,
      steps: const [LinkStep.remove],
    );
  }
  if (review || tooMany) {
    final full = registerRefusalSentence('TOO_MANY');
    return LinkWords(
      review ? 'Your device list needs a review.' : full,
      more: [if (review && tooMany) full],
      steps: const [LinkStep.devices],
    );
  }
  if (shared) return LinkWords('Can’t reach $name yet.');
  return switch (ask) {
    LinkAsk.otherCode => LinkWords(
      '$name answers with another code. Look on $name: it says what to do.',
      more: [
        'In Tim on $name: Machines. Without Tim, run there: harness devices list',
      ],
      steps: const [LinkStep.retry],
    ),
    LinkAsk.refused => LinkWords(
      '$name doesn’t let this computer in. Look on $name: it says what to do.',
      more: [
        'In Tim on $name: Machines, $here. Without Tim, run there: harness devices list',
        'Nothing there? Try again in a minute.',
      ],
      steps: const [LinkStep.retry],
    ),
    _ => LinkWords(
      'Can’t reach $name yet. Check that it is signed in to your account.',
      steps: const [LinkStep.retry],
    ),
  };
}

/// The one question before a computer is removed, wherever that is asked.
({String title, String text}) removeComputerQuestion(String name) {
  name = _computerName(name);
  return (
    title: 'Remove $name?',
    text:
        'It leaves your tabs and shares. To use it again, sign in to Harness on '
        '$name itself. When it’s back, compare its code.',
  );
}

/// The question before a computer's key goes alone. Whether the computer still uses it is not known here: one
/// set up again has another. [inMachines]: Machines has the computer, and removes it whole.
({String title, String text}) removeKeyQuestion(
  String name, {
  bool inMachines = false,
}) {
  name = _computerName(name);
  return (
    title: 'Remove this key?',
    text:
        'Only this key goes. If $name still uses it, $name is signed out.'
        '${inMachines ? ' To remove the whole computer, use Machines.' : ''}',
  );
}

String _computerName(String name) => _plainName(name) ?? 'Unnamed computer';

const _nameMax = 40;

/// Controls and marks that draw nothing, and letters and signs that draw a blank (U+115F, U+1160, U+2800,
/// U+3164, U+FFA0).
final _unseen = RegExp(
  r'(?!\s)[\p{Cc}\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]',
  unicode: true,
);

/// A name another device gave itself, for the middle of a sentence: one short line, with nothing in it that
/// moves or hides the words around it. Null when nothing is left.
String? _plainName(Object? raw) {
  if (raw is! String) return null;
  final line = raw
      .replaceAll(_unseen, '')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  if (line.isEmpty) return null;
  final letters = line.characters;
  return letters.length <= _nameMax
      ? line
      : '${letters.take(_nameMax).toString().trimRight()}…';
}

/// What the Devices list says when the backend refused this device a place on the account ([code]).
String registerRefusalSentence(String code) => code == 'TOO_MANY'
    ? 'This device couldn’t join: your account has too many devices. Remove ones you no longer use.'
    : 'This device couldn’t join your account’s device list ($code).';

/// The account's devices and whether the list can be trusted as it stands.
class AccountDevices {
  const AccountDevices({
    required this.devices,
    this.head,
    this.neverRead = false,
    this.frozenReason,
    this.frozenPeers = const [],
    this.pending = const [],
    this.joinedSeq,
    this.baselineSeen = true,
    this.baselineKeys,
    this.conflict,
    this.historyAvailable = true,
    this.registerError,
    this.ownCode,
  });

  final List<AccountDevice> devices;

  /// The last change of the list; null when it could not be read, or a daemon does not send it.
  final DevLogHead? head;

  /// This end says it has not read the account's list once: what is not on this one says nothing. An older
  /// daemon doesn't say.
  final bool neverRead;

  /// Set when this end's copy of the log is FROZEN: the backend served a list that does not match
  /// what was verified before (`fork`, `rollback` or `invalid`). No device is added until someone
  /// reviews the change.
  final String? frozenReason;

  /// Machines that say their own copy is frozen.
  final List<String> frozenPeers;

  bool get frozen => frozenReason != null || frozenPeers.isNotEmpty;

  /// Keys that joined after this end did and nobody marked as seen.
  final List<String> pending;

  /// The log's head when this end joined; null when the daemon predates it.
  final int? joinedSeq;

  /// false until the "Already on your account" list was acknowledged.
  final bool baselineSeen;
  final DeviceConflict? conflict;

  /// The code of this computer's own key, on the list or not; null when its daemon doesn't say.
  final String? ownCode;

  /// Whether the history can be read from here: false for a daemon that predates it.
  final bool historyAvailable;

  /// Why the backend last refused this end a place in the log (`TOO_MANY`, …); null when it did not,
  /// or the daemon predates the field.
  final String? registerError;

  /// The keys the log's own listing named as the baseline panel's (`baseline`), when it sent them; null
  /// from a daemon that predates it, which falls back to the `seq <= joinedSeq` rule.
  final List<String>? baselineKeys;

  /// The devices that were on the account before this end joined it, which it never announced.
  List<AccountDevice> get baseline {
    final keys = baselineKeys;
    if (keys != null) {
      final set = keys.toSet();
      return [
        for (final d in devices)
          if (!d.self && set.contains(d.pub)) d,
      ];
    }
    final joined = joinedSeq;
    if (joined == null) return const [];
    return [
      for (final d in devices)
        if (!d.self && d.seq != null && d.seq! <= joined) d,
    ];
  }

  /// Apps not seen in [unusedAfter]: most likely a browser whose data was cleared, which never signs
  /// its own removal. Offered for removal together; never this app, never a computer (whose
  /// absence is visible in the machine list anyway), never one the backend has no record of.
  List<AccountDevice> unused(
    DateTime now, {
    Duration unusedAfter = const Duration(days: 90),
  }) => [
    for (final d in devices)
      if (!d.self &&
          !d.isMachine &&
          d.lastSeen != null &&
          now.difference(d.lastSeen!) > unusedAfter)
        d,
  ];

  /// This computer (or app): shown on its own in the "This device" card, so the list below leaves it out.
  AccountDevice? get self {
    for (final d in devices) {
      if (d.self) return d;
    }
    return null;
  }

  /// The rows under the "This device" card: the new devices first, newest first,
  /// then the rest by last activity. Ties keep log order — `List.sort` is not stable, so the index breaks them.
  List<AccountDevice> listed() {
    final rows = [
      for (var i = 0; i < devices.length; i++)
        if (!devices[i].self)
          (index: i, device: devices[i], isNew: devices[i].pending),
    ];
    rows.sort((a, b) {
      if (a.isNew != b.isNew) return a.isNew ? -1 : 1;
      final byTime =
          (b.isNew ? b.device.addedAt : b.device.lastSeen ?? b.device.addedAt)
              .compareTo(
                a.isNew
                    ? a.device.addedAt
                    : a.device.lastSeen ?? a.device.addedAt,
              );
      return byTime != 0 ? byTime : a.index.compareTo(b.index);
    });
    return [for (final r in rows) r.device];
  }

  /// Names more than one device goes by (trimmed; an empty name counts as one name). Their rows add the
  /// start of the key code, since two rows that read the same cannot be told apart otherwise.
  Set<String> get sharedNames {
    final seen = <String>{};
    final shared = <String>{};
    for (final d in devices) {
      final name = d.label.trim();
      if (!seen.add(name)) shared.add(name);
    }
    return shared;
  }

  AccountDevices withLastSeen(Map<String, int> seen) => AccountDevices(
    devices: [
      for (final d in devices)
        d.withLastSeen(seen[d.pub] == null ? null : signedTime(seen[d.pub]!)),
    ],
    head: head,
    neverRead: neverRead,
    frozenReason: frozenReason,
    frozenPeers: frozenPeers,
    pending: pending,
    joinedSeq: joinedSeq,
    baselineSeen: baselineSeen,
    baselineKeys: baselineKeys,
    conflict: conflict,
    historyAvailable: historyAvailable,
    registerError: registerError,
    ownCode: ownCode,
  );

  static AccountDevices? fromDaemon(Map<String, dynamic>? raw) {
    if (raw == null) return null;
    final members = raw['members'];
    final frozen = raw['frozen'];
    final peers = raw['frozenPeers'];
    final pending = raw['pending'];
    return AccountDevices(
      devices: members is List
          ? members
                .map(AccountDevice.fromDaemon)
                .whereType<AccountDevice>()
                .toList()
          : const [],
      head: DevLogHead.fromJson(raw['head']),
      neverRead: raw.containsKey('head') && raw['head'] == null,
      frozenReason: frozen is Map && frozen['reason'] is String
          ? frozen['reason'] as String
          : null,
      frozenPeers: peers is List
          ? peers.whereType<String>().toList()
          : const [],
      // An older daemon sends none of these: no `pending` array is how this end knows.
      pending: pending is List
          ? pending.whereType<String>().toList()
          : const [],
      joinedSeq: raw['joinedSeq'] is int ? raw['joinedSeq'] as int : null,
      baselineSeen: raw['baselineSeen'] is bool
          ? raw['baselineSeen'] as bool
          : true,
      baselineKeys: raw['baseline'] is List
          ? (raw['baseline'] as List).whereType<String>().toList()
          : null,
      conflict: DeviceConflict.fromJson(raw['conflict']),
      historyAvailable: pending is List,
      registerError: raw['registerError'] is String
          ? raw['registerError'] as String
          : null,
      ownCode: _codeOf(raw['self']),
    ).withLastSeen(parseLastSeen(raw['lastSeen']));
  }

  static String? _codeOf(Object? pub) {
    if (pub is! String || pub.isEmpty) return null;
    try {
      return fingerprint(base64Decode(pub));
    } on FormatException {
      return null;
    }
  }

  static AccountDevices fromListing(DeviceLogListing listing) => AccountDevices(
    devices: listing.members.map(AccountDevice.fromRow).toList(),
    head: listing.head,
    neverRead: listing.head == null,
    frozenReason: listing.frozen?.reason,
    frozenPeers: listing.frozenPeers,
    pending: listing.pending,
    joinedSeq: listing.joinedSeq,
    baselineSeen: listing.baselineSeen,
    baselineKeys: listing.baseline,
    registerError: listing.registerError,
  );
}

/// What trusting the backend's list again would change.
class DevicesRebaseline {
  const DevicesRebaseline({
    required this.added,
    required this.removed,
    this.head,
    this.logChanged = false,
    this.otherAccount = false,
  });

  /// The "the list changed under the review" answer: nothing was trusted, review again.
  const DevicesRebaseline.changed()
    : added = const [],
      removed = const [],
      head = null,
      logChanged = true,
      otherAccount = false;

  /// The list is another account's than the one signed in to: nothing was trusted, and a review never
  /// switches accounts — signing in again does.
  const DevicesRebaseline.otherAccount()
    : added = const [],
      removed = const [],
      head = null,
      logChanged = false,
      otherAccount = true;

  final List<String> added;
  final List<String> removed;

  /// The head of the list this preview describes; handed back with the confirm so what gets trusted
  /// is what was shown.
  final DevLogHead? head;
  final bool logChanged;
  final bool otherAccount;

  /// Nothing was trusted ([logChanged] or [otherAccount]).
  bool get refused => logChanged || otherAccount;

  static DevicesRebaseline? fromDaemon(Map<String, dynamic>? raw) {
    if (raw == null) return null;
    if (raw['error'] == 'LOG_CHANGED') return const DevicesRebaseline.changed();
    if (raw['error'] == 'OTHER_ACCOUNT')
      return const DevicesRebaseline.otherAccount();
    String name(Object? m) =>
        m is Map && m['label'] is String && (m['label'] as String).isNotEmpty
        ? m['label'] as String
        : 'A device';
    final added = raw['added'], removed = raw['removed'];
    return DevicesRebaseline(
      added: added is List ? added.map(name).toList() : const [],
      removed: removed is List ? removed.map(name).toList() : const [],
      head: DevLogHead.fromJson(raw['head']),
    );
  }

  static DevicesRebaseline fromViewer(DeviceLogRebaseline r) => r.otherAccount
      ? const DevicesRebaseline.otherAccount()
      : DevicesRebaseline(
          added: [
            for (final m in r.added) m.label.isEmpty ? 'A device' : m.label,
          ],
          removed: [
            for (final m in r.removed) m.label.isEmpty ? 'A device' : m.label,
          ],
          head: r.logChanged ? null : r.head,
          logChanged: r.logChanged,
        );
}

/// A device as it joins the account. [kind] is `machine` or `viewer`.
typedef DeviceJoin = ({String pub, String label, String kind});

/// `{pub: ms}` as the backend answers `GET /api/device-keys/seen`; anything else is dropped.
Map<String, int> parseLastSeen(Object? raw) => {
  if (raw is Map)
    for (final e in raw.entries)
      if (e.key is String && e.value is int) e.key as String: e.value as int,
};

/// What a device's row says in place of when it was active, while its removal is not confirmed yet.
const removalAskedRow = 'Removal not confirmed yet';

/// The line under a device's name in the list: `Computer · active now`, `App · last active 2 days ago`.
/// [mark], New or Suspended, comes first of what is said about it. With [sameName] — another device goes
/// by the same name — it ends in the first group of the key code, the one thing that tells the two apart without putting the whole code in the row.
String deviceDetailLine(
  AccountDevice d, {
  required DateTime now,
  required bool sameName,
  bool asked = false,
  String? mark,
}) {
  final what = [d.isMachine ? 'Computer' : 'App', ?mark].join(' · ');
  final when = asked
      ? removalAskedRow
      : activityPhrase(lastSeen: d.lastSeen, addedAt: d.addedAt, now: now);
  final tail = sameName && d.fingerprint.isNotEmpty
      ? ' · ${d.fingerprint.split('·').first}…'
      : '';
  return '$what · $when$tail';
}
