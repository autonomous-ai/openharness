import 'dart:io';

import 'package:path/path.dart' as p;

/// The command that runs a detached helper [script] with [shell]: from a file
/// of its own, which removes itself when the script ends.
///
/// The updater's and the install move's helpers relaunch the app and then ask
/// `pgrep -f` whether it runs. As `<shell> -c <script>`, the script's own text,
/// which names the app's path, is on the shell's command line, and Linux's
/// pgrep, unlike macOS's, finds its own ancestors: it would find the shell and
/// judge a relaunch that failed a success, never rolling it back.
List<String> helperScriptCommand(
  String script, {
  String shell = '/bin/sh',
  List<String> options = const [],
}) {
  final folder = Directory.systemTemp.createTempSync('tim-helper-');
  final file = File(p.join(folder.path, 'helper.sh'))
    ..writeAsStringSync(
      "trap 'rm -rf ${_quote(folder.path)}' EXIT\n$script\n",
      flush: true,
    );
  return [shell, ...options, file.path];
}

String _quote(String value) => "'${value.replaceAll("'", "'\\''")}'";
