import 'dart:async';

import '../sharing/shared_window.dart';
import 'terminal_pane.dart';

/// The windows of the panes showing another account's agents (#5592): one a pane, and no more
/// than [max] at once, each a connection of its own to one of the account's computers. The pane
/// shown longest ago gives its window up first, and opens it again when it is shown.
///
/// It holds the windows only: what a window's status does to its pane's terminal is the app's.
class SharedAgents {
  SharedAgents({required this.max, required this.letGo, required this.onGone});

  final int max;

  /// Lets [TerminalPane] go to make room for another's window: its session ends. Its window is
  /// out of [of] by then, and closes once this is done, so a last frame can still leave on it.
  final Future<void> Function(TerminalPane pane) letGo;

  /// [pane]'s window went (made room, closed, ended with its share, or the account leaving): told
  /// at once, before anything waits, and out of [of] by then, so what the window carried can be
  /// let go of before a frame more lands.
  final void Function(TerminalPane pane) onGone;

  /// Shown longest ago first.
  final _windows = <TerminalPane, SharedWindow>{};

  /// Panes whose share went from the account's shares, and the line each says.
  final _ended = <TerminalPane, String>{};

  bool _paused = false;

  SharedWindow? of(TerminalPane pane) => _windows[pane];

  Iterable<TerminalPane> get panes => _windows.keys;

  SharedWindowStatus? statusOf(TerminalPane pane) =>
      _ended.containsKey(pane) ? SharedWindowStatus.ended : of(pane)?.status;

  String? endedTextOf(TerminalPane pane) => _ended[pane] ?? of(pane)?.endedText;

  /// [window] carries [pane], which holds none, from now on, as the pane shown last; the panes
  /// shown longest ago past [max] give theirs up first. Opens it, or, in a pocket, leaves it for
  /// [resume].
  ///
  /// ⚠️ **Held at once, before anything waits:** a second attach of the same pane finds it here
  /// ([of]) and opens no second window.
  Future<void> add(TerminalPane pane, SharedWindow window) async {
    _ended.remove(pane);
    _windows[pane] = window;
    if (_paused) window.pause();
    while (_windows.length > max) {
      final oldest = _windows.keys.first;
      final leaving = _remove(oldest)!;
      await letGo(oldest);
      await leaving.close();
    }
    if (identical(_windows[pane], window)) await window.open();
  }

  /// [pane] is on screen: the last to give its window up.
  void shown(TerminalPane pane) {
    final window = _windows.remove(pane);
    if (window != null) _windows[pane] = window;
  }

  /// [pane] is gone, or its terminal is: its window closes.
  Future<void> close(TerminalPane pane) async {
    _ended.remove(pane);
    await _remove(pane)?.close();
  }

  /// [pane]'s share is no longer the account's: its window closes, and it says [text].
  Future<void> end(TerminalPane pane, String text) async {
    _ended[pane] = text;
    await _remove(pane)?.close();
  }

  /// [pane]'s window out of [of], and [onGone] told.
  SharedWindow? _remove(TerminalPane pane) {
    final window = _windows.remove(pane);
    if (window != null) onGone(pane);
    return window;
  }

  void pause() {
    _paused = true;
    for (final window in _windows.values) {
      window.pause();
    }
  }

  void resume() {
    _paused = false;
    for (final window in _windows.values.toList()) {
      window.resume();
    }
  }

  /// The account's computers changed: a window none could carry looks again.
  void computersChanged() {
    for (final window in _windows.values.toList()) {
      window.computersChanged();
    }
  }

  /// [machineId] is trusted here no more: a window it carries goes on to another computer.
  void computerGone(String machineId) {
    for (final window in _windows.values.toList()) {
      window.computerGone(machineId);
    }
  }

  /// Every window closes: the account is leaving.
  Future<void> closeAll() async {
    _ended.clear();
    final all = [for (final pane in _windows.keys.toList()) _remove(pane)!];
    for (final window in all) {
      await window.close();
    }
  }
}
