import 'dart:async';

import 'package:flutter/foundation.dart';

import '../core/relative_time.dart';
import 'account_devices.dart';
import 'app_state.dart';

/// What "Trust again" says when the list it would trust is another account's than the one signed in to.
const otherAccountMessage =
    'The device list now belongs to a different account than the one you signed in with. '
    'Sign in again to switch accounts.';

/// What a press that could not be saved says.
const deviceUnsavedMessage = 'Couldn’t save that. Try again.';

/// What a removal of [name] says when nobody answered it.
String removalAskedMessage(String name) =>
    'Asked to remove $name. Not confirmed yet.';

/// Asks the person one yes/no question: [title], [detail], and the confirming [action]. True only on
/// the confirming button.
typedef DeviceConfirm = Future<bool> Function(
  String title,
  String detail,
  String action,
);

/// The account's devices as the Machines picker lists them: every computer and app signed in to the
/// account. Signing in on one is what makes the others trust it (the device key log), so this is also
/// the one place to see a device that is not yours, and to take it out.
///
/// One per picker visit, read when it opens and again whenever the account's devices change
/// ([AppNotifier.devicesRevision]). Computers are matched to the machines they are by machine id;
/// phones, browsers and a signed-in computer with no machine record are rows of their own.
class MachineDevices extends ChangeNotifier {
  MachineDevices(this.app);

  final AppNotifier app;

  AccountDevices? devices;
  bool loaded = false;

  /// The last read failed. What the one before it said stays.
  bool unread = false;

  /// Bumped on every read that lands, so a row built from the last one knows it is stale.
  int stamp = 0;
  int _revision = -1;
  bool _started = false, _disposed = false, _again = false;

  /// The read under way, and the one after it when [load] was asked for meanwhile.
  Future<void>? _reading;

  /// Said to be the person's own, until the list read after says so.
  final _settled = <String>{};
  final Set<String> removing = {};
  bool removingUnused = false;
  String? error;

  /// The error is a state to review again (another account, a list that changed), not a failure: amber.
  bool errorIsNotice = false;

  /// The devices whose removal the error says is not confirmed yet, by key, with their names.
  Map<String, String> _asked = const {};

  /// The computer whose removal the error says failed, while it can't be opened: once it can, or is gone,
  /// that is no longer what the page is about.
  String? _shut;

  /// "Got it" was pressed on the baseline notice: hidden at once, whatever the write takes.
  bool baselineDone = false;

  void start() {
    if (_started || _disposed) return;
    _started = true;
    app.addListener(_appChanged);
    unawaited(load());
  }

  void _appChanged() {
    if (_shut case final shut? when app.stateOf(shut)?.needsLink != true) {
      _say(null);
      _changed();
    }
    if (app.devicesRevision != _revision) unawaited(load());
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  /// Ends once a read begun after it was asked for has.
  Future<void> load() {
    if (_reading case final reading?) {
      _again = true;
      return reading;
    }
    return _reading = _readAll();
  }

  Future<void> _readAll() async {
    do {
      _again = false;
      await _read();
    } while (_again);
    _reading = null;
  }

  Future<void> _read() async {
    _revision = app.devicesRevision;
    AccountDevices? next;
    final readable = app.accountDevicesReadable;
    try {
      if (readable) next = await app.loadDevices();
    } catch (_) {
      // Said on the page.
    }
    unread = readable && next == null;
    if (!unread) devices = next;
    if (_disposed) return;
    loaded = true;
    stamp++;
    _settled.clear();
    if (_asked.isNotEmpty && !unread) {
      _sayAsked({
        for (final MapEntry(key: pub, value: name) in _asked.entries)
          if (app.removalAsked(pub, devices)) pub: name,
      });
    }
    _changed();
  }

  AccountDevice? get self => devices?.self;

  /// The account's key for the machine [machineId], when it has one. This computer's is its own key, never
  /// another that holds its place on the list.
  AccountDevice? forMachine(String machineId) =>
      isThisComputer(machineId) ? self : _listedFor(machineId);

  /// This computer's own code, when [machineId] is this computer and its key is not on the list.
  String? ownCodeOf(String machineId) =>
      self == null && isThisComputer(machineId) ? devices?.ownCode : null;

  /// By its own daemon's word: the id it goes by, or the key it says holds its place. The account's list of
  /// machines counts only until the daemon is found.
  bool isThisComputer(String machineId) {
    final holder = devices?.conflict?.pub;
    if (holder != null && _listedFor(machineId)?.pub == holder) return true;
    if (app.ownDaemonMachineId case final own?) return own == machineId;
    return app.stateOf(machineId)?.isLocalMachine == true;
  }

  AccountDevice? _listedFor(String machineId) {
    if (machineId.isEmpty) return null;
    for (final d in devices?.devices ?? const <AccountDevice>[]) {
      if (d.isMachine && d.machineId == machineId) return d;
    }
    return null;
  }

  AccountDevice? byPub(String pub) {
    for (final d in devices?.devices ?? const <AccountDevice>[]) {
      if (d.pub == pub) return d;
    }
    return null;
  }

  /// Every device the picker lists as a row of its own, in the list's order (new first, then by
  /// activity): phones and browsers, and computers whose id is none of [machineIds] — signed in, but
  /// with no machine record. This device first when it is one of them.
  List<AccountDevice> rows(Set<String> machineIds) {
    final list = devices;
    if (list == null) return const [];
    bool own(AccountDevice d) =>
        !d.isMachine || !machineIds.contains(d.machineId);
    return [
      if (list.self case final self?
          when own(self) && !machineIds.any(isThisComputer))
        self,
      for (final d in list.listed())
        if (own(d)) d,
    ];
  }

  /// Until "It's mine" or Remove, and as long as it needs a new sign-in.
  bool isNew(AccountDevice d) =>
      app.waitsForLink(d) || (d.pending && !_settled.contains(d.pub));

  /// "It's mine" is offered on [d].
  bool canBeMine(AccountDevice d) =>
      !d.self && isNew(d) && !app.waitsForLink(d);

  /// The word that stands out in [d]'s row and on its page, right after its state.
  String? mark(AccountDevice? d) => d == null
      ? null
      : d.suspended
      ? 'Suspended'
      : isNew(d)
      ? 'New'
      : null;

  /// Its removal was asked for, and is not confirmed yet.
  bool removalAsked(AccountDevice d) => app.removalAsked(d.pub, devices);

  /// The same of the computer [machineId], also once its key is off a list that proves nothing.
  bool computerRemovalAsked(String machineId) =>
      switch (app.computersAsked[machineId]) {
        final pub? => app.removalAsked(pub, devices),
        null => false,
      };

  /// What the row under the device's name says: `App · active now`, `Computer · New · added 2 days ago`,
  /// and whether it is this one.
  String detail(AccountDevice d, {DateTime? now}) => [
    deviceDetailLine(
      d,
      now: now ?? DateTime.now(),
      asked: removalAsked(d),
      sameName: devices?.sharedNames.contains(d.label.trim()) ?? false,
      mark: mark(d),
    ),
    if (d.self) 'This device',
  ].join(' · ');

  List<AccountDevice> unused([DateTime? now]) =>
      devices?.unused(now ?? DateTime.now()) ?? const [];

  /// The "Already on your account" notice is up: the devices that were on the account before this one
  /// joined, which it never announced.
  bool get baselineShowing {
    final list = devices;
    return list != null &&
        !list.baselineSeen &&
        !baselineDone &&
        !app.baselineSeenLocally &&
        list.baseline.isNotEmpty;
  }

  Future<void> gotIt() async {
    baselineDone = true;
    _changed();
    await app.seeDeviceBaseline();
  }

  /// "It's mine" on a device that is new: it stops being announced. A suspension it shows is lifted.
  Future<void> mine(AccountDevice d) async {
    _settled.add(d.pub);
    _say(null);
    stamp++;
    _changed();
    if (await app.dismissNewDevice(d.pub, liftSuspension: d.suspended)) return;
    _settled.remove(d.pub);
    _say(deviceUnsavedMessage);
    stamp++;
    _changed();
  }

  void _say(String? message, {bool notice = false}) {
    error = message;
    errorIsNotice = notice;
    _asked = const {};
    _shut = null;
  }

  void _sayAsked(Map<String, String> asked) {
    _say(switch (asked.values.toList()) {
      [] => null,
      [final name] => removalAskedMessage(name),
      final names => removalAskedMessage('${names.length} of them'),
    }, notice: asked.isNotEmpty);
    _asked = asked;
  }

  void _sayFailed(String name, String machineId) {
    _say(removalFailedMessage(name));
    if (app.stateOf(machineId)?.needsLink == true) _shut = machineId;
  }

  /// Takes the key of [d] alone off the account, on every device. Null when done, else why not.
  Future<String?> remove(AccountDevice d) async {
    final name = d.label.trim().isEmpty ? 'this device' : d.label.trim();
    removing.add(d.pub);
    _say(null);
    _changed();
    String? failure;
    try {
      // The key alone: its computer, when it is one's, is not taken for removed.
      failure = await app.removeDevice(d.pub);
    } catch (_) {
      failure = 'UNREACHABLE';
    }
    removing.remove(d.pub);
    if (AppNotifier.removalStands(failure)) {
      _sayAsked({d.pub: name});
    } else if (failure != null) {
      _sayFailed(name, d.machineId);
    }
    _changed();
    return failure == null ? null : error;
  }

  /// A computer out of the account: takes its key off the list when it has one, then deletes the machine
  /// record [machineId]. Null when both are done, else why not. A sign-out that fails, or is not confirmed
  /// yet, stops before the record is touched. Either is said on the page ([error]), and so is a record that
  /// stays: its computer is then the removed one. The list is read anew each time: one that says nothing of
  /// the computer's key removes nothing, and never is this computer removed. [keyGone]: it was asked about
  /// the record a gone key left, so nothing goes while the list has a key of the computer.
  Future<String?> removeComputer({
    required String machineId,
    required String name,
    bool keyGone = false,
  }) async {
    _say(null);
    final account = app.accountGeneration;
    await load();
    // Another account's list: nothing is asked of it.
    if (app.accountGeneration != account) {
      _sayFailed(name, machineId);
      _changed();
      return error;
    }
    final list = devices;
    if (list == null || unread || list.neverRead) {
      return 'Couldn’t read your devices. Nothing was removed.';
    }
    if (isThisComputer(machineId) || list.self?.machineId == machineId) {
      return '$name is this computer. Nothing was removed.';
    }
    final device = forMachine(machineId);
    if (device != null && keyGone) {
      return '$name is on your account. Nothing was removed.';
    }
    // Its key is off a list that proves nothing: the record waits for one that does.
    if (device == null) {
      final asked = app.computersAsked[machineId];
      if (asked != null &&
          (app.removalUnderWay(asked) || app.removalAsked(asked, list))) {
        _sayAsked({asked: name});
        _changed();
        return null;
      }
      if (list.frozenReason != null) {
        return 'Your device list needs a review. Nothing was removed.';
      }
      // Removed from another page meanwhile, key and record.
      if (app.stateOf(machineId) == null) return null;
    }
    if (device != null) {
      removing.add(device.pub);
      _changed();
      String? failure;
      try {
        failure = await app.removeDevice(device.pub, machineId: machineId);
      } catch (_) {
        failure = 'UNREACHABLE';
      }
      removing.remove(device.pub);
      _changed();
      if (AppNotifier.removalStands(failure)) {
        _sayAsked({device.pub: name});
        _changed();
        return null;
      }
      if (failure != null) {
        _sayFailed(name, machineId);
        _changed();
        return error;
      }
    }
    // A record gone meanwhile is what was asked for, but not one of another account's.
    final same = app.accountGeneration == account;
    if (same && app.stateOf(machineId) == null) return null;
    if (!same || await app.deleteMachine(machineId) != null) {
      if (device != null && app.accountGeneration == account) {
        app.computerRemovedHere(machineId);
      }
      _sayFailed(name, machineId);
    }
    _changed();
    return error;
  }

  /// Signs out every app unused for 90 days, after [confirm], up to the first one nobody answers for.
  Future<void> removeUnused(DeviceConfirm confirm) async {
    final list = unused();
    if (list.isEmpty || removingUnused) return;
    final account = app.accountGeneration;
    final confirmed = await confirm(
      'Remove ${list.length} unused app${list.length == 1 ? '' : 's'}?',
      [
        for (final d in list)
          '${d.label.isEmpty ? 'Unnamed app' : d.label} — last active ${relativeAgo(d.lastSeen!, DateTime.now())}',
      ].join('\n'),
      'Remove',
    );
    if (!confirmed || _disposed || app.accountGeneration != account) return;
    removingUnused = true;
    _say(null);
    _changed();
    final failed = <String>[];
    final asked = <String, String>{};
    for (final d in list) {
      String? failure;
      try {
        failure = await app.removeDevice(d.pub, machineId: d.machineId);
      } catch (_) {
        failure = 'UNREACHABLE';
      }
      // The rest is another account's list by now.
      if (app.accountGeneration != account) {
        removingUnused = false;
        _changed();
        return;
      }
      final name = d.label.isEmpty ? 'an app' : d.label;
      if (AppNotifier.removalStands(failure)) {
        asked[d.pub] = name;
      } else if (failure != null) {
        failed.add(name);
      }
      // The backend does not answer: the rest would each wait as long.
      if (failure == AppNotifier.removalUnconfirmed) break;
    }
    removingUnused = false;
    app.removalsStillAsked(asked.keys);
    if (failed.isNotEmpty) {
      _say('Couldn’t remove ${failed.join(', ')}. Try again.');
    } else if (asked.isNotEmpty) {
      _sayAsked(asked);
    }
    _changed();
    if (asked.isEmpty) return;
    // Read to where the others left it: a read from before made that a change since.
    await load();
    if (app.accountGeneration != account) return;
    app.removalsStillAsked(asked.keys);
    // Unless it says something else by now.
    if (error == null ||
        _asked.isNotEmpty && _asked.keys.every(asked.containsKey)) {
      asked.removeWhere((pub, _) => !app.removalAsked(pub, devices));
      _sayAsked(asked);
    }
    _changed();
  }

  /// Trusts the device list the account serves again, after the person reviews what it changes — the
  /// one way out of a frozen list.
  Future<void> trustAgain(DeviceConfirm confirm) async {
    final preview = await app.rebaselineDevices(confirm: false);
    if (_disposed) return;
    if (preview == null) {
      _say('Couldn’t read a valid device list. Try again later.');
      _changed();
      return;
    }
    if (preview.otherAccount) {
      _say(otherAccountMessage, notice: true);
      _changed();
      return;
    }
    final lines = [
      for (final name in preview.added) '+ $name',
      for (final name in preview.removed) '− $name',
    ];
    final confirmed = await confirm(
      'Trust this device list again?',
      lines.isEmpty
          ? 'It changes no device. Continue only if you expected this.'
          : 'Only if every device added below is yours:\n\n${lines.join('\n')}',
      'Trust again',
    );
    if (!confirmed || _disposed) return;
    final done = await app.rebaselineDevices(confirm: true, head: preview.head);
    if (_disposed) return;
    if (done == null) {
      _say('Couldn’t trust the device list again. Try again later.');
    } else if (done.otherAccount) {
      _say(otherAccountMessage, notice: true);
    } else if (!done.logChanged) {
      _say(null);
    } else {
      // What was reviewed is no longer what the account serves: nothing was trusted. Show it again.
      _say(
        'The device list changed while you were reviewing it. Review it again.',
        notice: true,
      );
      _changed();
      await trustAgain(confirm);
      return;
    }
    _changed();
  }

  @override
  void dispose() {
    _disposed = true;
    if (_started) app.removeListener(_appChanged);
    super.dispose();
  }
}
