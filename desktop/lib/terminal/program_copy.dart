import 'dart:convert';

/// The text a program asks to copy, from the base64 [payload] of its OSC 52
/// request (#6036): null for one that is no text, or holds none.
///
/// Control characters are left out, but for tabs and line breaks: the text is
/// pasted into shells, where an ESC could end the paste early and have the
/// rest run as a command.
String? programCopyText(String payload) {
  final String text;
  try {
    text = utf8.decode(base64.decode(base64.normalize(payload)));
  } on FormatException {
    return null;
  }
  final clean = text.replaceAll(_control, '');
  return clean.isEmpty ? null : clean;
}

final _control = RegExp(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]');
