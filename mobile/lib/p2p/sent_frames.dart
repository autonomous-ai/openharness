import 'dart:collection';
import 'dart:typed_data';

/// What went out on the live link and is not known to have arrived: sent again on the next one when the link is
/// moved (#6191).
///
/// The platform's `bufferedAmount` counts only what has not left the phone, so a probe tells instead
/// (`link_probe.dart`): the channel is ordered, and its echo says that everything sent before it arrived. No other
/// answer does: the machine sends whole screens for reasons of its own.
class SentFrames {
  SentFrames({required this.now});

  static const maxFrames = 1024;
  static const maxBytes = 1536 * 1024;

  /// A link that brings nothing for this long has been left for the relay by then (`link_probe.dart`).
  static const maxAge = Duration(seconds: 15);

  final DateTime Function() now;

  /// A probe is due after this much: a photo's pieces are then known to have arrived as they do, and at a move no
  /// more goes twice than what arrived within the last round trip.
  static const askEvery = 64 * 1024;

  final _frames =
      ListQueue<({int number, String streamId, Object data, DateTime at})>();

  /// For each probe on its way, oldest first: how many frames had gone out before it.
  final _probes = ListQueue<int>();
  int _count = 0;
  int _bytes = 0;
  int _unaskedBytes = 0;
  int _leftOut = 0;
  int _lastLeftOut = -1;

  /// [data] went out for [streamId]: a sealed `String` or a sealed `Uint8List`, kept as it is.
  void add(String streamId, Object data) {
    _frames.add((number: _count++, streamId: streamId, data: data, at: now()));
    _bytes += _sizeOf(data);
    _unaskedBytes += _sizeOf(data);
    while (_frames.length > maxFrames || _bytes > maxBytes) {
      _lastLeftOut = _frames.first.number;
      _dropFirst();
      _leftOut++;
    }
    _dropOld();
  }

  /// Something went out that no probe on its way asks after.
  bool get unasked =>
      _frames.isNotEmpty &&
      (_probes.isEmpty || _frames.last.number >= _probes.last);

  bool get probeDue => _unaskedBytes >= askEvery;

  void probed() {
    _probes.add(_count);
    _unaskedBytes = 0;
  }

  /// [streamId] left the link by itself: what it sends goes another way now, and an old key must not come after it.
  void forget(String streamId) {
    _frames.removeWhere((frame) {
      if (frame.streamId != streamId) return false;
      _bytes -= _sizeOf(frame.data);
      return true;
    });
  }

  /// A probe came back. One that nobody sent says nothing.
  void answered() {
    if (_probes.isEmpty) return;
    final before = _probes.removeFirst();
    while (_frames.isNotEmpty && _frames.first.number < before) {
      _dropFirst();
    }
    if (_lastLeftOut < before) _leftOut = 0;
  }

  /// What to send again, in its order, and how many the bounds left out. Empty after.
  ({List<({String streamId, Object data})> again, int leftOut}) take() {
    _dropOld();
    final taken = (
      again: [
        for (final frame in _frames)
          (streamId: frame.streamId, data: frame.data),
      ],
      leftOut: _leftOut,
    );
    clear();
    return taken;
  }

  void clear() {
    _frames.clear();
    _probes.clear();
    _bytes = _unaskedBytes = _leftOut = 0;
  }

  void _dropOld() {
    final oldest = now().subtract(maxAge);
    while (_frames.isNotEmpty && _frames.first.at.isBefore(oldest)) {
      _dropFirst();
    }
  }

  void _dropFirst() => _bytes -= _sizeOf(_frames.removeFirst().data);

  /// Sealed text is base64 in JSON: one byte a character.
  static int _sizeOf(Object data) =>
      data is Uint8List ? data.length : (data as String).length;
}
