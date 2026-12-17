final _controls = RegExp(r'\p{Cc}', unicode: true);
final _formats = RegExp(r'\p{Cf}', unicode: true);
final _spaces = RegExp(r'\s+', unicode: true);

/// A string another account chose (a machine, agent or person's name) as one line of plain text:
/// control characters become spaces, format characters (bidi overrides, zero-width marks) go, runs
/// of space collapse. The view still ellipsizes it; this only makes sure nothing in it can move
/// text around or break the line. The desktop's own (`desktop/lib/agent_messages/shared_tab_placement.dart`).
String plainSharedText(String text) => text
    .replaceAll(_controls, ' ')
    .replaceAll(_formats, '')
    .replaceAll(_spaces, ' ')
    .trim();
