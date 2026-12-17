import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import '../core/local_key_value_store.dart';

/// The dial on this desk, as the daemon last reported it over the local socket.
///
/// Three facts and nothing else: whether it is plugged in, which firmware it greeted with, and whether
/// an update is going over the cable right now. The daemon sends `dial_status` on every change and
/// once more the moment this window connects, so a window opened after the dial was plugged in is not
/// left believing there is none.
/// Everything a device persists, and the face it persists it on.
///
/// Named fields, not the firmware's NVS bitmask: those bit positions are the device's private
/// arrangement, and an app that knew them would have to ship in step with a header it cannot see.
///
/// [round] is not a preference. It is the face, and the row it governs is HIDDEN on a square rather
/// than greyed out — a disabled control still claims the setting exists.
class DeviceSettings {
  const DeviceSettings({
    required this.brightness,
    required this.character,
    required this.face,
    required this.muted,
    required this.quiet,
    required this.straightTitle,
    required this.focusFace,
    required this.scrollReversed,
    required this.round,
    required this.voiceLang,
    this.followCompanion,
    this.companion,
    this.companionProtocol,
    this.companionDetails,
  });

  final int brightness;
  final int character;

  /// The glass, in pixels across. Informational — a support line reads it, nobody chooses it.
  final int face;
  final bool muted, quiet, straightTitle, focusFace, scrollReversed, round;
  final String voiceLang;

  final bool? followCompanion;
  final String? companion;
  final int? companionProtocol;
  final DialCompanion? companionDetails;

  /// Last-reported values for the local device library. Restoring these never
  /// marks a device connected or sends settings back to it.
  Map<String, Object?> toJson() => {
    'brightness': brightness,
    'character': character,
    'face': face,
    'muted': muted,
    'quiet': quiet,
    'straightTitle': straightTitle,
    'focusFace': focusFace,
    'scrollReversed': scrollReversed,
    'round': round,
    'voiceLang': voiceLang,
    if (followCompanion != null) 'followCompanion': followCompanion,
  };

  /// Read with `is`, never `as`, and refused whole when a field is missing: a default here is a value
  /// this window invented, and the pane would then offer a setting the device does not have.
  static DeviceSettings? fromJson(Object? value) {
    if (value is! Map) return null;
    bool? flag(String key) => value[key] is bool ? value[key] as bool : null;
    final brightness = value['brightness'];
    final character = value['character'];
    final face = value['face'];
    final lang = value['voiceLang'];
    if (brightness is! num ||
        character is! num ||
        face is! num ||
        lang is! String) {
      return null;
    }
    final muted = flag('muted'), quiet = flag('quiet');
    final straight = flag('straightTitle'), focus = flag('focusFace');
    final scroll = flag('scrollReversed'), round = flag('round');
    if (muted == null ||
        quiet == null ||
        straight == null ||
        focus == null ||
        scroll == null ||
        round == null) {
      return null;
    }
    return DeviceSettings(
      brightness: brightness.round().clamp(0, 100),
      character: character.round(),
      face: face.round(),
      muted: muted,
      quiet: quiet,
      straightTitle: straight,
      focusFace: focus,
      scrollReversed: scroll,
      round: round,
      voiceLang: lang,
      followCompanion: value['followCompanion'] is bool
          ? value['followCompanion'] as bool
          : null,
      companion: value['companion'] is String
          ? value['companion'] as String
          : null,
      companionProtocol: value['companionProtocol'] == 2 ? 2 : null,
      companionDetails: value['companionProtocol'] == 2
          ? DialCompanion.fromJson(value['companionDetails'])
          : null,
    );
  }
}

/// The identity acknowledged by the physical screen, not an optimistic choice.
class DialCompanion {
  const DialCompanion({
    required this.id,
    required this.uid,
    required this.version,
    required this.seed,
    required this.colour,
    required this.mark,
  });

  final String id, uid, version;
  final int seed, colour, mark;

  static DialCompanion? fromJson(Object? value) {
    if (value is! Map) return null;
    final id = value['id'], uid = value['uid'], version = value['version'];
    final seed = value['seed'], colour = value['colour'], mark = value['mark'];
    if (id is! String ||
        uid is! String ||
        uid.isEmpty ||
        uid.length > 64 ||
        !const ['0.1', '1.0', '2.0'].contains(version) ||
        seed is! int ||
        seed < 0 ||
        seed > 0xffffffff ||
        colour is! int ||
        colour < -1 ||
        colour > 5 ||
        mark is! int ||
        mark < 0 ||
        mark > 4) {
      return null;
    }
    return DialCompanion(
      id: id,
      uid: uid,
      version: version as String,
      seed: seed,
      colour: colour,
      mark: mark,
    );
  }
}

/// What the Harness Eye's lens was last seen as. [unknown] until its first look or Aim: the camera is
/// unpowered at rest.
enum EyeLens { clear, covered, unknown }

enum EyeKind { look, listen }

/// One ask of the Eye: who, from which lab, when, and how it ended. Never what it saw or heard.
class EyeActivity {
  const EyeActivity({
    required this.at,
    required this.agent,
    required this.lab,
    required this.kind,
    this.secs,
    required this.outcome,
  });

  final DateTime at;
  final String agent, lab;
  final EyeKind kind;

  /// How long a listen ran for. Null on a look.
  final int? secs;

  /// The devices process's key: `sent`, `timeout`, `fail-dark` and the rest. A key this window does not
  /// know is kept, and shown without words.
  final String outcome;

  static EyeActivity? fromJson(Object? value) {
    if (value is! Map) return null;
    final at = value['at'], agent = value['agent'], lab = value['lab'];
    final outcome = value['outcome'], secs = value['secs'];
    final kind = switch (value['kind']) {
      'look' => EyeKind.look,
      'listen' => EyeKind.listen,
      _ => null,
    };
    if (at is! int ||
        agent is! String ||
        lab is! String ||
        outcome is! String ||
        kind == null) {
      return null;
    }
    return EyeActivity(
      at: DateTime.fromMillisecondsSinceEpoch(at),
      agent: agent,
      lab: lab,
      kind: kind,
      secs: kind == EyeKind.listen && secs is int ? secs : null,
      outcome: outcome,
    );
  }
}

/// The Harness Eye on this computer, from `dial_status.eye` (docs/plans/2026-12-11-eye-host-design.md): its state
/// and who asked it to look or listen. Only this computer's windows get it, and it never carries a picture, a sound
/// or a file's path; whatever else the frame holds is not read.
class HarnessEye {
  const HarnessEye({
    required this.id,
    required this.plugged,
    required this.on,
    required this.lens,
    required this.aimed,
    this.activity = const [],
  });

  /// The devices process keeps the last 20; a window keeps no more whatever it is sent.
  static const activityMax = 20;

  final String id;
  final bool plugged, on, aimed;
  final EyeLens lens;

  /// Oldest first, at most [activityMax].
  final List<EyeActivity> activity;

  static HarnessEye? fromJson(Object? value) {
    if (value is! Map) return null;
    final id = value['id'], state = value['state'], rows = value['activity'];
    if (id is! String || id.isEmpty || state is! Map) return null;
    final plugged = state['plugged'], on = state['on'], aimed = state['aimed'];
    if (plugged is! bool || on is! bool || aimed is! bool) return null;
    // The devices process sends at most 20: reading twice that, from the newest, leaves room for rows this window
    // cannot read without reading a list of any length.
    final sent = rows is List ? rows : const [];
    final read = [
      for (final row in sent.skip(math.max(0, sent.length - activityMax * 2)))
        ?EyeActivity.fromJson(row),
    ];
    return HarnessEye(
      id: id,
      plugged: plugged,
      on: on,
      aimed: aimed,
      lens: switch (state['lens']) {
        'clear' => EyeLens.clear,
        'covered' => EyeLens.covered,
        _ => EyeLens.unknown,
      },
      activity: read.sublist(math.max(0, read.length - activityMax)),
    );
  }
}

class DialStatus {
  const DialStatus({
    required this.attached,
    this.id,
    this.mac,
    this.settings,
    this.devices = const [],
    this.fw,
    this.hw,
    this.board,
    this.updating,
    this.problem,
    this.eye,
    this.listening = false,
  });

  static const none = DialStatus(attached: false);

  final bool attached;

  /// Which device this is when the desk holds more than one — the daemon fleet's key, the USB serial.
  /// Null from a daemon that predates per-device addressing.
  final String? id;

  /// The device's own address. Survives being moved to another port; [id] may not.
  final String? mac;

  /// What the device last said it holds — never what this window last asked for. Null until it has
  /// greeted, and from a firmware that has no settings to report.
  final DeviceSettings? settings;

  /// Every device on this desk. Empty from a daemon that reports only one; the flat fields on this
  /// object then repeat whichever it picked.
  final List<DialStatus> devices;

  /// The version it greeted with. Null until the first greeting — a dial can be on the wire before it
  /// has said which image it runs.
  final String? fw;

  /// Which of the two dials it is — `cst9217+axp2101` or `cst816s` — as the firmware detected itself
  /// at boot. Null from a firmware that predates the field. Shown only in the row's detail: a person
  /// does not choose it, support reads it.
  final String? hw;

  /// `hello.board` — `pro` for the square Harness Pro, `max` for the Harness Max. Null (a round dial) from older daemons.
  final String? board;

  /// The Harness Pro: only brightness, sound and voice language are its to change. The old Player-1
  /// build says `hw: harness-pro` without a board.
  bool get isPro => board == 'pro' || hw == 'harness-pro';

  /// Harness Max: the Pro's chip and firmware on an 8.8" bar.
  bool get isMax => board == 'max';

  /// The ESP32-P4 boards: none has the round dial's artwork rows, faces or scrolling.
  bool get isP4 => isPro || isMax;

  /// The version on its way over the cable, or null. The one state that deserves its own word in the
  /// window, because it is the minute in which people unplug the thing.
  final String? updating;

  /// Something the person has to do about this device, in the daemon's words, shown as they are: a Harness
  /// Pro that stayed silent after a reset over its cable is asked to be unplugged and plugged back in.
  final String? problem;

  /// The Harness Eye on this computer. Null until the devices process has seen one, and in every frame but this
  /// computer's own.
  final HarnessEye? eye;

  /// Whether the devices process's own listener is open: the door the window
  /// tells this computer's lock and unlock by (`devices/devices_lock.dart`).
  /// The devices send `notify`, the Notifications mode, only while it is (CLI
  /// `services/devices.ts` `sayStatus`), and only to this computer's windows.
  final bool listening;

  /// What to call this robot on screen.
  ///
  /// `hw` is what the firmware detected itself as at boot — `cst816s`, `cst9217+axp2101` — which is a
  /// touch controller, not a name a person would use. It is shown in the card's detail line where
  /// support can read it; the heading gets a word instead, and "Dial" is the only device this
  /// firmware is.
  String get name => 'Dial';

  /// Read with `is`, never `as`: this crosses a socket, so its shape belongs to the other end.
  static DialStatus fromJson(Map<String, dynamic> json) => DialStatus(
    attached: json['attached'] == true,
    id: json['id'] is String && (json['id'] as String).isNotEmpty
        ? json['id'] as String
        : null,
    mac: json['mac'] is String && (json['mac'] as String).isNotEmpty
        ? json['mac'] as String
        : null,
    settings: DeviceSettings.fromJson(json['settings']),
    devices: [
      if (json['devices'] is List)
        for (final row in json['devices'] as List)
          if (row is Map) DialStatus.fromJson(row.cast<String, dynamic>()),
    ],
    fw: json['fw'] is String && (json['fw'] as String).isNotEmpty
        ? json['fw'] as String
        : null,
    hw: json['hw'] is String && (json['hw'] as String).isNotEmpty
        ? json['hw'] as String
        : null,
    board: json['board'] is String && (json['board'] as String).isNotEmpty
        ? json['board'] as String
        : null,
    updating:
        json['updating'] is String && (json['updating'] as String).isNotEmpty
        ? json['updating'] as String
        : null,
    problem: json['problem'] is String && (json['problem'] as String).isNotEmpty
        ? json['problem'] as String
        : null,
    eye: HarnessEye.fromJson(json['eye']),
    listening: json['notify'] is String,
  );
}

/// What the rail's device row needs: the live status, plus one remembered bit — has a dial EVER been
/// seen on this computer?
///
/// That bit is what separates "no device" from "unplugged". A person who has never owned one is
/// shown the way to get one; a person whose dial is in a drawer is told it is unplugged, and is not
/// sold a second one every time they look at the rail. It persists, because the drawer outlives the
/// app's process.
class DialState extends ChangeNotifier {
  DialState([this._storage]);

  static const _seenKey = 'dial_seen';

  final LocalKeyValueStore? _storage;

  DialStatus status = DialStatus.none;
  bool seen = false;

  Future<void> restore() async {
    try {
      seen = (await _storage?.read(_seenKey)) == '1';
    } catch (_) {
      seen =
          false; // a missing or unreadable file is a first run, not a failure
    }
    notifyListeners();
  }

  /// Every device on this desk, in the order the daemon found them.
  ///
  /// A daemon that reports only one sends no list, so the flat status stands in for it. The rule is the
  /// same either way: a device that is unplugged but was seen stays on the list, because the pane shows
  /// its rows read-only rather than dropping the robot while a cable is out.
  List<DialStatus> get devices {
    if (status.devices.isNotEmpty) return status.devices;
    return status.attached || status.settings != null ? [status] : const [];
  }

  void apply(DialStatus next) {
    status = next;
    if (next.attached && !seen) {
      seen = true;
      // Never awaited: a write that fails costs one wrong word in the rail on the next launch, which
      // is a far smaller wrong than an exception thrown out of a socket frame.
      _storage?.write(_seenKey, '1').catchError((_) {});
    }
    notifyListeners();
  }

  /// A lost host connection cannot leave USB controls writable. Retain the
  /// last readings until the daemon greets this window again. Nor does it
  /// leave the devices' listener open: the devices process that answers the
  /// next connection may be a new one, which has not heard the lock.
  void disconnect() {
    if (!status.attached &&
        !status.listening &&
        !devices.any((d) => d.attached)) {
      return;
    }
    apply(
      DialStatus(
        attached: false,
        devices: [
          for (final device in devices)
            DialStatus(
              attached: false,
              id: device.id,
              mac: device.mac,
              fw: device.fw,
              hw: device.hw,
              board: device.board,
              settings: device.settings,
            ),
        ],
      ),
    );
  }
}
