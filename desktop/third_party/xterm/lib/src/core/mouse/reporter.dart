import 'package:xterm/src/core/buffer/cell_offset.dart';
import 'package:xterm/src/core/mouse/mode.dart';
import 'package:xterm/src/core/mouse/button.dart';
import 'package:xterm/src/core/mouse/button_state.dart';

abstract class MouseReporter {
  static final _numbered = RegExp(r'^\x1b\[<?(\d+);\d+;\d+M$');

  /// Whether [report] is one of a pointer moving with a button down, in any
  /// encoding: the one kind a newer one may take the place of while it waits
  /// to be sent. A press, a release and the wheel are never one.
  static bool isMotion(String report) {
    int? code;
    final numbered = _numbered.firstMatch(report);
    if (numbered != null) {
      code = int.parse(numbered.group(1)!);
      // urxvt adds 32 to the button, as the bytes below do.
      if (!report.startsWith('\x1b[<')) code -= 32;
    } else if (report.length == 6 && report.startsWith('\x1b[M')) {
      code = report.codeUnitAt(3) - 32;
    }
    return code != null && code >= 32 && code < 64;
  }

  static String report(
    TerminalMouseButton button,
    TerminalMouseButtonState state,
    CellOffset position,
    MouseReportMode reportMode, {
    bool motion = false,
    bool shift = false,
    bool alt = false,
    bool ctrl = false,
  }) {
    // Added to the button: 32 for a motion with it down, and 4, 8 and 16 for
    // Shift, Alt and Ctrl held.
    final more =
        (motion ? 32 : 0) + (shift ? 4 : 0) + (alt ? 8 : 0) + (ctrl ? 16 : 0);
    // x and y offsets have to be incremented by 1 as the offset if 0-based,
    // The position has to be reported using 1-based coordinates.
    final x = position.x + 1;
    final y = position.y + 1;
    switch (reportMode) {
      case MouseReportMode.normal:
      case MouseReportMode.utf:
        // Button ID 3 is used to signal a button release.
        final buttonID =
            (state == TerminalMouseButtonState.up ? 3 : button.id) + more;
        // The button ID is reported as shifted by 32 to produce a printable
        // character.
        final btn = String.fromCharCode(32 + buttonID);
        // Normal mode only supports a maximum position of 223, while utf
        // supports positions up to 2015. Both modes send a null byte if the
        // position exceeds that limit.
        final col = (reportMode == MouseReportMode.normal && x > 223) ||
                (reportMode == MouseReportMode.utf && x > 2015)
            ? '\x00'
            : String.fromCharCode(32 + x);
        final row = (reportMode == MouseReportMode.normal && y > 223) ||
                (reportMode == MouseReportMode.utf && y > 2015)
            ? '\x00'
            : String.fromCharCode(32 + y);
        return "\x1b[M$btn$col$row";
      case MouseReportMode.sgr:
        final buttonID = button.id + more;
        final upDown = state == TerminalMouseButtonState.down ? 'M' : 'm';
        return "\x1b[<$buttonID;$x;$y$upDown";
      case MouseReportMode.urxvt:
        // The button ID uses the same id as to report it as in normal mode.
        final buttonID =
            32 + (state == TerminalMouseButtonState.up ? 3 : button.id) + more;
        return "\x1b[$buttonID;$x;${y}M";
    }
  }
}
