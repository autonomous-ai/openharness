/// The account's automatic switch: its `switch_accounts` experiment, one choice for all the person's computers
/// (backend/src/routes/experimentalSettings.ts), read while the Accounts page is open. The phone's part of the Desktop's
/// `ExperimentalFeaturesStore`, for this one choice.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import 'account_lines.dart';

/// What GET and PATCH /api/experimental-settings answer. Throws where there is no answer.
typedef ExperimentsRead = Future<Map<String, dynamic>> Function();
typedef ExperimentsWrite = Future<Map<String, dynamic>> Function(
  String accountId,
  bool on,
);

class AutomaticSwitch extends ChangeNotifier {
  AutomaticSwitch({required this._read, required this._write});

  final ExperimentsRead _read;
  final ExperimentsWrite _write;

  static const _feature = 'switch_accounts';

  /// Whose choice it is: the account the last answer named. A write names it, and the server refuses another's.
  String? _accountId;
  bool _on = false, _offered = false, _loaded = false;
  int _revision = -1;

  /// A tap that is on its way, as it shows.
  bool? _asked;

  /// Why the last read or write was not kept; null when it was.
  String? error;

  /// The one read on its way, and whether another was asked for meanwhile.
  Future<void>? _reading;
  bool _owed = false;

  /// Counts the taps and sign-outs: an answer asked for before the last of them is older than what it left.
  int _epoch = 0;

  bool _isOpen = false, _disposed = false;

  /// Drawn once it has been read: where the server offers it, or where it is on, so that it can be turned off.
  bool get shown => _loaded && (_offered || _on);

  /// What the switch shows: a tap at once, until its answer says otherwise.
  bool get on => _asked ?? _on;
  bool get saving => _asked != null;

  /// The Accounts page came in front: it is read.
  void open() {
    _isOpen = true;
    unawaited(refresh());
  }

  /// The page is gone, or the app is in a pocket: nothing more is read for it.
  void close() => _isOpen = false;

  /// The account changed somewhere (`desk_changed`): read again while the page shows it.
  void changedElsewhere() {
    if (_isOpen) unawaited(refresh());
  }

  /// Reads it. One read at a time: one asked for meanwhile reads once more after it.
  Future<void> refresh() {
    if (_disposed) return Future.value();
    if (_reading case final reading?) {
      _owed = true;
      return reading;
    }
    return _reading = _readAll().whenComplete(() => _reading = null);
  }

  Future<void> _readAll() async {
    do {
      _owed = false;
      final epoch = _epoch;
      Map<String, dynamic>? answer;
      try {
        answer = await _read();
      } catch (_) {}
      if (_disposed) return;
      // A tap's answer is newer than a read that crossed it, and a sign-out leaves nothing of the account before.
      if (saving || epoch != _epoch) continue;
      final shownBefore = (shown, on, error);
      if (answer != null && _take(answer)) {
        error = null;
      } else if (_loaded) {
        error = kSwitchUnread;
      }
      // A read almost always finds nothing new, and the whole app listens: only one that changes what is shown redraws.
      if ((shown, on, error) != shownBefore) notifyListeners();
    } while (_owed && _isOpen);
  }

  /// Takes [answer], and says whether it could be read. An older revision than the one shown changes nothing.
  bool _take(Map<String, dynamic> answer) {
    final accountId = answer['accountId'],
        revision = answer['revision'],
        features = answer['features'],
        offered = answer['available'];
    if (accountId is! String ||
        accountId.isEmpty ||
        revision is! int ||
        features is! Map ||
        (features.containsKey(_feature) && features[_feature] is! bool)) {
      return false;
    }
    if (accountId != _accountId) {
      // Another account's: what was shown was not its.
      _accountId = accountId;
      _revision = -1;
    }
    if (revision < _revision) return true;
    _revision = revision;
    _on = features[_feature] == true;
    // A server that does not name it predates it.
    _offered =
        features.containsKey(_feature) &&
        (offered is! Map || offered[_feature] != false);
    _loaded = true;
    return true;
  }

  /// The person turned it [value]: shown at once, and turned back with the reason if it was not kept.
  Future<void> set(bool value) async {
    final accountId = _accountId;
    if (_disposed || !_loaded || saving || accountId == null) return;
    final epoch = ++_epoch;
    _asked = value;
    error = null;
    notifyListeners();
    Map<String, dynamic>? answer;
    try {
      answer = await _write(accountId, value);
    } catch (_) {}
    if (_disposed || epoch != _epoch) return;
    _asked = null;
    if (answer == null || !_take(answer)) error = kSwitchUnsaved;
    notifyListeners();
  }

  /// The person signed out: nothing of their account stays, and what it still answers is not taken.
  void reset() {
    _epoch++;
    _accountId = error = null;
    _asked = null;
    _on = _offered = _loaded = false;
    _revision = -1;
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
