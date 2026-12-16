import 'dart:math' show min;
import 'dart:typed_data';

import 'package:xterm/src/core/buffer/cell_offset.dart';
import 'package:xterm/src/core/cell.dart';
import 'package:xterm/src/core/cursor.dart';
import 'package:xterm/src/utils/circular_buffer.dart';
import 'package:xterm/src/utils/unicode_v11.dart';

const _cellSize = 4;

const _cellForeground = 0;

const _cellBackground = 1;

const _cellAttributes = 2;

const _cellContent = 3;

class BufferLine with IndexedItem {
  BufferLine(
    this._length, {
    this.isWrapped = false,
  }) : _data = Uint32List(_calcCapacity(_length) * _cellSize);

  int _length;

  Uint32List _data;

  Uint32List get data => _data;

  var isWrapped = false;

  int get length => _length;

  /// Local text caches can reuse an unchanged line without rereading its cells.
  /// Color-only changes do not invalidate text; wrapping is tracked separately.
  int get textVersion => _textVersion;
  int _textVersion = 0;

  /// Changes whenever anything that affects how this line is drawn changes —
  /// text, colours or attributes. A renderer can reuse its drawing of the line
  /// while it holds. Writing a cell with the value it already has does not
  /// count: a TUI repainting its whole screen rewrites mostly identical cells,
  /// and treating those as changes would make every line new on every redraw.
  int get paintVersion => _paintVersion;
  int _paintVersion = 0;

  /// Store one cell's four words, noting in [paintVersion] if any differ.
  @pragma('vm:prefer-inline')
  void _store(
      int offset, int foreground, int background, int attrs, int content) {
    final data = _data;
    if (data[offset + _cellForeground] == foreground &&
        data[offset + _cellBackground] == background &&
        data[offset + _cellAttributes] == attrs &&
        data[offset + _cellContent] == content) {
      return;
    }
    data[offset + _cellForeground] = foreground;
    data[offset + _cellBackground] = background;
    data[offset + _cellAttributes] = attrs;
    data[offset + _cellContent] = content;
    _paintVersion++;
  }

  /// Store one word of a cell, noting in [paintVersion] if it differs.
  @pragma('vm:prefer-inline')
  void _storeWord(int index, int value) {
    if (_data[index] == value) return;
    _data[index] = value;
    _paintVersion++;
  }

  /// The OSC 8 target of each cell, parallel to [_data]. Allocated on the
  /// first linked cell written, so a line with no links costs nothing.
  List<String?>? _links;

  /// The OSC 8 hyperlink target of the cell at [index], or null.
  String? getHyperlink(int index) {
    final links = _links;
    return links == null || index >= links.length ? null : links[index];
  }

  @pragma('vm:prefer-inline')
  void _storeLink(int index, String? uri) {
    var links = _links;
    if (links == null) {
      if (uri == null) return;
      links = _links = List<String?>.filled(_data.length ~/ _cellSize, null);
    }
    if (links[index] == uri) return;
    links[index] = uri;
    _paintVersion++;
  }

  final _anchors = <CellAnchor>[];

  List<CellAnchor> get anchors => _anchors;

  int getForeground(int index) {
    return _data[index * _cellSize + _cellForeground];
  }

  int getBackground(int index) {
    return _data[index * _cellSize + _cellBackground];
  }

  int getAttributes(int index) {
    return _data[index * _cellSize + _cellAttributes];
  }

  int getContent(int index) {
    return _data[index * _cellSize + _cellContent];
  }

  int getCodePoint(int index) {
    return _data[index * _cellSize + _cellContent] & CellContent.codepointMask;
  }

  int getWidth(int index) {
    return _data[index * _cellSize + _cellContent] >> CellContent.widthShift;
  }

  void getCellData(int index, CellData cellData) {
    final offset = index * _cellSize;
    cellData.foreground = _data[offset + _cellForeground];
    cellData.background = _data[offset + _cellBackground];
    cellData.flags = _data[offset + _cellAttributes];
    cellData.content = _data[offset + _cellContent];
  }

  CellData createCellData(int index) {
    _textVersion++;
    final cellData = CellData.empty();
    _store(index * _cellSize, cellData.foreground, cellData.background,
        cellData.flags, cellData.content);
    _storeLink(index, null);
    return cellData;
  }

  void setForeground(int index, int value) {
    _storeWord(index * _cellSize + _cellForeground, value);
  }

  void setBackground(int index, int value) {
    _storeWord(index * _cellSize + _cellBackground, value);
  }

  void setAttributes(int index, int value) {
    _storeWord(index * _cellSize + _cellAttributes, value);
  }

  void setContent(int index, int value) {
    _textVersion++;
    _storeWord(index * _cellSize + _cellContent, value);
  }

  void setCodePoint(int index, int char) {
    final width = unicodeV11.wcwidth(char);
    setContent(index, char | (width << CellContent.widthShift));
  }

  void setCell(int index, int char, int witdh, CursorStyle style) {
    _textVersion++;
    _store(index * _cellSize, style.foreground, style.background, style.attrs,
        char | (witdh << CellContent.widthShift));
    _storeLink(index, style.hyperlink);
  }

  void setCellData(int index, CellData cellData) {
    _textVersion++;
    _store(index * _cellSize, cellData.foreground, cellData.background,
        cellData.flags, cellData.content);
    _storeLink(index, null);
  }

  void eraseCell(int index, CursorStyle style) {
    _textVersion++;
    _store(
        index * _cellSize, style.foreground, style.background, style.attrs, 0);
    _storeLink(index, null);
  }

  void resetCell(int index) {
    _textVersion++;
    _store(index * _cellSize, 0, 0, 0, 0);
    _storeLink(index, null);
  }

  /// Erase cells whose index satisfies [start] <= index < [end]. Erased cells
  /// are filled with [style].
  void eraseRange(int start, int end, CursorStyle style) {
    // reset cell one to the left if start is second cell of a wide char
    if (start > 0 && getWidth(start - 1) == 2) {
      eraseCell(start - 1, style);
    }

    // reset cell one to the right if end is second cell of a wide char
    if (end > 0 && end < _length && getWidth(end - 1) == 2) {
      eraseCell(end - 1, style);
    }

    end = min(end, _length);
    for (var i = start; i < end; i++) {
      eraseCell(i, style);
    }
  }

  /// Remove [count] cells starting at [start]. Cells that are empty after the
  /// removal are filled with [style].
  void removeCells(int start, int count, [CursorStyle? style]) {
    assert(start >= 0 && start < _length);
    assert(count >= 0 && start + count <= _length);

    style ??= CursorStyle.empty;

    if (count > 0) _paintVersion++;
    if (start + count < _length) {
      final moveStart = start * _cellSize;
      final moveEnd = (_length - count) * _cellSize;
      final moveOffset = count * _cellSize;
      for (var i = moveStart; i < moveEnd; i++) {
        _data[i] = _data[i + moveOffset];
      }
      final links = _links;
      if (links != null) {
        for (var i = start; i < _length - count; i++) {
          links[i] = links[i + count];
        }
      }
    }

    for (var i = _length - count; i < _length; i++) {
      eraseCell(i, style);
    }

    if (start > 0 && getWidth(start - 1) == 2) {
      eraseCell(start - 1, style);
    }

    // Update anchors, remove anchors that are inside the removed range.
    for (var i = 0; i < _anchors.length; i++) {
      final anchor = _anchors[i];
      if (anchor.x >= start) {
        if (anchor.x < start + count) {
          anchor.dispose();
        } else {
          anchor.reposition(anchor.x - count);
        }
      }
    }
  }

  /// Inserts [count] cells at [start]. New cells are initialized with [style].
  void insertCells(int start, int count, [CursorStyle? style]) {
    style ??= CursorStyle.empty;

    if (start > 0 && getWidth(start - 1) == 2) {
      eraseCell(start - 1, style);
    }

    if (count > 0) _paintVersion++;
    if (start + count < _length) {
      final moveStart = start * _cellSize;
      final moveEnd = (_length - count) * _cellSize;
      final moveOffset = count * _cellSize;
      for (var i = moveEnd - 1; i >= moveStart; i--) {
        _data[i + moveOffset] = _data[i];
      }
      final links = _links;
      if (links != null) {
        for (var i = _length - count - 1; i >= start; i--) {
          links[i + count] = links[i];
        }
      }
    }

    final end = min(start + count, _length);
    for (var i = start; i < end; i++) {
      eraseCell(i, style);
    }

    if (getWidth(_length - 1) == 2) {
      eraseCell(_length - 1, style);
    }

    // Update anchors, move anchors that are after the inserted range.
    for (var i = 0; i < _anchors.length; i++) {
      final anchor = _anchors[i];
      if (anchor.x >= start + count) {
        anchor.reposition(anchor.x + count);

        // Remove anchors that are now outside the buffer.
        if (anchor.x >= _length) {
          anchor.dispose();
        }
      }
    }
  }

  void resize(int length) {
    assert(length >= 0);

    if (length == _length) {
      return;
    }

    if (length > _length) {
      final newBufferSize = _calcCapacity(length) * _cellSize;

      if (newBufferSize > _data.length) {
        final newBuffer = Uint32List(newBufferSize);
        newBuffer.setRange(0, _data.length, _data);
        _data = newBuffer;
        final links = _links;
        if (links != null) {
          _links = List<String?>.filled(newBufferSize ~/ _cellSize, null)
            ..setRange(0, links.length, links);
        }
      }
    }

    _textVersion++;
    _paintVersion++;
    _length = length;

    for (var i = 0; i < _anchors.length; i++) {
      final anchor = _anchors[i];
      if (anchor.x > _length) {
        anchor.reposition(_length);
      }
    }
  }

  /// Returns the offset of the last cell that has content from the start of
  /// the line.
  int getTrimmedLength([int? cols]) {
    final maxCols = _data.length ~/ _cellSize;

    if (cols == null || cols > maxCols) {
      cols = maxCols;
    }

    if (cols <= 0) {
      return 0;
    }

    for (var i = cols - 1; i >= 0; i--) {
      var codePoint = getCodePoint(i);

      if (codePoint != 0) {
        // we are at the last cell in this line that has content.
        // the length of this line is the index of this cell + 1
        // the only exception is that if that last cell is wider
        // than 1 then we have to add the diff
        final lastCellWidth = getWidth(i);
        return i + lastCellWidth;
      }
    }
    return 0;
  }

  /// Copies [len] cells from [src] starting at [srcCol] to [dstCol] at this
  /// line.
  void copyFrom(BufferLine src, int srcCol, int dstCol, int len) {
    _textVersion++;
    _paintVersion++;
    resize(dstCol + len);

    // data.setRange(
    //   dstCol * _cellSize,
    //   (dstCol + len) * _cellSize,
    //   Uint32List.sublistView(src.data, srcCol * _cellSize, len * _cellSize),
    // );

    var srcOffset = srcCol * _cellSize;
    var dstOffset = dstCol * _cellSize;

    for (var i = 0; i < len * _cellSize; i++) {
      _data[dstOffset++] = src._data[srcOffset++];
    }
    for (var i = 0; i < len; i++) {
      _storeLink(dstCol + i, src.getHyperlink(srcCol + i));
    }
  }

  static int _calcCapacity(int length) {
    assert(length >= 0);

    var capacity = 64;

    if (length < 256) {
      while (capacity < length) {
        capacity *= 2;
      }
    } else {
      capacity = 256;
      while (capacity < length) {
        capacity += 32;
      }
    }

    return capacity;
  }

  String getText([int? from, int? to]) {
    if (from == null || from < 0) {
      from = 0;
    }

    if (to == null || to > _length) {
      to = _length;
    }

    // The second half of a wide character stores codePoint 0 by design (see writeChar in
    // buffer.dart, which recurses with codePoint 0 to fill the cell after a width-2 write) — it is
    // not blank, it is half of the character written into the cell before it.
    bool isWideContinuation(int i) => i > 0 && getWidth(i - 1) == 2;

    // Trailing blank cells — never written, or erased (both store codePoint 0) — must not become
    // trailing spaces, the same way a blank line must not copy as a run of padding. Only the gap
    // *before* the last real content on the line, below, becomes literal spaces.
    var end = to;
    while (end > from &&
        getCodePoint(end - 1) == 0 &&
        !isWideContinuation(end - 1)) {
      end--;
    }

    final builder = StringBuffer();
    for (var i = from; i < end; i++) {
      final codePoint = getCodePoint(i);
      if (codePoint == 0) {
        if (!isWideContinuation(i)) {
          // A gap left by cursor-forward/erase rather than a literal space byte — TUI output
          // (Claude Code, Codex, …) positions the cursor instead of printing spaces for
          // layout/indentation, so treating this as "nothing" glued adjacent words together and
          // ate leading indentation when the pane was copied.
          builder.writeCharCode(0x20);
        }
        continue;
      }
      final width = getWidth(i);
      if (i + width <= to) {
        builder.writeCharCode(codePoint);
      }
    }

    return builder.toString();
  }

  CellAnchor createAnchor(int offset) {
    final anchor = CellAnchor(offset, owner: this);
    _anchors.add(anchor);
    return anchor;
  }

  void dispose() {
    for (final anchor in _anchors) {
      anchor.dispose();
    }
  }

  @override
  String toString() {
    return getText();
  }
}

/// A handle to a cell in a [BufferLine] that can be used to track the location
/// of the cell. Anchors are guaranteed to be stable, retaining their relative
/// position to each other after mutations to the buffer.
class CellAnchor {
  CellAnchor(int offset, {BufferLine? owner})
      : _offset = offset,
        _owner = owner;

  int _offset;

  int get x {
    return _offset;
  }

  int get y {
    assert(attached);
    return _owner!.index;
  }

  CellOffset get offset {
    assert(attached);
    return CellOffset(_offset, _owner!.index);
  }

  BufferLine? _owner;

  BufferLine? get line => _owner;

  bool get attached => _owner?.attached ?? false;

  void reparent(BufferLine owner, int offset) {
    _owner?._anchors.remove(this);
    _owner = owner;
    _owner?._anchors.add(this);
    _offset = offset;
  }

  void reposition(int offset) {
    _offset = offset;
  }

  void dispose() {
    _owner?._anchors.remove(this);
    _owner = null;
  }

  @override
  String toString() {
    if (attached) {
      return 'CellAnchor($x, $y)';
    } else {
      return 'CellAnchor($x, detached)';
    }
  }
}
