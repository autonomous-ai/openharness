import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/core/relative_time.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/link_words.dart';

import 'fingerprint_text.dart';
import 'phone_sheet.dart';
import 'remove_machine.dart';
import 'settings_row.dart';
import 'tty.dart';
import 'tty_controls.dart';

/// The answer to a new device, as the desktop's own page says it
/// (`desktop/lib/widgets/account_device_detail.dart`).
const kItsMine = 'It’s mine';

/// One device in full: its facts, its whole key code to compare on that device, and what to do about
/// it: "It’s mine" while it is new.
class DeviceDetailPage extends StatefulWidget {
  const DeviceDetailPage({
    super.key,
    required this.notifier,
    required this.row,
    this.lastSeen,
  });

  final AppNotifier notifier;
  final DeviceLogRow row;

  /// When this key last opened a session (ms since the epoch), when the backend said.
  final int? lastSeen;

  @override
  State<DeviceDetailPage> createState() => _DeviceDetailPageState();
}

class _DeviceDetailPageState extends State<DeviceDetailPage> {
  bool _removing = false;
  String? _error;

  /// Its removal was asked for and is not confirmed yet.
  late bool _asked;
  late int _revision;

  @override
  void initState() {
    super.initState();
    _asked = widget.row.unconfirmed;
    _revision = widget.notifier.devicesRevision;
    widget.notifier.addListener(_changed);
  }

  @override
  void dispose() {
    widget.notifier.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    if (widget.notifier.devicesRevision == _revision) return;
    _revision = widget.notifier.devicesRevision;
    if (_asked && !_removing) unawaited(_settle());
  }

  /// The list was read again: off it, the device is removed; still on it and no longer waiting, it was
  /// not.
  Future<void> _settle() async {
    final listing = await widget.notifier.deviceListing();
    if (!mounted || !_asked || _removing) return;
    final row = [
      for (final r in listing.members)
        if (r.member.pub == _row.member.pub) r,
    ].firstOrNull;
    if (row == null) {
      if (!listing.off.contains(_row.member.pub)) return;
      if (ModalRoute.of(context)?.isCurrent ?? false) {
        Navigator.of(context).pop();
      }
    } else if (!row.unconfirmed) {
      setState(() => _asked = false);
    }
  }

  /// As the list had it when it was last asked.
  late DeviceLogRow _row = widget.row;

  /// Its key is off the list, and its computer has another one there: nothing is left to remove here.
  bool _replaced = false;

  /// After a Remove that was refused: what the next one is asked of is the device as it is now.
  Future<void> _readAgain() async {
    final DeviceLogListing listing;
    try {
      listing = await widget.notifier.deviceListing();
    } catch (_) {
      return;
    }
    if (!mounted) return;
    final pub = _row.member.pub, computer = _row.member.machineId;
    final now = [
      for (final r in listing.members)
        if (r.member.pub == pub) r,
    ].firstOrNull;
    setState(() {
      if (now != null) {
        _row = now;
      } else {
        _replaced =
            computer.isNotEmpty &&
            listing.members.any((r) => r.member.machineId == computer);
      }
    });
  }

  String get _name =>
      _row.member.label.trim().isEmpty ? 'Unnamed device' : _row.member.label;

  String get _nameInLine =>
      _row.member.label.isEmpty ? 'this device' : _row.member.label;

  /// What a removal that is asked for, or failed, was of.
  String get _removed => _row.otherKey ? 'this key' : _nameInLine;

  Future<void> _remove() async {
    final name = _nameInLine;
    // A computer leaves the account whole, its machine record too, as at its every other Remove. A key
    // that is not the one it was linked with here goes alone: the record is the computer's.
    final anotherKey = _row.otherKey;
    final computer = _row.member.kind == 'machine' && !anotherKey
        ? _row.member.machineId
        : '';
    final confirmed = computer.isNotEmpty
        ? await askRemoveMachine(context, widget.notifier, computer, name: name)
        : await confirmPhoneAction(
            context,
            title: anotherKey ? removeKeyTitle : 'Remove $name?',
            message: anotherKey
                ? removeKeyMessage(_row.member.label)
                : 'It stops reaching your machines on every device, and is signed out. '
                      'Signing in on it again adds it back as a new device.',
            confirmLabel: 'Remove',
            icon: LucideIcons.shieldOff300,
          );
    if (!confirmed || !mounted) return;
    setState(() {
      _removing = true;
      _error = null;
    });
    final error = computer.isNotEmpty
        ? await widget.notifier.deleteMachine(computer, key: _row.member.pub)
        : await widget.notifier.removeDevice(_row.member.pub);
    if (!mounted) return;
    if (error == null) {
      Navigator.of(context).pop();
      return;
    }
    final asked = computer.isNotEmpty
        ? widget.notifier.machineRemovalAsked(computer)
        : error == 'UNCONFIRMED';
    final said = computer.isNotEmpty
        ? error
        : 'Couldn’t remove $_removed. Try again.';
    if (!asked) await _readAgain();
    if (!mounted) return;
    setState(() {
      _removing = false;
      _asked = asked;
      _error = asked ? null : said;
    });
  }

  void _mine() {
    // The suspension is lifted only when this page says there is one: "It's mine" is the person
    // vouching for what is on screen.
    widget.notifier.dismissNewDevice(
      _row.member.pub,
      liftSuspension: _row.suspended,
    );
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final tty = Tty.of(context);
    final member = _row.member;
    final isMachine = member.kind == 'machine';
    final lastSeen = widget.lastSeen;
    final now = DateTime.now();
    final fp = _row.fingerprint;
    final canPop = Navigator.of(context).canPop();
    return Scaffold(
      backgroundColor: tty.ground,
      body: SafeArea(
        bottom: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Always pushed — from Your devices or its History — so it
            // carries the way back as Your devices does: above the title, outside the list.
            if (canPop)
              Align(
                alignment: Alignment.centerLeft,
                child: TtyBackButton(
                  onPressed: () => Navigator.of(context).maybePop(),
                ),
              ),
            Expanded(
              child: ListView(
                padding: EdgeInsets.fromLTRB(
                  Tty.origin,
                  canPop ? 8 : 12,
                  Tty.origin,
                  MediaQuery.paddingOf(context).bottom + 24,
                ),
                children: [
                  TtyText(_name, size: TtySize.title, weight: FontWeight.w600),
                  const SizedBox(height: 12),
                  SettingsGroup(
                    children: [
                      SettingsRow(
                        title: 'Kind',
                        value: isMachine ? 'Computer' : 'App',
                      ),
                      SettingsRow(
                        title: 'Added',
                        value: fullDateTime(signedTime(member.addedAt)),
                      ),
                      if (lastSeen != null)
                        SettingsRow(
                          title: 'Last active',
                          value: relativeAgo(signedTime(lastSeen), now),
                        ),
                      if (isMachine && member.machineId.isNotEmpty)
                        SettingsRow(
                          title: 'Machine',
                          value: member.machineId.substring(
                            0,
                            member.machineId.length < 8
                                ? member.machineId.length
                                : 8,
                          ),
                        ),
                      // Another of the person's devices said "It's mine" for it while it was new
                      // here: the page says where it was settled.
                      if (_row.confirmed case final confirmed?)
                        SettingsRow(
                          key: const Key('device-detail-confirmed'),
                          title: 'Confirmed',
                          value:
                              'on ${confirmed.label.trim().isEmpty ? 'another device' : confirmed.label.trim()}',
                        ),
                    ],
                  ),
                  if (fp.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    FingerprintBlock(
                      fp,
                      large: true,
                      copyKey: const Key('device-detail-copy'),
                    ),
                    const SizedBox(height: 8),
                    // Wraps: the explanation is a sentence, not a terminal line.
                    Text(
                      fingerprintHowToCompare(computer: isMachine),
                      style: tty.style(color: tty.dim),
                    ),
                  ],
                  if (_row.suspended) ...[
                    const SizedBox(height: 12),
                    Text(
                      'Not trusted here: added after this device’s list and another’s split. '
                      'Review the list to trust it again.',
                      style: tty.style(color: tty.red),
                    ),
                  ],
                  if (_row.waits) ...[
                    const SizedBox(height: 12),
                    Text(
                      _row.otherKey
                          ? linkedWithAnotherKey(_row.member.label)
                          : needsNewSignIn(_row.member.label),
                      style: tty.style(color: tty.yellow),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      _row.otherKey
                          ? removeOldKey
                          : heldBackReason(_row.member.label, _row),
                      style: tty.style(color: tty.dim),
                    ),
                  ],
                  if (_asked && !_removing) ...[
                    const SizedBox(height: 12),
                    Text(
                      removalAskedLine(_removed),
                      style: tty.style(color: tty.yellow),
                    ),
                  ],
                  if (_error case final error?) ...[
                    const SizedBox(height: 12),
                    Text(error, style: tty.style(color: tty.red)),
                  ],
                  if (!_replaced && (_row.pending || !_row.self)) ...[
                    const SizedBox(height: 16),
                    SettingsGroup(
                      children: [
                        // It would not let one in that waits for its link.
                        if (_row.pending && !_row.waits)
                          SettingsRow(
                            key: const Key('device-detail-mine'),
                            title: kItsMine,
                            onTap: _removing ? null : _mine,
                          ),
                        if (!_row.self)
                          SettingsRow(
                            key: const Key('device-detail-remove'),
                            title: _removing
                                ? 'Removing…'
                                : 'Remove this device',
                            destructive: true,
                            onTap: _removing
                                ? null
                                : () => unawaited(_remove()),
                          ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
