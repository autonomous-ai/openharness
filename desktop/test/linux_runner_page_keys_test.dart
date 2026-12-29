// The Linux runner's pure half of a web page's keyboard (#6414), built and run as a C++ test with the
// address and undefined-behaviour sanitizers: the stroke text Dart's keymap reads, which keys Harness takes
// from a page, which page a rectangle names and which focus moves the runner accepts. It needs no GTK, so it
// runs wherever the Desktop's tests do and a C++ compiler is installed.

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String? _compiler() {
  for (final name in ['c++', 'g++', 'clang++']) {
    try {
      if (Process.runSync(name, ['--version']).exitCode == 0) return name;
    } on ProcessException {
      continue;
    }
  }
  return null;
}

void main() {
  final compiler = Platform.isWindows ? null : _compiler();
  test(
    'the Linux runner\'s page keys',
    () {
      final out = Directory.systemTemp.createTempSync('page_keys_test');
      addTearDown(() => out.deleteSync(recursive: true));
      final binary = '${out.path}/page_keys_test';
      if (compiler == null) {
        fail('no C++ compiler: desktop-tests on Linux needs one');
      }
      final build = Process.runSync(compiler, [
        '-std=c++17',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-g',
        '-fsanitize=address,undefined',
        '-fno-sanitize-recover=all',
        '-I',
        'linux/runner',
        'integration_test/linux_runner_native/page_keys_test.cc',
        '-o',
        binary,
      ]);
      expect(build.exitCode, 0, reason: '${build.stdout}${build.stderr}');
      final run = Process.runSync(binary, const []);
      expect(run.exitCode, 0, reason: '${run.stdout}${run.stderr}');
    },
    // Linux is the runner's platform: there a missing compiler fails the test.
    skip: compiler == null && !Platform.isLinux
        ? 'no C++ compiler here'
        : false,
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
