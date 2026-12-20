/// One agent's stop at its account's usage limit, as the phone tells of it: the Desktop's rule (`_AccountStop` in
/// `desktop/lib/state/app_state.dart`). Kept once it is over, so that the same limit, told again by a service that
/// restarted or by the next turn that it refuses, rings nobody twice.
library;

class LimitStop {
  LimitStop(this.id, this.limit, {this.menuId});

  /// What a notice about it is known by, beside the questions' own ids.
  static String requestIdOf(String stop) => 'limit/$stop';
  String get requestId => requestIdOf(id);

  final String id;

  /// Whose limit it is, and when that ends, as it was last told.
  (String?, DateTime?) limit;

  /// Whether it has no answer yet.
  bool isOpen = true;

  /// Claude Code's own menu about it, by its request id. That is made of the menu's words, so it is the same one when the
  /// same limit refuses another turn.
  String? menuId;

  /// Whether this limit is over, so that a stop after it is news.
  bool isPast = false;

  /// Whether a turn has begun since, and the last one ended well. A turn that this limit refuses ends so as well, and its
  /// stop is told a moment later: only the next turn's start says that there was none.
  bool _hasTurn = false, _endedWell = false;

  void turnStarted() {
    isPast |= _endedWell;
    _hasTurn = true;
    _endedWell = false;
  }

  void turnEnded({required bool well}) => _endedWell = _hasTurn && well;

  /// Whether the menu [requestId] is about this limit.
  bool takesMenu(String requestId) => isOpen || !isPast && menuId == requestId;
}
