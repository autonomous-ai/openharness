/// What a tool was given. [says]: the agent's own words on it. [line]: else what its line says beside its name.
/// [given]: all of it, up to 2,000 characters. [files]: those it names; null for a patch that came cut.
typedef ToolInput = ({
  String? says,
  String line,
  String given,
  List<String>? files,
});

/// Where what a tool was given stands, first come first; else it is the first text there is.
const _keys = [
  'command',
  'cmd',
  'file_path',
  'notebook_path',
  'path',
  'pattern',
  'query',
  'url',
  'prompt',
  'description',
];

/// Beside these a `description` is the agent's word on what it does. Alone it can be an issue's whole text.
const _described = {'command', 'cmd', 'prompt'};

const _fileTools = {'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read'};
final _pathKey = RegExp(r'path$', caseSensitive: false);

const _beginPatch = '*** Begin Patch';
final _endPatch = RegExp(r'^\*\*\* End Patch', multiLine: true);
final _patchFile = RegExp(
  r'^\*\*\* (?:Add|Update|Delete) File: (.+)$',
  multiLine: true,
);

/// Reads what [tool] was given. A [live] text of 200 characters came cut: a path to its last, any other to its first
/// (`bounded`, cli/src/lib/slimForRelay.ts).
ToolInput readToolInput(String tool, Object? input, {required bool live}) {
  // A guest gets a line alone.
  final fields = input is Map ? input : {'': input};
  String marked(String key, String text) => !live || text.length != 200
      ? text
      : _pathKey.hasMatch(key)
      ? '…$text'
      : '$text…';
  String read(String key) => switch (fields[key]) {
    final String text => marked(key, text),
    final List<Object?> all =>
      all.map((one) => one is String ? marked('', one) : one).join(' '),
    _ => '',
  }.trim();

  final key = _keys
      .followedBy([
        for (final MapEntry(:key, :value) in fields.entries)
          if (value is String) '$key',
      ])
      .where((key) => read(key).isNotEmpty)
      .firstOrNull;
  final text = key == null ? '' : read(key);

  final patch = const ['patch', 'input', 'raw', '']
      .map(read)
      .where((text) => tool == 'ApplyPatch' || text.startsWith(_beginPatch))
      .map(_patchLines)
      .where(_patchFile.hasMatch)
      .firstOrNull;
  if (patch != null || tool == 'ApplyPatch') {
    final files = [
      for (final file in _patchFile.allMatches(patch ?? '')) file[1]!.trim(),
    ];
    return (
      says: null,
      line: _line(files.isEmpty ? text : files.join(', ')),
      given: _whole(files.isEmpty ? text : files.join('\n')),
      files: _endPatch.hasMatch(patch ?? '') ? files : null,
    );
  }

  final given = _whole(text);
  final says = _described.contains(key)
      ? _whole(read('description')).split('\n').first
      : '';
  final namesFile =
      _fileTools.contains(tool) &&
      key != null &&
      (key.isEmpty || _pathKey.hasMatch(key));
  return (
    says: says.isEmpty ? null : says,
    line: _line(text),
    given: given,
    files: [if (namesFile) given],
  );
}

/// In Codex's code mode a patch is a string in a script, its line breaks written `\n`.
String _patchLines(String text) {
  final at = text.indexOf(_beginPatch);
  if (at < 0 || !text.startsWith('$_beginPatch\\n', at)) return text;
  return text.replaceAllMapped(
    RegExp(r'\\(.)'),
    (escaped) => switch (escaped[1]!) {
      'n' => '\n',
      'r' => '\r',
      final char => char,
    },
  );
}

String _line(String text) {
  final line = text.split('\n').first;
  return line.length > 160 ? _start(line, 159) : line;
}

String _whole(String text) => text.length > 2000 ? _start(text, 2000) : text;

/// The first [length] of [text], never half a character: that can't be drawn.
String _start(String text, int length) {
  final split = text.codeUnitAt(length - 1) & 0xFC00 == 0xD800;
  return '${text.substring(0, split ? length - 1 : length)}…';
}
