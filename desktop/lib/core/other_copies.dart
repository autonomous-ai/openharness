import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;

/// Another copy of this app open on this Mac: the same bundle identifier,
/// another process.
@immutable
class OpenCopy {
  const OpenCopy(this.bundle, this.pid);

  final String bundle;
  final int pid;

  /// From before the app was Tim: a `Harness.app`, wherever it is, or one the
  /// Trash renamed. Anything not called `Tim.app`.
  bool get legacy => p.posix.basename(bundle) != 'Tim.app';

  @override
  bool operator ==(Object other) =>
      other is OpenCopy && other.bundle == bundle && other.pid == pid;

  @override
  int get hashCode => Object.hash(bundle, pid);
}

/// The other copies of this app open on this Mac, kept current by macOS's
/// own word when one opens or quits: no poll.
///
/// Two copies each supervising the one daemon restart it under each other —
/// 39 restarts in 3.5 minutes with Tim and an old Harness open side by side,
/// and Tim opened beside an open Harness took it over and every agent's
/// terminal ended (#5407). One app owns the daemon and the tabs at a time:
/// while a copy from before Tim is open, Tim steps back (LegacyAppGate,
/// LocalCliDiscovery.spawnHeld) until it quits.
class OtherCopies extends ChangeNotifier {
  OtherCopies({required this._list, required this._quit});

  final Future<List<OpenCopy>> Function() _list;
  final Future<void> Function(String bundle) _quit;

  /// This Mac's, once [watchOtherCopies] has started it; null elsewhere and
  /// under test, where nothing steps back.
  static OtherCopies? current;

  List<OpenCopy> _open = const [];
  List<OpenCopy> get open => _open;

  bool get legacyOpen => _open.any((copy) => copy.legacy);

  /// Their processes: a daemon one of them is responsible for is theirs.
  Set<int> get pids => {for (final copy in _open) copy.pid};

  /// The whole list, as macOS reports it at each change.
  void update(List<OpenCopy> open) {
    if (listEquals(open, _open)) return;
    _open = List.unmodifiable(open);
    notifyListeners();
  }

  /// Asked afresh, for a step that must not act on a stale list.
  Future<void> refresh() async => update(await _list());

  /// Asks each copy from before Tim to quit, as its Quit menu item does: it
  /// may ask the person first, and it is never forced.
  Future<void> quitLegacy() async {
    for (final copy in _open.where((copy) => copy.legacy)) {
      await _quit(copy.bundle);
    }
  }

  /// Completes once no copy from before Tim is open.
  Future<void> legacyGone() {
    if (!legacyOpen) return Future.value();
    final gone = Completer<void>();
    void heard() {
      if (legacyOpen) return;
      removeListener(heard);
      gone.complete();
    }

    addListener(heard);
    return gone.future;
  }
}

const _channel = MethodChannel('harness/install_move');

/// The other copies open now, from AppKit's running applications
/// (macos/Runner/MoveToApplications.swift). macOS.
Future<List<OpenCopy>> listOtherCopies() async =>
    _copies(await _channel.invokeMethod<Object?>('othersOpen'));

List<OpenCopy> _copies(Object? answer) => [
  if (answer is List)
    for (final entry in answer)
      if (entry case {'bundle': final String bundle, 'pid': final int pid})
        OpenCopy(p.posix.normalize(bundle), pid),
];

/// Starts watching this Mac's other copies for the rest of the run and
/// makes it [OtherCopies.current]: macOS pushes the list over the channel
/// each time a copy opens or quits. Null off macOS.
Future<OtherCopies?> watchOtherCopies({required bool isMacOS}) async {
  if (!isMacOS) return null;
  final copies = OtherCopies(
    list: listOtherCopies,
    quit: (bundle) => _channel.invokeMethod<void>('quit', bundle),
  );
  _channel.setMethodCallHandler((call) async {
    if (call.method == 'othersOpen') copies.update(_copies(call.arguments));
  });
  await copies.refresh();
  return OtherCopies.current = copies;
}
