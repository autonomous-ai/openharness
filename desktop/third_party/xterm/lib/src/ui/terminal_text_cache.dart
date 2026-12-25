import 'dart:math' as math;
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';

import 'package:xterm/src/ui/terminal_text_style.dart';

/// The text every terminal in the app has laid out, once for all of them.
///
/// A piece of text is laid out once for each way it can look (see
/// [TerminalTextKey]) and then drawn by any pane. What a pane has on screen it
/// holds, and held text is never dropped: it is bounded by the screens
/// themselves. Text nobody holds is kept for the next time, up to
/// [minUnheldLimit] bytes or twice what is held, the longest unused going
/// first; it is disposed at once, not left to the garbage collector, which does
/// not see the memory behind a [Paragraph].
class TerminalTextCache {
  TerminalTextCache({this.minUnheldLimit = _defaultMinUnheldLimit});

  /// The one cache of the app.
  static final shared = TerminalTextCache();

  /// 64 MB: about 2300 lines of 80 characters, for text that comes back after
  /// its pane was hidden or cleared.
  static const _defaultMinUnheldLimit = 64 * 1024 * 1024;

  /// The bound, in estimated bytes, on text nobody holds while less than half
  /// of that is held.
  final int minUnheldLimit;

  final _texts = <TerminalTextKey, TerminalText>{};

  /// The text nobody holds, linked in the order it was let go.
  TerminalText? _oldest;
  TerminalText? _newest;

  /// The estimated bytes of the text nobody holds.
  @visibleForTesting
  int get unheldBytes => _unheldBytes;
  int _unheldBytes = 0;

  /// The estimated bytes of the text somebody holds, each text counted once.
  int _heldBytes = 0;

  /// The number of texts kept, held or not.
  @visibleForTesting
  int get length => _texts.length;

  /// The number of texts somebody holds, counted one by one.
  @visibleForTesting
  int get debugHeld => _texts.values.where((text) => text._holders > 0).length;

  /// How many texts were laid out: a count for tests. Debug builds only.
  int debugLayouts = 0;

  /// The text laid out for [key], held until [TerminalText.release], or null
  /// when it must be laid out and [add]ed.
  TerminalText? hold(TerminalTextKey key) {
    final text = _texts[key];
    if (text == null) return null;
    if (text._holders == 0) {
      _unlink(text);
      _heldBytes += text._bytes;
    }
    text._holders++;
    return text;
  }

  /// Keeps [paragraph] as the layout of [key], held until
  /// [TerminalText.release]. The cache disposes it, and copies [key], which the
  /// caller may [TerminalTextKey.set] again.
  TerminalText add(TerminalTextKey key, Paragraph paragraph) {
    assert(!_texts.containsKey(key));
    assert(() {
      debugLayouts++;
      return true;
    }());
    final kept = key._copy();
    final text = _texts[kept] = TerminalText._(this, kept, paragraph);
    _heldBytes += text._bytes;
    return text;
  }

  /// Forgets every text, for when the same text no longer gives the same
  /// layout: a font has loaded or gone. Text still on a screen is disposed once
  /// its last holder lets it go.
  void clear() {
    for (final text in _texts.values) {
      if (text._holders == 0) {
        text.paragraph.dispose();
      } else {
        text._forgotten = true;
      }
    }
    _texts.clear();
    _oldest = _newest = null;
    _heldBytes = _unheldBytes = 0;
  }

  final _resolvedIconFaces = <String>{};

  /// Notes that the icon face [family] draws its own glyphs. The first time,
  /// everything is forgotten: icons laid out before were drawn by another face.
  void iconFaceResolved(String family) {
    if (_resolvedIconFaces.add(family)) clear();
  }

  void _letGo(TerminalText text) {
    if (text._forgotten) {
      text.paragraph.dispose();
      return;
    }
    text._older = _newest;
    if (_newest == null) {
      _oldest = text;
    } else {
      _newest!._newer = text;
    }
    _newest = text;
    _heldBytes -= text._bytes;
    _unheldBytes += text._bytes;
    // Twice what is held may stay, so that two screens that alternate on every
    // pane both fit, also when the one not shown is the larger.
    final limit = math.max(minUnheldLimit, 2 * _heldBytes);
    while (_unheldBytes > limit) {
      final oldest = _oldest!;
      _unlink(oldest);
      _texts.remove(oldest._key);
      oldest.paragraph.dispose();
    }
  }

  void _unlink(TerminalText text) {
    final older = text._older, newer = text._newer;
    if (older == null) {
      _oldest = newer;
    } else {
      older._newer = newer;
    }
    if (newer == null) {
      _newest = older;
    } else {
      newer._older = older;
    }
    text._older = text._newer = null;
    _unheldBytes -= text._bytes;
  }
}

/// One laid-out piece of text in a [TerminalTextCache].
final class TerminalText {
  TerminalText._(this._cache, this._key, this.paragraph)
      : _bytes = 16 * 1024 + 160 * _key._length;

  final TerminalTextCache _cache;
  final TerminalTextKey _key;

  /// Valid while held.
  final Paragraph paragraph;

  int _holders = 1;

  /// Whether the cache was cleared while this was held.
  bool _forgotten = false;

  TerminalText? _older;
  TerminalText? _newer;

  /// An estimate, on the high side, of the memory behind [paragraph]. Resident
  /// memory grew by this much for each of 10,000 to 20,000 laid out and drawn
  /// (macOS, engine of Flutter 3.47.2): one cell 15.8 KB, and runs of 2, 10,
  /// 40, 100 and 200 characters 16.0, 16.9, 21.0, 31.1 and 46.6 KB.
  final int _bytes;

  /// Lets go of one hold; the caller draws it no more.
  void release() {
    assert(_holders > 0);
    if (--_holders == 0) _cache._letGo(this);
  }
}

/// The face a pane's text is laid out in: all of its [TerminalStyle], which has
/// no equality of its own, and its text scale.
final class TerminalTextFace {
  TerminalTextFace(this._style, this._textScaler)
      : hashCode = Object.hash(
          _style.fontSize,
          _style.height,
          _style.fontFamily,
          Object.hashAll(_style.fontFamilyFallback),
          _style.symbolFontFamily,
          _textScaler,
        );

  final TerminalStyle _style;
  final TextScaler _textScaler;

  @override
  final int hashCode;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is TerminalTextFace &&
          hashCode == other.hashCode &&
          _style.fontSize == other._style.fontSize &&
          _style.height == other._style.height &&
          _style.fontFamily == other._style.fontFamily &&
          listEquals(
            _style.fontFamilyFallback,
            other._style.fontFamilyFallback,
          ) &&
          _style.symbolFontFamily == other._style.symbolFontFamily &&
          _textScaler == other._textScaler;
}

/// Everything the layout and the look of a piece of text depend on.
///
/// A terminal asks for a text per cell it records, so it asks with one key,
/// [set] anew each time, rather than make one per cell.
final class TerminalTextKey {
  TerminalTextKey(this._face);

  final TerminalTextFace _face;
  double _fontSize = 0;
  int _color = 0;
  int _flags = 0;
  Object _text = 0;

  /// Makes this the key of [text]: the code point of one cell, or a run's text
  /// as a [String]. The two are laid out differently, so they are never equal.
  ///
  /// [fontSize] is the face's own, or the size an icon is fitted to its cell
  /// at; [color] the colour drawn, as ARGB, with inverse and faint already
  /// applied; [flags] the `CellFlags` that shape the text: bold, italic and
  /// underline.
  void set(double fontSize, int color, int flags, Object text) {
    _fontSize = fontSize;
    _color = color;
    _flags = flags;
    _text = text;
    // Without the font size, which hardly ever tells two texts apart.
    _hashCode = _mix(_mix(_mix(_face.hashCode, text.hashCode), color), flags);
  }

  TerminalTextKey _copy() =>
      TerminalTextKey(_face)..set(_fontSize, _color, _flags, _text);

  /// The number of characters.
  int get _length {
    final text = _text;
    return text is String ? text.length : 1;
  }

  static int _mix(int hash, int value) {
    hash = 0x1fffffff & (hash + value);
    hash = 0x1fffffff & (hash + ((0x0007ffff & hash) << 10));
    return hash ^ (hash >> 6);
  }

  int _hashCode = 0;

  @override
  int get hashCode => _hashCode;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is TerminalTextKey &&
          _hashCode == other._hashCode &&
          _color == other._color &&
          _flags == other._flags &&
          _fontSize == other._fontSize &&
          _text == other._text &&
          _face == other._face;
}
