import 'package:xterm/src/core/color.dart';
import 'package:xterm/src/core/mouse/mode.dart';
import 'package:xterm/src/core/escape/handler.dart';
import 'package:xterm/src/utils/ascii.dart';
import 'package:xterm/src/utils/byte_consumer.dart';
import 'package:xterm/src/utils/char_code.dart';
import 'package:xterm/src/utils/lookup_table.dart';

/// [EscapeParser] translates control characters and escape sequences into
/// function calls that the terminal can handle.
///
/// Design goals:
///  * Zero object allocation during processing.
///  * No internal state. Same input will always produce same output.
class EscapeParser {
  final EscapeHandler handler;

  EscapeParser(this.handler);

  final _queue = ByteConsumer();

  /// Start of sequence or character being processed. Useful for debugging.
  var tokenBegin = 0;

  /// End of sequence or character being processed. Useful for debugging.
  int get tokenEnd => _queue.totalConsumed;

  /// AUTONOMOUS PATCH (#5817): whether REP may repeat the last character
  /// printed. As in tmux 3.7, it is forgotten at every control character and
  /// after every sequence tmux knows, REP included, so REP repeats only what
  /// was printed just before it.
  var _canRepeat = false;

  void write(String chunk) {
    _queue.unrefConsumedBlocks();
    _queue.add(chunk);
    _process();
  }

  void _process() {
    // A CSI or string the last write ended inside goes on from where it
    // stopped.
    if (_csi.open) {
      _readCsi();
    } else if (_string != 0) {
      _readString();
    }

    while (_queue.isNotEmpty) {
      tokenBegin = _queue.totalConsumed;
      final char = _queue.consume();

      if (char == Ascii.ESC) {
        final processed = _processEscape();
        if (!processed) {
          _queue.rollback(tokenEnd - tokenBegin);
          return;
        }
      } else {
        _processChar(char);
      }
    }
  }

  void _processChar(int char) {
    if (char > _sbcHandlers.maxIndex) {
      // A control character past the table is drawn, but is no character
      // tmux would repeat.
      _canRepeat = char >= Ascii.space;
      handler.writeChar(char);
      return;
    }

    _canRepeat = false;
    final sbcHandler = _sbcHandlers[char];
    if (sbcHandler == null) {
      handler.unkownEscape(char);
      return;
    }

    sbcHandler();
  }

  /// Processes a sequence of characters that starts with an escape character.
  /// Returns [true] if the sequence was processed, [false] if it was not.
  bool _processEscape() {
    if (_queue.isEmpty) return false;

    final escapeChar = _queue.consume();
    final escapeHandler = _escHandlers[escapeChar];

    if (escapeHandler == null) {
      // A lone ST, and RIS where this copy does not run it, are sequences
      // tmux knows.
      if (escapeChar == Ascii.backslash || escapeChar == Ascii.c) {
        _canRepeat = false;
      }
      handler.unkownEscape(escapeChar);
      return true;
    }

    // A CSI or a charset is known to tmux only at its end, and forgets there.
    if (escapeChar != Ascii.openBracket &&
        escapeChar != Ascii.openParentheses &&
        escapeChar != Ascii.closeParentheses) {
      _canRepeat = false;
    }
    return escapeHandler();
  }

  late final _sbcHandlers = FastLookupTable<_SbcHandler>({
    0x07: handler.bell,
    0x08: handler.backspaceReturn,
    0x09: handler.tab,
    0x0a: handler.lineFeed,
    0x0b: handler.lineFeed,
    0x0c: handler.lineFeed,
    0x0d: handler.carriageReturn,
    0x0e: handler.shiftOut,
    0x0f: handler.shiftIn,
  });

  late final _escHandlers = FastLookupTable<_EscHandler>({
    '['.charCode: _escHandleCSI,
    ']'.charCode: _escHandleOSC,
    '7'.charCode: _escHandleSaveCursor,
    '8'.charCode: _escHandleRestoreCursor,
    'D'.charCode: _escHandleIndex,
    'E'.charCode: _escHandleNextLine,
    'H'.charCode: _escHandleTabSet,
    'M'.charCode: _escHandleReverseIndex,
    'P'.charCode: _escHandleDcs, // DCS (incl. Sixel, tmux passthrough)
    '_'.charCode: _escHandleStringSequence, // APC
    '^'.charCode: _escHandleStringSequence, // PM
    'X'.charCode: _escHandleStringSequence, // SOS
    'c'.charCode: _escHandleFullReset,
    // '#'.charCode: _unsupportedHandler,
    '('.charCode: _escHandleDesignateCharset0, //  SCS - G0
    ')'.charCode: _escHandleDesignateCharset1, //  SCS - G1
    // '*'.charCode: _voidHandler(1), // TODO: G2 (vt220)
    // '+'.charCode: _voidHandler(1), // TODO: G3 (vt220)
    '>'.charCode: _escHandleResetAppKeypadMode, // TODO: Normal Keypad
    '='.charCode: _escHandleSetAppKeypadMode, // TODO: Application Keypad
  });

  /// `ESC P` DCS, and its siblings `ESC _` APC, `ESC ^` PM, `ESC X` SOS.
  ///
  /// We render none of them, but they still have to be SWALLOWED. Each carries a
  /// body that runs until String Terminator, and leaving that body to the normal
  /// parser puts it on screen as text.
  ///
  /// tmux wraps passthrough exactly this way — `ESC P tmux; <body> ESC \` — so a
  /// program asking the outer terminal for its background colour from inside tmux
  /// used to paint `tmux;]11;?` into the pane: `ESC P` was an unknown escape, then
  /// `tmux;` printed, then the body's doubled `ESC ESC` was eaten as another
  /// unknown escape, then `]11;?` printed too.
  ///
  /// One thing in them is for us: a request to copy (OSC 52) that a program
  /// wrapped for tmux, as Codex sends it. See [_readWrapped].
  bool _escHandleStringSequence() {
    _string = Ascii.P;
    _stringEsc = false;
    _wrapped = -1;
    _readString();
    return true;
  }

  bool _escHandleDcs() {
    _string = Ascii.P;
    _stringEsc = false;
    _wrapped = 0;
    _readString();
    return true;
  }

  /// The string sequence being read: `]` for an OSC, `P` for a DCS, APC, PM
  /// or SOS, 0 for none.
  var _string = 0;

  /// How much of [_wrappedCopy] the DCS being read has begun with, all of it
  /// while its copy request is read, one more once that has ended, and -1 for
  /// a string that is no copy request.
  var _wrapped = -1;

  /// Whether the string's last byte read was an ESC, which may begin its ST.
  var _stringEsc = false;

  /// Reads the string sequence [_string] began up to its end. A write that
  /// ends first leaves it open, and the next write goes on from there: each
  /// write costs only its own bytes. A DCS, APC, PM or SOS keeps nothing, as
  /// none is drawn, but for a wrapped copy request; that and an OSC keep at
  /// most [_oscMaxBytes].
  ///
  /// Only `ESC \` (ST) ends a DCS, APC, PM or SOS: tmux DOUBLES every ESC
  /// inside its body, so stopping at the first one would hand the rest back to
  /// the text path. BEL does not end it either, because an inner OSC's own BEL
  /// sits in the middle of that body. An OSC ends at BEL or at any ESC, and is
  /// run whole only at BEL or ST.
  void _readString() {
    final isOsc = _string == Ascii.closeBracket;

    while (_queue.isNotEmpty) {
      final char = _queue.consume();

      if (_stringEsc) {
        _stringEsc = false;
        if (isOsc) {
          if (char == Ascii.backslash) _osc.add(_oscParam.toString());
          return _endString();
        }
        if (char == Ascii.backslash) return _endString();
        // A doubled ESC is one ESC of the wrapped text; any other is none.
        if (char != Ascii.ESC) {
          _wrapped = -1;
        } else if (_wrapped >= 0) {
          _readWrapped(char);
        }
        continue;
      }

      if (char == Ascii.ESC) {
        _stringEsc = true;
        continue;
      }

      if (!isOsc) {
        if (_wrapped >= 0) _readWrapped(char);
        continue;
      }

      if (char == Ascii.BEL) {
        _osc.add(_oscParam.toString());
        return _endString();
      }
      _keepOsc(char);
    }
  }

  /// Adds [char] to the OSC being read.
  void _keepOsc(int char) {
    // Counted as tmux counts them, in UTF-8 bytes; past the limit nothing
    // more is kept, and the OSC is dropped at its end.
    _oscBytes += char < 0x80
        ? 1
        : char < 0x800
            ? 2
            : char < 0x10000
                ? 3
                : 4;
    if (_oscBytes > _oscMaxBytes) return;

    if (char == Ascii.semicolon) {
      _osc.add(_oscParam.toString());
      _oscParam.clear();
    } else {
      _oscParam.writeCharCode(char);
    }
  }

  /// Reads [char] of a DCS, its ESC no longer doubled: a copy request wrapped
  /// for tmux is `tmux;`, the OSC 52 up to its BEL or ST, and nothing more.
  void _readWrapped(int char) {
    if (_wrapped < _wrappedCopy.length) {
      if (char != _wrappedCopy.codeUnitAt(_wrapped)) {
        _wrapped = -1;
      } else if (++_wrapped == _wrappedCopy.length) {
        _osc
          ..clear()
          ..add('52');
        _oscParam.clear();
        _oscBytes = '52;'.length;
        _wrappedEsc = false;
      }
      return;
    }
    final ends = _wrappedEsc ? char == Ascii.backslash : char == Ascii.BEL;
    if (_wrapped > _wrappedCopy.length || (_wrappedEsc && !ends)) {
      _wrapped = -1;
    } else if (ends) {
      _osc.add(_oscParam.toString());
      _wrapped++;
    } else if (char == Ascii.ESC) {
      _wrappedEsc = true;
    } else {
      _keepOsc(char);
    }
  }

  /// Whether the wrapped request's last character read was an ESC, which only
  /// its ST has.
  var _wrappedEsc = false;

  void _endString() {
    final isOsc = _string == Ascii.closeBracket;
    _string = 0;
    if (_oscBytes > _oscMaxBytes) return;
    if (isOsc) {
      _runOsc();
    } else if (_wrapped > _wrappedCopy.length) {
      handler.unknownOSC(_osc[0], _osc.sublist(1), wrapped: true);
    }
  }

  /// `ESC 7` Save Cursor (DECSC)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_a7/
  bool _escHandleSaveCursor() {
    handler.saveCursor();
    return true;
  }

  /// `ESC 8` Restore Cursor (DECRC)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_a8/
  bool _escHandleRestoreCursor() {
    handler.restoreCursor();
    return true;
  }

  /// `ESC D` Index (IND)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_cd/
  bool _escHandleIndex() {
    handler.index();
    return true;
  }

  /// `ESC E` Next Line (NEL)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_ce/
  bool _escHandleNextLine() {
    handler.nextLine();
    return true;
  }

  /// `ESC H` Horizontal Tab Set (HTS)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_ch/
  bool _escHandleTabSet() {
    handler.setTapStop();
    return true;
  }

  /// `ESC c` Full Reset (RIS) — only the part a leaked OSC 8 needs: an open
  /// hyperlink ends, so a link whose close never arrived stops at `reset`.
  /// The rest of a full reset remains unsupported, as before.
  bool _escHandleFullReset() {
    handler.setHyperlink(null);
    return true;
  }

  /// `ESC M` Reverse Index (RI)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_cm/
  bool _escHandleReverseIndex() {
    handler.reverseIndex();
    return true;
  }

  bool _escHandleDesignateCharset0() {
    if (_queue.isEmpty) return false;
    int name = _queue.consume();
    // tmux knows only the line-drawing set and ASCII.
    if (name == Ascii.num0 || name == Ascii.B) _canRepeat = false;
    handler.designateCharset(0, name);
    return true;
  }

  bool _escHandleDesignateCharset1() {
    if (_queue.isEmpty) return false;
    int name = _queue.consume();
    // tmux knows only the line-drawing set and ASCII.
    if (name == Ascii.num0 || name == Ascii.B) _canRepeat = false;
    handler.designateCharset(1, name);
    return true;
  }

  /// `ESC >` Reset Application Keypad Mode (DECKPNM)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_x3c_greater_than/
  bool _escHandleSetAppKeypadMode() {
    handler.setAppKeypadMode(true);
    return true;
  }

  /// `ESC =` Set Application Keypad Mode (DECKPAM)
  ///
  /// https://terminalguide.namepad.de/seq/a_esc_x3d_equals/
  bool _escHandleResetAppKeypadMode() {
    handler.setAppKeypadMode(false);
    return true;
  }

  bool _escHandleCSI() {
    _csi.begin();
    _readCsi();
    return true;
  }

  /// The CSI being read, or the last one read. This is a mutable singleton by
  /// design to reduce object allocations.
  final _csi = _Csi();

  /// Reads the CSI that `ESC [` began up to its final byte, and runs it. A
  /// write that ends first leaves it [_Csi.open], and the next write goes on
  /// from there: an unfinished command is never read twice, so each write
  /// costs only its own bytes however long the command grows.
  void _readCsi() {
    final csi = _csi;
    var number = csi.number;
    var digits = csi.digits;
    var paramBytes = csi.paramBytes;
    var atStart = csi.atStart;

    while (_queue.isNotEmpty) {
      final char = _queue.consume();

      // Digits, `:` and `;` are the parameter bytes tmux counts.
      if (char >= Ascii.num0 && char <= Ascii.semicolon) {
        atStart = false;
        if (paramBytes == _csiMaxParamBytes) {
          csi.dropped = true;
          continue;
        }
        paramBytes++;
        if (char <= Ascii.num9) {
          // Past the largest number it stops growing, so it cannot overflow
          // and still reads as too large.
          if (number <= _csiMaxNumber) number = number * 10 + char - Ascii.num0;
          digits = true;
        } else {
          if (char == Ascii.colon) {
            csi.addPart(number, digits);
          } else {
            csi.addParam(number, digits);
          }
          number = 0;
          digits = false;
        }
        continue;
      }

      if (char >= Ascii.atSign && char <= Ascii.tilde) {
        if (paramBytes > 0) csi.addParam(number, digits);
        csi.finalByte = char;
        csi.open = false;
        _runCsi();
        return;
      }

      // Private markers are `<` to `?` in first place; a byte from space to
      // `/` is an intermediate. Anything else (a control character, a late
      // marker) is skipped.
      if (atStart && char >= Ascii.lessThan && char <= Ascii.questionMark) {
        csi.prefix = char;
      } else if (char >= Ascii.space && char < Ascii.num0) {
        csi.intermediate = csi.intermediate == 0 ? char : -1;
      }
      atStart = false;
    }

    csi
      ..open = true
      ..number = number
      ..digits = digits
      ..paramBytes = paramBytes
      ..atStart = atStart;
  }

  void _runCsi() {
    final csi = _csi;
    // tmux drops a command past its limits.
    if (csi.dropped) return;

    // It reads no number from a parameter split by `:`, and a command whose
    // handler reads one does nothing; one that reads only numbers before it
    // runs.
    if (csi.colons == 0 || csi.colons & _csiReads(csi.finalByte) == 0) {
      final csiHandler = _csiHandlers[csi.finalByte];

      if (csiHandler == null) {
        handler.unknownCSI(csi.finalByte);
      } else {
        csiHandler();
      }
    }

    if (_tmuxKnowsCsi(csi)) _canRepeat = false;
  }

  /// AUTONOMOUS PATCH (#5817): the final bytes of the CSIs tmux 3.7 knows
  /// with no marker or intermediate byte. A table, as it is read after every
  /// CSI.
  final _tmuxPlainCsi = List<bool>.generate(
    128,
    (byte) => '@ABCDEFGHJKLMPSTXZ`bcdfghlmnrstu'.codeUnits.contains(byte),
  );

  /// Whether tmux 3.7 knows [csi]. One it knows, even one that does nothing,
  /// makes it forget the character REP repeats; one it does not know changes
  /// nothing.
  bool _tmuxKnowsCsi(_Csi csi) {
    final finalByte = csi.finalByte;
    return switch ((csi.prefix ?? 0) << 8 | csi.intermediate) {
      0 => _tmuxPlainCsi[finalByte],
      const (Ascii.questionMark << 8) => finalByte == Ascii.S ||
          finalByte == Ascii.h ||
          finalByte == Ascii.l ||
          finalByte == Ascii.n,
      const (Ascii.greaterThan << 8) => finalByte == Ascii.c ||
          finalByte == Ascii.m ||
          finalByte == Ascii.n ||
          finalByte == Ascii.q,
      Ascii.dollarSign ||
      const (Ascii.questionMark << 8 | Ascii.dollarSign) =>
        finalByte == Ascii.p,
      Ascii.space => finalByte == Ascii.q,
      _ => false,
    };
  }

  late final _csiHandlers = FastLookupTable<_CsiHandler>({
    // 'a'.codeUnitAt(0): _csiHandleCursorHorizontalRelative,
    'b'.codeUnitAt(0): _csiHandleRepeatPreviousCharacter,
    'c'.codeUnitAt(0): _csiHandleSendDeviceAttributes,
    'd'.codeUnitAt(0): _csiHandleLinePositionAbsolute,
    'f'.codeUnitAt(0): _csiHandleCursorPosition,
    'g'.codeUnitAt(0): _csiHandelClearTabStop,
    'h'.codeUnitAt(0): _csiHandleMode,
    'l'.codeUnitAt(0): _csiHandleMode,
    'm'.codeUnitAt(0): _csiHandleSgr,
    'n'.codeUnitAt(0): _csiHandleDeviceStatusReport,
    'r'.codeUnitAt(0): _csiHandleSetMargins,
    't'.codeUnitAt(0): _csiWindowManipulation,
    'A'.codeUnitAt(0): _csiHandleCursorUp,
    'B'.codeUnitAt(0): _csiHandleCursorDown,
    'C'.codeUnitAt(0): _csiHandleCursorForward,
    'D'.codeUnitAt(0): _csiHandleCursorBackward,
    'E'.codeUnitAt(0): _csiHandleCursorNextLine,
    'F'.codeUnitAt(0): _csiHandleCursorPrecedingLine,
    'G'.codeUnitAt(0): _csiHandleCursorHorizontalAbsolute,
    'H'.codeUnitAt(0): _csiHandleCursorPosition,
    'J'.codeUnitAt(0): _csiHandleEraseDisplay,
    'K'.codeUnitAt(0): _csiHandleEraseLine,
    'L'.codeUnitAt(0): _csiHandleInsertLines,
    'M'.codeUnitAt(0): _csiHandleDeleteLines,
    'P'.codeUnitAt(0): _csiHandleDelete,
    'S'.codeUnitAt(0): _csiHandleScrollUp,
    'T'.codeUnitAt(0): _csiHandleScrollDown,
    'X'.codeUnitAt(0): _csiHandleEraseCharacters,
    '@'.codeUnitAt(0): _csiHandleInsertBlankCharacters,
    '`'.codeUnitAt(0): _csiHandleCursorHorizontalAbsolute,
  });

  /// `ESC [ Ps a` Cursor Horizontal Position Relative (HPR)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sa/
  // void _csiHandleCursorHorizontalRelative() {
  //   if (_csi.params.isEmpty) {
  //     handler.cursorHorizontal(1);
  //   } else {
  //     handler.cursorHorizontal(_csi.params[0]);
  //   }
  // }

  /// `ESC [ Ps b` Repeat Previous Character (REP)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sb/
  void _csiHandleRepeatPreviousCharacter() {
    if (!_canRepeat) return;

    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.repeatPreviousCharacter(amount);
  }

  /// `ESC [ Ps c` Device Attributes (DA)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sc/
  void _csiHandleSendDeviceAttributes() {
    switch (_csi.prefix) {
      case Ascii.greaterThan:
        return handler.sendSecondaryDeviceAttributes();
      case Ascii.equal:
        return handler.sendTertiaryDeviceAttributes();
      default:
        handler.sendPrimaryDeviceAttributes();
    }
  }

  /// `ESC [ Ps d` Cursor Vertical Position Absolute (VPA)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sd/
  void _csiHandleLinePositionAbsolute() {
    var y = 1;

    if (_csi.params.isNotEmpty) {
      y = _csi.params[0];
    }

    handler.setCursorY(y - 1);
  }

  /// `ESC [ Ps ; Ps f` Alias: Set Cursor Position
  ///
  /// https://terminalguide.namepad.de/seq/csi_sf/
  void _csiHandleCursorPosition() {
    // Either number may be left out, and `ESC[nH` (row n) is common: a
    // missing one is 1, as in tmux and every VT terminal.
    final params = _csi.params;
    final row = params.isNotEmpty ? params[0] : 1;
    final col = params.length > 1 ? params[1] : 1;

    handler.setCursor(col - 1, row - 1);
  }

  /// `ESC [ Ps g` Tab Clear (TBC)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sg/
  void _csiHandelClearTabStop() {
    var cmd = 0;

    if (_csi.params.isNotEmpty) {
      cmd = _csi.params[0];
    }

    switch (cmd) {
      case 0:
        return handler.clearTabStopUnderCursor();
      default:
        return handler.clearAllTabStops();
    }
  }

  /// - `ESC [ [ Pm ] h Set Mode (SM)` https://terminalguide.namepad.de/seq/csi_sm/
  /// - `ESC [ ? [ Pm ] h` Set Mode (?) (SM) https://terminalguide.namepad.de/seq/csi_sh__p/
  /// - `ESC [ [ Pm ] l` Reset Mode (RM) https://terminalguide.namepad.de/seq/csi_rm/
  /// - `ESC [ ? [ Pm ] l` Reset Mode (?) (RM) https://terminalguide.namepad.de/seq/csi_sl__p/
  void _csiHandleMode() {
    final isEnabled = _csi.finalByte == Ascii.h;

    final isDecModes = _csi.prefix == Ascii.questionMark;

    final params = _csi.params;
    for (var i = 0; i < params.length; i++) {
      // tmux skips a mode split by `:` and sets the others.
      if (_csi.isColon(i)) continue;
      if (isDecModes) {
        _setDecMode(params[i], isEnabled);
      } else {
        _setMode(params[i], isEnabled);
      }
    }
  }

  /// `ESC [ [ Ps ] m` Select Graphic Rendition (SGR)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sm/
  void _csiHandleSgr() {
    // SGR does not accept a private prefix. In particular, xterm/Gemini sends
    // `CSI > 4 ; 2 m` to configure its keyboard protocol. Treating that
    // private command as ordinary `CSI 4 ; 2 m` turns on underline + faint,
    // so every subsequently echoed input cell looks grey and underlined until
    // the next full keyframe. Consume it without changing the cursor style.
    if (_csi.prefix != null) return;

    final params = _csi.params;

    if (params.isEmpty) {
      return handler.resetCursorStyle();
    }

    // This is a workaround for a bug in the analyzer.
    // ignore: dead_code
    for (var i = 0; i < params.length; i++) {
      if (_csi.isColon(i)) {
        _sgrColon(params[i]);
        continue;
      }
      final param = params[i];
      switch (param) {
        case 0:
          handler.resetCursorStyle();
          continue;
        case 1:
          handler.setCursorBold();
          continue;
        case 2:
          handler.setCursorFaint();
          continue;
        case 3:
          handler.setCursorItalic();
          continue;
        case 4:
          handler.setCursorUnderline();
          continue;
        case 5:
          handler.setCursorBlink();
          continue;
        case 7:
          handler.setCursorInverse();
          continue;
        case 8:
          handler.setCursorInvisible();
          continue;
        case 9:
          handler.setCursorStrikethrough();
          continue;

        case 21:
          handler.unsetCursorBold();
          continue;
        case 22:
          // ECMA-48 SGR 22 restores normal intensity: it clears both
          // increased intensity (bold, SGR 1) and decreased intensity
          // (faint, SGR 2). Treating it as faint-only leaves incremental
          // terminal output stuck in bold until a full keyframe rebuild.
          handler.unsetCursorBold();
          handler.unsetCursorFaint();
          continue;
        case 23:
          handler.unsetCursorItalic();
          continue;
        case 24:
          handler.unsetCursorUnderline();
          continue;
        case 25:
          handler.unsetCursorBlink();
          continue;
        case 27:
          handler.unsetCursorInverse();
          continue;
        case 28:
          handler.unsetCursorInvisible();
          continue;
        case 29:
          handler.unsetCursorStrikethrough();
          continue;

        case 30:
          handler.setForegroundColor16(NamedColor.black);
          continue;
        case 31:
          handler.setForegroundColor16(NamedColor.red);
          continue;
        case 32:
          handler.setForegroundColor16(NamedColor.green);
          continue;
        case 33:
          handler.setForegroundColor16(NamedColor.yellow);
          continue;
        case 34:
          handler.setForegroundColor16(NamedColor.blue);
          continue;
        case 35:
          handler.setForegroundColor16(NamedColor.magenta);
          continue;
        case 36:
          handler.setForegroundColor16(NamedColor.cyan);
          continue;
        case 37:
          handler.setForegroundColor16(NamedColor.white);
          continue;
        case 38:
          i = _sgrColor(38, i + 1);
          continue;
        case 39:
          handler.resetForeground();
          continue;

        case 40:
          handler.setBackgroundColor16(NamedColor.black);
          continue;
        case 41:
          handler.setBackgroundColor16(NamedColor.red);
          continue;
        case 42:
          handler.setBackgroundColor16(NamedColor.green);
          continue;
        case 43:
          handler.setBackgroundColor16(NamedColor.yellow);
          continue;
        case 44:
          handler.setBackgroundColor16(NamedColor.blue);
          continue;
        case 45:
          handler.setBackgroundColor16(NamedColor.magenta);
          continue;
        case 46:
          handler.setBackgroundColor16(NamedColor.cyan);
          continue;
        case 47:
          handler.setBackgroundColor16(NamedColor.white);
          continue;
        case 48:
          i = _sgrColor(48, i + 1);
          continue;
        case 49:
          handler.resetBackground();
          continue;
        case 58:
          i = _sgrColor(58, i + 1);
          continue;

        case 90:
          handler.setForegroundColor16(NamedColor.brightBlack);
          continue;
        case 91:
          handler.setForegroundColor16(NamedColor.brightRed);
          continue;
        case 92:
          handler.setForegroundColor16(NamedColor.brightGreen);
          continue;
        case 93:
          handler.setForegroundColor16(NamedColor.brightYellow);
          continue;
        case 94:
          handler.setForegroundColor16(NamedColor.brightBlue);
          continue;
        case 95:
          handler.setForegroundColor16(NamedColor.brightMagenta);
          continue;
        case 96:
          handler.setForegroundColor16(NamedColor.brightCyan);
          continue;
        case 97:
          handler.setForegroundColor16(NamedColor.brightWhite);
          continue;

        case 100:
          handler.setBackgroundColor16(NamedColor.brightBlack);
          continue;
        case 101:
          handler.setBackgroundColor16(NamedColor.brightRed);
          continue;
        case 102:
          handler.setBackgroundColor16(NamedColor.brightGreen);
          continue;
        case 103:
          handler.setBackgroundColor16(NamedColor.brightYellow);
          continue;
        case 104:
          handler.setBackgroundColor16(NamedColor.brightBlue);
          continue;
        case 105:
          handler.setBackgroundColor16(NamedColor.brightMagenta);
          continue;
        case 106:
          handler.setBackgroundColor16(NamedColor.brightCyan);
          continue;
        case 107:
          handler.setBackgroundColor16(NamedColor.brightWhite);
          continue;

        default:
          handler.unsupportedStyle(param);
          continue;
      }
    }
  }

  /// A colour parameter as tmux reads it: -1 when absent, empty or split by
  /// `:`.
  int _sgrArg(int index) {
    final csi = _csi;
    if (index >= csi.params.length ||
        csi.isMissing(index) ||
        csi.isColon(index)) {
      return -1;
    }
    return csi.params[index];
  }

  /// SGR 38, 48 or 58 ([kind]) with its colour in the parameters from [at],
  /// read as tmux 3.7 reads it. Returns the index of the last one used.
  ///
  /// A colour cut short is never read past: `5` with no index from 0 to 255
  /// resets the colour, and `2` without three values up to 255 uses only the
  /// `2`, so what follows is read as styles of its own.
  int _sgrColor(int kind, int at) {
    switch (_sgrArg(at)) {
      case 5:
        _sgrColor256(kind, _sgrArg(at + 1));
        return at + 1;
      case 2:
        final r = _sgrArg(at + 1), g = _sgrArg(at + 2), b = _sgrArg(at + 3);
        if (_sgrColorRgb(kind, r, g, b)) return at + 3;
    }
    return at;
  }

  /// The underline colour (58) is not drawn, but its numbers are read.
  void _sgrColor256(int kind, int index) {
    final valid = index >= 0 && index <= 255;
    if (kind == 38) {
      valid ? handler.setForegroundColor256(index) : handler.resetForeground();
    } else if (kind == 48) {
      valid ? handler.setBackgroundColor256(index) : handler.resetBackground();
    }
  }

  bool _sgrColorRgb(int kind, int r, int g, int b) {
    if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) return false;
    if (kind == 38) {
      handler.setForegroundColorRgb(r, g, b);
    } else if (kind == 48) {
      handler.setBackgroundColorRgb(r, g, b);
    }
    return true;
  }

  /// An SGR parameter split by `:`, its parts at [at] in [_Csi.parts], read
  /// as tmux 3.7 reads it: `4:n` is an underline style, drawn as the one
  /// underline there is, and `4:0` turns it off; `38`, `48` or `58` take a
  /// colour as `5:n`, `2:r:g:b` or `2:space:r:g:b`. Anything else, or more
  /// than seven parts, is ignored.
  void _sgrColon(int at) {
    final parts = _csi.parts;
    final count = parts[at];
    if (count > 7) return;
    for (var i = 1; i <= count; i++) {
      if (parts[at + i] > _csiMaxNumber) return;
    }
    // A `:` makes at least two parts.
    final kind = parts[at + 1];
    final mode = parts[at + 2];
    if (kind == 4) {
      if (count != 2) return;
      if (mode == 0) {
        handler.unsetCursorUnderline();
      } else if (mode >= 1 && mode <= 5) {
        handler.setCursorUnderline();
      }
      return;
    }
    if (kind != 38 && kind != 48 && kind != 58) return;
    if (mode == 5) {
      if (count >= 3) _sgrColor256(kind, parts[at + 3]);
    } else if (mode == 2) {
      final r = at + (count == 5 ? 3 : 4);
      if (count >= r - at + 2) {
        _sgrColorRgb(kind, parts[r], parts[r + 1], parts[r + 2]);
      }
    }
  }

  /// `ESC [ Ps n` Device Status Report [Dispatch] (DSR)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sn/
  void _csiHandleDeviceStatusReport() {
    if (_csi.params.isEmpty) return;

    switch (_csi.params[0]) {
      case 5:
        return handler.sendOperatingStatus();
      case 6:
        return handler.sendCursorPosition();
    }
  }

  /// `ESC [ Ps ; Ps r` Set Top and Bottom Margins (DECSTBM)
  ///
  /// https://terminalguide.namepad.de/seq/csi_sr/
  void _csiHandleSetMargins() {
    // A marker or intermediate byte makes it another command (`ESC[?2004r`
    // restores modes); tmux ignores it here.
    if (_csi.prefix != null || _csi.intermediate != 0) return;

    // tmux reads a bottom of 0 as 1 (so `ESC[3;0r` is ignored) and an empty
    // one as the last row. Both arrive as 0; the common empty form wins.
    final params = _csi.params;
    final top = params.isNotEmpty && params[0] > 0 ? params[0] : 1;
    final bottom = params.length > 1 && params[1] > 0 ? params[1] : null;

    handler.setMargins(top - 1, bottom == null ? null : bottom - 1);
  }

  /// `ESC [ Ps t` Window operations [DISPATCH]
  ///
  /// https://terminalguide.namepad.de/seq/csi_st/
  void _csiWindowManipulation() {
    // The sequence needs at least one parameter.
    if (_csi.params.isEmpty) {
      return;
    }
    // Most the commands in this group are either of the scope of this package,
    // or should be disabled for security risks.
    switch (_csi.params.first) {
      // Window handling is currently not in the scope of the package.
      case 1: // Restore Terminal Window (show window if minimized)
      case 2: // Minimize Terminal Window
      case 3: // Set Terminal Window Position
      case 4: // Set Terminal Window Size in Pixels
      case 5: // Raise Terminal Window
      case 6: // Lower Terminal Window
      case 7: // Refresh/Redraw Terminal Window
      // AUTONOMOUS PATCH (#5817): ignored, as tmux 3.7 ignores it. The screen
      // is the size of its view; a size a program asks for could be any
      // number, up to two billion rows.
      case 8: // Set Terminal Window Size (in characters)
        return;
      // Window handling is currently no in the scope of the package.
      case 9: // Maximize Terminal Window
      case 10: // Alias: Maximize Terminal Window
      case 11: // Report Terminal Window State
      case 13: // Report Terminal Window Position
      case 14: // Report Terminal Window Size in Pixels
      case 15: // Report Screen Size in Pixels
      case 16: // Report Cell Size in Pixels
        return;
      case 18: // Report Terminal Size (in characters)
        handler.sendSize();
        return;
      // Screen handling is currently no in the scope of the package.
      case 19: // Report Screen Size (in characters)
      // Disabled as these can a security risk.
      case 20: // Get Icon Title
      case 21: // Get Terminal Title
      // Not implemented.
      case 22: // Push Terminal Title
      case 23: // Pop Terminal Title
        return;
      // Unknown CSI.
      default:
        return;
    }
  }

  /// `ESC [ Ps A` Cursor Up (CUU)
  ///
  /// https://terminalguide.namepad.de/seq/csi_ca/
  void _csiHandleCursorUp() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.moveCursorY(-amount);
  }

  /// `ESC [ Ps B` Cursor Down (CUD)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cb/
  void _csiHandleCursorDown() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.moveCursorY(amount);
  }

  /// `ESC [ Ps C` Cursor Right (CUF)
  ///
  /// Cursor Right (CUF)
  void _csiHandleCursorForward() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.moveCursorX(amount);
  }

  /// `ESC [ Ps D` Cursor Left (CUB)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cd/
  void _csiHandleCursorBackward() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.moveCursorX(-amount);
  }

  /// `ESC [ Ps E` Cursor Next Line (CNL)
  ///
  /// https://terminalguide.namepad.de/seq/csi_ce/
  void _csiHandleCursorNextLine() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.cursorNextLine(amount);
  }

  /// `ESC [ Ps F` Cursor Previous Line (CPL)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cf/
  void _csiHandleCursorPrecedingLine() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.cursorPrecedingLine(amount);
  }

  void _csiHandleCursorHorizontalAbsolute() {
    var x = 1;

    if (_csi.params.isNotEmpty) {
      x = _csi.params[0];
      if (x == 0) x = 1;
    }

    handler.setCursorX(x - 1);
  }

  /// ESC [ Ps J Erase Display [Dispatch] (ED)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cj/
  void _csiHandleEraseDisplay() {
    var cmd = 0;

    if (_csi.params.isNotEmpty) {
      cmd = _csi.params[0];
    }

    switch (cmd) {
      case 0:
        return handler.eraseDisplayBelow();
      case 1:
        return handler.eraseDisplayAbove();
      case 2:
        return handler.eraseDisplay();
      case 3:
        return handler.eraseScrollbackOnly();
    }
  }

  /// `ESC [ Ps K` Erase Line [Dispatch] (EL)
  ///
  /// https://terminalguide.namepad.de/seq/csi_ck/
  void _csiHandleEraseLine() {
    var cmd = 0;

    if (_csi.params.isNotEmpty) {
      cmd = _csi.params[0];
    }

    switch (cmd) {
      case 0:
        return handler.eraseLineRight();
      case 1:
        return handler.eraseLineLeft();
      case 2:
        return handler.eraseLine();
    }
  }

  /// `ESC [ Ps L` Insert Line (IL)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cl/
  void _csiHandleInsertLines() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.insertLines(amount);
  }

  /// ESC [ Ps M Delete Line (DL)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cm/
  void _csiHandleDeleteLines() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.deleteLines(amount);
  }

  /// ESC [ Ps P Delete Character (DCH)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cp/
  void _csiHandleDelete() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.deleteChars(amount);
  }

  /// `ESC [ Ps S` Scroll Up (SU)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cs/
  void _csiHandleScrollUp() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.scrollUp(amount);
  }

  /// `ESC [ Ps T `Scroll Down (SD)
  ///
  /// https://terminalguide.namepad.de/seq/csi_ct_1param/
  void _csiHandleScrollDown() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.scrollDown(amount);
  }

  /// `ESC [ Ps X` Erase Character (ECH)
  ///
  /// https://terminalguide.namepad.de/seq/csi_cx/
  void _csiHandleEraseCharacters() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.eraseChars(amount);
  }

  /// `ESC [ Ps @` Insert Blanks (ICH)
  ///
  /// https://terminalguide.namepad.de/seq/csi_x40_at/
  ///
  /// Inserts amount spaces at current cursor position moving existing cell
  /// contents to the right. The contents of the amount right-most columns in
  /// the scroll region are lost. The cursor position is not changed.
  void _csiHandleInsertBlankCharacters() {
    var amount = 1;

    if (_csi.params.isNotEmpty) {
      amount = _csi.params[0];
      if (amount == 0) amount = 1;
    }

    handler.insertBlankChars(amount);
  }

  void _setMode(int mode, bool enabled) {
    switch (mode) {
      case 4:
        return handler.setInsertMode(enabled);
      case 20:
        return handler.setLineFeedMode(enabled);
      default:
        return handler.setUnknownMode(mode, enabled);
    }
  }

  void _setDecMode(int mode, bool enabled) {
    switch (mode) {
      case 1:
        return handler.setCursorKeysMode(enabled);
      case 3:
        return handler.setColumnMode(enabled);
      case 5:
        return handler.setReverseDisplayMode(enabled);
      case 6:
        return handler.setOriginMode(enabled);
      case 7:
        return handler.setAutoWrapMode(enabled);
      case 9:
        return enabled
            ? handler.setMouseMode(MouseMode.clickOnly)
            : handler.setMouseMode(MouseMode.none);
      case 12:
      case 13:
        return handler.setCursorBlinkMode(enabled);
      case 25:
        return handler.setCursorVisibleMode(enabled);
      case 47:
        if (enabled) {
          return handler.useAltBuffer();
        } else {
          return handler.useMainBuffer();
        }
      case 66:
        return handler.setAppKeypadMode(enabled);
      case 1000:
      case 10061000:
        return enabled
            ? handler.setMouseMode(MouseMode.upDownScroll)
            : handler.setMouseMode(MouseMode.none);
      case 1001:
        return enabled
            ? handler.setMouseMode(MouseMode.upDownScroll)
            : handler.setMouseMode(MouseMode.none);
      case 1002:
        return enabled
            ? handler.setMouseMode(MouseMode.upDownScrollDrag)
            : handler.setMouseMode(MouseMode.none);
      case 1003:
        return enabled
            ? handler.setMouseMode(MouseMode.upDownScrollMove)
            : handler.setMouseMode(MouseMode.none);
      case 1004:
        return handler.setReportFocusMode(enabled);
      case 1005:
        return enabled
            ? handler.setMouseReportMode(MouseReportMode.utf)
            : handler.setMouseReportMode(MouseReportMode.normal);
      case 1006:
        return enabled
            ? handler.setMouseReportMode(MouseReportMode.sgr)
            : handler.setMouseReportMode(MouseReportMode.normal);
      case 1007:
        return handler.setAltBufferMouseScrollMode(enabled);
      case 1015:
        return enabled
            ? handler.setMouseReportMode(MouseReportMode.urxvt)
            : handler.setMouseReportMode(MouseReportMode.normal);
      case 1047:
        if (enabled) {
          handler.useAltBuffer();
        } else {
          handler.clearAltBuffer();
          handler.useMainBuffer();
        }
        return;
      case 1048:
        if (enabled) {
          return handler.saveCursor();
        } else {
          return handler.restoreCursor();
        }
      case 1049:
        if (enabled) {
          handler.saveCursor();
          handler.clearAltBuffer();
          handler.useAltBuffer();
        } else {
          handler.useMainBuffer();
        }
        return;
      case 2004:
        return handler.setBracketedPasteMode(enabled);
      default:
        return handler.setUnknownDecMode(mode, enabled);
    }
  }

  /// `ESC ]` OSC: read by [_readString], then run by [_runOsc].
  bool _escHandleOSC() {
    _osc.clear();
    _oscParam.clear();
    _oscBytes = 0;
    _string = Ascii.closeBracket;
    _stringEsc = false;
    _readString();
    return true;
  }

  /// Runs the OSC read into [_osc].
  void _runOsc() {
    if (_osc.isEmpty) {
      return;
    }

    // Common OSCs
    if (_osc.length >= 2) {
      final ps = _osc[0];
      final pt = _osc[1];

      switch (ps) {
        case '0':
          handler.setTitle(pt);
          handler.setIconName(pt);
          return;
        case '1':
          handler.setIconName(pt);
          return;
        case '2':
          handler.setTitle(pt);
          return;
        case '8':
          // OSC 8 ; params ; URI — the URI is the rest, semicolons included.
          final uri = _osc.length > 2 ? _osc.sublist(2).join(';') : '';
          handler.setHyperlink(uri.isEmpty ? null : uri);
          return;
      }
    }

    // Private extensions
    handler.unknownOSC(_osc[0], _osc.sublist(1));

    return;
  }

  /// The OSC's parameters, split at `;`, and the one being read.
  final _osc = <String>[];
  final _oscParam = StringBuffer();

  /// The UTF-8 bytes of the OSC read so far.
  var _oscBytes = 0;
}

// A CSI command's size limits are tmux 3.7's, so a pane draws what the same
// bytes draw in tmux, and no command, however long, is kept or read twice.
// Past one, the command is read to its final byte and does nothing: a colour
// or move in it is not applied, and the text after it draws as it would have
// without it.

/// The longest run of parameter bytes (digits, `:` and `;`) tmux 3.7 reads:
/// its buffer is 64 bytes with the NUL.
const _csiMaxParamBytes = 63;

/// The most parameters tmux 3.7 reads: it has 24 slots and drops a command
/// that fills them all.
const _csiMaxParams = 23;

/// The largest number tmux 3.7 reads (INT_MAX); a larger one drops the
/// command, or, within a parameter split by `:`, that parameter.
const _csiMaxNumber = 0x7fffffff;

/// The parameters a CSI command's handler reads, one bit each: the first for
/// most commands, the first two for a cursor position (`H`, `f`) or a scroll
/// region (`r`), the first three for a window command (`t`). None for SGR and
/// the modes, which skip a parameter split by `:` one by one.
int _csiReads(int finalByte) => switch (finalByte) {
      Ascii.m || Ascii.h || Ascii.l => 0,
      Ascii.H || Ascii.f || Ascii.r => 0x3,
      Ascii.t => 0x7,
      _ => 0x1,
    };

/// The longest OSC body tmux 3.7 keeps, in UTF-8 bytes after `ESC ]`: its
/// input-buffer-size is 1048576 bytes with the NUL. A longer OSC is read to
/// its end and does nothing (a title it sets stays as it was, and the text
/// after it draws); only this much of it is ever held.
const _oscMaxBytes = 1048575;

/// How a DCS that wraps a copy request for tmux begins, its ESC no longer
/// doubled.
const _wrappedCopy = 'tmux;\x1b]52;';

class _Csi {
  /// Whether the last write ended inside this command: the next write goes on
  /// reading it.
  bool open = false;

  int? prefix;

  /// The byte from space to `/` that came between the numbers, 0 for none
  /// and -1 for more than one.
  int intermediate = 0;

  /// One number per `;`-separated parameter. An empty one is 0, with its bit
  /// set in [missing]; one split by `:` has its bit set in [colons] and holds
  /// the index of its parts in [parts].
  final params = <int>[];

  int missing = 0;

  int colons = 0;

  /// Each parameter split by `:`: its part count, then its parts, -1 for an
  /// empty one. Bounded, as the parameter bytes are.
  final parts = <int>[];

  /// Past one of tmux's limits: the command is read to its end and dropped.
  bool dropped = false;

  int finalByte = 0;

  // Where the reading stopped when a write ended inside the command.
  int number = 0;
  bool digits = false;
  int paramBytes = 0;
  bool atStart = true;

  /// The index in [parts] of the parameter being read, or -1 while it has no
  /// `:`.
  int _partsAt = -1;

  void begin() {
    prefix = null;
    intermediate = 0;
    params.clear();
    missing = 0;
    colons = 0;
    parts.clear();
    dropped = false;
    number = 0;
    digits = false;
    paramBytes = 0;
    atStart = true;
    _partsAt = -1;
  }

  bool isMissing(int index) => (missing >> index) & 1 != 0;

  bool isColon(int index) => (colons >> index) & 1 != 0;

  void addPart(int value, bool hasDigits) {
    if (_partsAt < 0) {
      _partsAt = parts.length;
      parts.add(0);
    }
    parts.add(hasDigits ? value : -1);
  }

  // Runs for every parameter of every CSI, so it is inlined.
  @pragma('vm:prefer-inline')
  void addParam(int value, bool hasDigits) {
    final index = params.length;
    if (index == _csiMaxParams) {
      dropped = true;
      return;
    }
    if (_partsAt >= 0) {
      addPart(value, hasDigits);
      parts[_partsAt] = parts.length - _partsAt - 1;
      colons |= 1 << index;
      params.add(_partsAt);
      _partsAt = -1;
      return;
    }
    if (!hasDigits) {
      missing |= 1 << index;
    } else if (value > _csiMaxNumber) {
      dropped = true;
    }
    params.add(value);
  }

  @override
  String toString() {
    return params.join(';') + String.fromCharCode(finalByte);
  }
}

/// Function that handles a sequence of characters that starts with an escape.
/// Returns [true] if the sequence was processed, [false] if it was not.
typedef _EscHandler = bool Function();

typedef _SbcHandler = void Function();

typedef _CsiHandler = void Function();
