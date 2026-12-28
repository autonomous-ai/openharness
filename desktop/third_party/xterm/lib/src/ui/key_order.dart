import 'dart:async';

/// Keeps a key the terminal answers itself behind the input typed before it (#6292).
///
/// A letter's key is left to the input method, and the letter comes back from the platform as a
/// value one round trip later. Return, and Backspace off Apple's platforms, are answered from
/// their key at once. On a busy app both keys reach the app before the letter's value does, so
/// the key went first: `fix` and Return arrived as `fi`, Return, `x`.
///
/// So each key left to the platform counts as input on its way ([leftToPlatform]) until its
/// value arrives ([arrived]); a key the terminal answers is held ([send]) while any input typed
/// before it is still on its way, and goes, in order, as soon as that input has arrived. With
/// nothing on its way, as on an idle app, it goes at once.
///
/// The longest wait is [maxWait] from the press: a key whose value never comes (a dead key waiting
/// for its letter, an input method that eats a key) must not hold the terminal. Input on its way
/// is forgotten [maxWait] after it was left to the platform, and a key is only held for input
/// typed before it; a value that arrives later still goes, after it, as it did before this.
/// Nothing is dropped.
class KeyOrder {
  KeyOrder({this.maxWait = defaultMaxWait});

  /// A value comes one platform round trip after its key, well under a frame even when the app is
  /// busy, since it waits in the same queue as the key it follows. 100 ms is far above that and
  /// still under the delay at which a key's echo starts to feel late.
  static const defaultMaxWait = Duration(milliseconds: 100);

  /// At most this many entries are kept; past it what is held goes.
  static const _maxEntries = 64;

  final Duration maxWait;

  /// In typing order: input on its way, with the timer that forgets it, or a held key's send.
  final _entries = <_Entry>[];

  /// Whether input typed so far is still on its way, so a key would be held.
  bool get waiting => _entries.isNotEmpty;

  /// A key was left to the platform: its input is on its way.
  void leftToPlatform() {
    if (_entries.length >= _maxEntries) flush();
    final entry = _Entry(null);
    entry.expiry = Timer(maxWait, () => _forget(entry));
    _entries.add(entry);
  }

  /// The platform delivered the input of the oldest key on its way; the keys held behind it go.
  /// A value with nothing on its way (an input method's own) changes nothing.
  void arrived() {
    final index = _entries.indexWhere((entry) => entry.send == null);
    if (index < 0) return;
    _entries.removeAt(index).expiry?.cancel();
    _sendReady();
  }

  /// Sends [send] now, or after the input typed before it has arrived.
  void send(void Function() send) {
    if (_entries.isEmpty) return send();
    if (_entries.length >= _maxEntries) {
      flush();
      return send();
    }
    _entries.add(_Entry(send));
  }

  /// Sends what is held, in order, and forgets what is on its way: for a key that must not wait
  /// (a stop, a paste), a terminal that is no longer this view's, or the view going away.
  void flush() {
    final held = [
      for (final entry in _entries)
        if (entry.send case final send?) send,
    ];
    for (final entry in _entries) {
      entry.expiry?.cancel();
    }
    _entries.clear();
    for (final send in held) {
      send();
    }
  }

  void _forget(_Entry entry) {
    if (!_entries.remove(entry)) return;
    _sendReady();
  }

  void _sendReady() {
    while (_entries.isNotEmpty && _entries.first.send != null) {
      _entries.removeAt(0).send!();
    }
  }
}

/// Input on its way (no [send]), with the timer that forgets it, or a held key's [send].
class _Entry {
  _Entry(this.send);

  final void Function()? send;
  Timer? expiry;
}
