/// What a tool was given. [says]: the agent's own words on it. [line]: else what its line says beside its name.
/// [given]: all of it, up to 2,000 characters. [files]: those it names; null for a patch whose files aren't known, as
/// it came cut or their names are longer than that.
typedef ToolInput = ({
  String? says,
  String line,
  String given,
  List<String>? files,
});

/// Where what a tool was given stands, first come first; else it is the first text there is. A file is `filePath` for
/// OpenCode and Kilo, `TargetFile` for Antigravity.
const _keys = [
  'command',
  'cmd',
  'file_path',
  'filePath',
  'TargetFile',
  'target_file',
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
const _targetKeys = {'TargetFile', 'target_file'};

/// An engine's own `apply_patch`, as its computer names it.
const patchTools = {'ApplyPatch', 'Apply_patch', 'Apply Patch'};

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

  final patches = patchTools.contains(tool);
  final patch = const ['patch', 'patchText', 'input', 'raw', '']
      .map(read)
      .where((text) => patches || text.startsWith(_beginPatch))
      .map(_patchLines)
      // A guest gets the first line alone, with no file in it.
      .where((text) => !patches || _patchFile.hasMatch(text))
      .firstOrNull;
  if (patch != null || patches) {
    final files = [
      for (final file in _patchFile.allMatches(patch ?? '')) file[1]!.trim(),
    ];
    final names = files.join('\n');
    final known =
        files.isNotEmpty &&
        names.length <= _most &&
        _endPatch.hasMatch(patch ?? '');
    return (
      says: null,
      line: _line(files.isEmpty ? text : files.join(', ')),
      given: _whole(files.isEmpty ? text : names),
      files: known ? files : null,
    );
  }

  final given = _whole(text);
  final says = _described.contains(key)
      ? _whole(read('description')).split('\n').first
      : '';
  final namesFile =
      _fileTools.contains(tool) &&
      key != null &&
      (key.isEmpty || _pathKey.hasMatch(key) || _targetKeys.contains(key));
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

/// The most characters kept of what a tool was given.
const _most = 2000;

String _whole(String text) => text.length > _most ? _start(text, _most) : text;

/// The first [length] of [text], never half a character: that can't be drawn.
String _start(String text, int length) {
  final split = text.codeUnitAt(length - 1) & 0xFC00 == 0xD800;
  return '${text.substring(0, split ? length - 1 : length)}…';
}
