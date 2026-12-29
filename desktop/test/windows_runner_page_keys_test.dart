// The Windows runner's pure half of a web page's keyboard (#6414), built and
// run as a C++ test with the address and undefined-behaviour sanitizers: the
// stroke text Dart's keymap reads, which keys Harness takes from a page, which
// focus moves into a page the runner accepts and which page a rectangle names.
// It needs no windows.h, so it runs wherever the Desktop's tests do and a C++
// compiler is installed; on Windows, windows-desktop CI's CTest runs it
// (integration_test/windows_runner_native).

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
    'the Windows runner\'s page keys',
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
        'windows/runner',
        'integration_test/windows_runner_native/page_keys_test.cpp',
        '-o',
        binary,
      ]);
      expect(build.exitCode, 0, reason: '${build.stdout}${build.stderr}');
      final run = Process.runSync(binary, const []);
      expect(run.exitCode, 0, reason: '${run.stdout}${run.stderr}');
    },
    // desktop-tests run on Linux, where a missing compiler fails the test. On
    // Windows, CTest builds it with MSVC.
    skip: compiler == null && !Platform.isLinux
        ? (Platform.isWindows ? 'CTest runs it on Windows' : 'no C++ compiler')
        : false,
    timeout: const Timeout(Duration(minutes: 2)),
  );
}
