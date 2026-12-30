import 'package:flutter/widgets.dart' show StringCharacters;

import 'device_log.dart' show seenName;
import 'device_log_sync.dart' show DeviceLogRow;

/// What the phone says of a computer it can't open, [name] being the computer's: one place, so its page,
/// its row and its device page never tell it two ways. Every name goes through [_oneLine].

/// [name] where a sentence starts, or alone.
String computerName(String name) => _named(name, 'This computer');

String _inside(String name) => _named(name, 'this computer');

/// Held back by the account's list: also said alone, where there is one line for it.
String needsNewSignIn(String name) =>
    '${computerName(name)} needs a new sign-in';

/// On the page of a key whose computer the person linked here with another one.
String linkedWithAnotherKey(String name) =>
    '${computerName(name)} is linked here with another key.';

const removeOldKey =
    'If this is its old key, or one you don’t know, remove it.';

/// Why it is held back, and what to do: to scan its code only where that is offered ([scan]), to remove
/// it in Settings on its key's page, where only the key goes, by its name there ([listedAs]). [row] is
/// its row on the list: null where it could not be read.
String heldBackReason(
  String name,
  DeviceLogRow? row, {
  bool scan = false,
  String? listedAs,
}) {
  final computer = _inside(name);
  if (row != null && row.heldByKnown && !row.otherKey) {
    return 'Its old key was removed, and another holds its place. '
        '${scan ? 'Scan $computer’s code to open it.' : scanOnItsPage(name)}';
  }
  final by = _oneLine(row?.heldBy ?? '');
  final why = row?.otherKey ?? false
      ? 'Another key holds $computer’s place on your account.'
      : by.isEmpty
      ? 'Its access was removed by a device you haven’t confirmed.'
      : 'Its access was removed by $by, a device you haven’t confirmed.';
  final link = scan ? 'scan $computer’s code, or ' : '';
  // By the name it has there: the one on the list is the key's own word, and may be another computer's.
  final gone = listedAs == null
      ? computer
      : '${_inside(listedAs)} in Settings ▸ Computers';
  return '$why Check your devices, then ${link}remove $gone and sign in on it again.';
}

String removedFromAccount(String name) =>
    '${computerName(name)} was removed from your account. '
    'Sign in to Harness on it again, or remove it here.';

String answersWithAnotherCode(String name) =>
    '${computerName(name)} answers with another code. '
    'Look on ${_inside(name)}: it says what to do.';

String whereItsCodeIs(String name) =>
    'In Tim on ${_inside(name)}: Machines. Without Tim, run there: harness devices list';

String doesNotKnowThisPhone(String name) =>
    '${computerName(name)} doesn’t know this phone yet. '
    'Scan its code to link it.';

String isNotLinked(String name) =>
    '${notLinked(name)} Scan its code to link it again.';

/// On the page of its key, which has no scan of its own ([scanOnItsPage]).
String notLinked(String name) =>
    '${computerName(name)} isn’t linked to this phone.';

String scanOnItsPage(String name) =>
    'Open ${_inside(name)}’s page and scan its code.';

String cantReachYet(String name) =>
    'Can’t reach ${_inside(name)} yet. Check that it is signed in to your account.';

/// The question before a computer is removed.
String removeComputerTitle(String name) => 'Remove ${_inside(name)}?';

String removeComputerMessage(String name) =>
    'It leaves your tabs and shares. To use it again, sign in to Harness on ${_inside(name)} itself. '
    'When it’s back, compare its code.';

/// The question before a computer's key goes alone, from its page in Your devices. [listed]: the computer is
/// in Settings too, where it is removed whole.
const removeKeyTitle = 'Remove this key?';

String removeKeyMessage(String name, {required bool listed}) =>
    'Only this key goes. If ${_inside(name)} still uses it, ${_inside(name)} is signed out.'
    '${listed ? ' To remove the whole computer, use Settings ▸ Computers.' : ''}';

/// A removal asked for that is not on the list yet, whatever was answered: it stands here, so it is never told as
/// failed. Of an app too.
String removalAskedLine(String name) =>
    'Asked to remove ${_named(name, 'this device')}. Not confirmed yet.';

String _named(String name, String none) {
  final line = _oneLine(name);
  return line.isEmpty ? none : line;
}

/// Another device chose this name: it is cut to one short line, with nothing that could turn the
/// sentence around it (line breaks, controls, marks of writing direction) or pass for no name (the
/// letters that show as nothing).
String _oneLine(String name) {
  const longest = 40;
  final line = seenName(name);
  return line.characters.length > longest
      ? '${line.characters.take(longest - 1).toString().trimRight()}…'
      : line;
}
