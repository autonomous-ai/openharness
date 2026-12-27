/// Keeps a key the terminal answers itself behind the input typed before it (#6292).
///
/// A letter's key is left to the input method, and the letter comes back from the platform as a
/// value one round trip later. Return, and Backspace off Apple's platforms, are answered from
/// their key at once. On a busy app both keys reach the app before the letter's value does, so
/// the key went first: `fix` and Return arrived as `fi`, Return, `x`.
///
/// So each key left to the platform counts as input on its way ([leftToPlatform]) until its
/// text arrives ([arrived]); a key the terminal answers is held ([send]) while any input typed
/// before it is still on its way, and goes, in order, as soon as that input has arrived: before
/// the text of a letter typed after it, which the platform types later.
///
/// A key whose text never comes (a dead key, a word an input method keeps marked) must not hold
/// the terminal, and no clock may let a key pass a letter either: a clock runs out while a busy
/// app has not yet heard the values it is owed (#6321). So a held key also asks [whenTyped],
/// which answers once the platform has typed every key left to it so far: what it covers is then
/// no longer on its way. A later answer covers what an earlier one did. Nothing is dropped.
class KeyOrder {
  KeyOrder({required this.whenTyped});

  /// Calls back once the platform has typed every key left to it so far (CustomTextEdit.whenTyped).
  final void Function(void Function() typed) whenTyped;

  /// At most this many entries are kept; past it what is held goes.
  static const _maxEntries = 64;

  /// In typing order: input on its way, numbered, or a held key's send.
  final _entries = <_Entry>[];

  /// Keys left to the platform so far, numbering what is on its way.
  int _left = 0;

  /// Whether a question about what is on its way has not been answered yet.
  bool _asking = false;

  /// Counts [flush]es: an answer to a question asked before one has nothing left to end.
  int _flushes = 0;

  /// A key was left to the platform: its input is on its way.
  void leftToPlatform() {
    if (_entries.length >= _maxEntries) {
      flush();
      _entries.clear();
    }
    _entries.add(_Entry(null, ++_left));
  }

  /// The platform delivered the text of the oldest key on its way; the keys held behind it go.
  /// Text with nothing on its way (an input method's own) changes nothing.
  void arrived() {
    final index = _entries.indexWhere((entry) => entry.send == null);
    if (index < 0) return;
    _entries.removeAt(index);
    _sendReady();
  }

  /// Sends [send] now, or once the input typed before it has arrived.
  void send(void Function() send) {
    if (_entries.isEmpty) return send();
    if (_entries.length >= _maxEntries) {
      flush();
      _entries.clear();
      return send();
    }
    _entries.add(_Entry(send, _left));
    _ask();
  }

  /// Sends what is held, in order: for a key that must not wait (a stop, a paste), a terminal
  /// that is no longer this view's, or the view going away. What is on its way stays counted:
  /// its text still comes, and must not end the wait of a key held after this.
  void flush() {
    final held = [
      for (final entry in _entries)
        if (entry.send case final send?) send,
    ];
    _entries.removeWhere((entry) => entry.send != null);
    _asking = false;
    _flushes++;
    for (final send in held) {
      send();
    }
  }

  void _ask() {
    if (_asking) return;
    _asking = true;
    final upTo = _left;
    final flushes = _flushes;
    whenTyped(() {
      if (flushes != _flushes) return;
      _asking = false;
      _entries
          .removeWhere((entry) => entry.send == null && entry.number <= upTo);
      _sendReady();
      if (_entries.any((entry) => entry.send != null)) _ask();
    });
  }

  void _sendReady() {
    while (_entries.isNotEmpty && _entries.first.send != null) {
      _entries.removeAt(0).send!();
    }
  }
}

/// Input on its way (no [send]), numbered in the order its key was left, or a held key's [send].
class _Entry {
  _Entry(this.send, this.number);

  final void Function()? send;
  final int number;
}
