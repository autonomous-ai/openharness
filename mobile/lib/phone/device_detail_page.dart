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

  /// The device as the list has it now.
  late DeviceLogRow _row;

  /// Its removal was asked for and is not confirmed yet.
  late bool _asked;
  late int _revision;
  int _reads = 0;

  @override
  void initState() {
    super.initState();
    _row = widget.row;
    _asked = _row.unconfirmed;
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
    if (!_removing) unawaited(_read());
  }

  /// The list was read again. Once its removal was asked for: off it, the device is removed; still on it and no
  /// longer waiting, it was not.
  Future<void> _read() async {
    final read = ++_reads;
    final DeviceLogListing listing;
    try {
      listing = await widget.notifier.deviceListing();
    } catch (_) {
      // The page says what it said.
      return;
    }
    if (!mounted || _removing || read != _reads) return;
    final row = [
      for (final r in listing.members)
        if (r.member.pub == _row.member.pub) r,
    ].firstOrNull;
    if (row == null) {
      if (!_asked || !listing.off.contains(_row.member.pub)) return;
      if (ModalRoute.of(context)?.isCurrent ?? false) {
        Navigator.of(context).pop();
      }
    } else {
      setState(() {
        _row = row;
        _asked = _asked && row.unconfirmed;
      });
    }
  }

  String get _name =>
      _row.member.label.trim().isEmpty ? 'Unnamed device' : _row.member.label;

  String get _nameInLine =>
      _row.member.label.isEmpty ? 'this device' : _row.member.label;

  /// What a removal that is asked for, or failed, was of.
  String get _removed => _isMachine ? 'this key' : _nameInLine;

  bool get _isMachine => _row.member.kind == 'machine';

  /// What Settings calls the computer; null when it is not there.
  String? get _listedAs => widget.notifier.machines
      .where((m) => m.machineId == _row.member.machineId)
      .firstOrNull
      ?.displayName;

  /// Takes this key off the account's list, and nothing else: a computer leaves whole, its machine record
  /// too, from its row in Settings ▸ Computers (`remove_machine.dart`).
  Future<void> _remove() async {
    final confirmed = await confirmPhoneAction(
      context,
      title: _isMachine ? removeKeyTitle : 'Remove $_nameInLine?',
      message: _isMachine
          ? removeKeyMessage(_row.member.label, listed: _listedAs != null)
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
    final error = await widget.notifier.removeDevice(
      _row.member.pub,
      // With another key here the computer itself isn't going.
      machineId: _row.otherKey ? '' : _row.member.machineId,
    );
    if (!mounted) return;
    if (error == null) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _removing = false;
      _asked = removalAsked(error);
      _error = _asked ? null : 'Couldn’t remove $_removed. Try again.';
    });
    unawaited(_read());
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
    final isMachine = _isMachine;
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
                          : _row.removed
                          ? notLinked(_row.member.label)
                          : needsNewSignIn(_row.member.label),
                      style: tty.style(color: tty.yellow),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      _row.otherKey
                          ? removeOldKey
                          : _row.removed
                          ? scanOnItsPage(_row.member.label)
                          : heldBackReason(
                              _row.member.label,
                              _row,
                              listedAs: _listedAs,
                            ),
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
                  if (_row.pending || !_row.self) ...[
                    const SizedBox(height: 16),
                    SettingsGroup(
                      children: [
                        // It would not let one in that waits for its link. On a page opened without it, it would come up
                        // where Remove was.
                        if (widget.row.pending &&
                            !widget.row.waits &&
                            _row.pending &&
                            !_row.waits)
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
                                : isMachine
                                ? 'Remove this key'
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
