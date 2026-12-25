// One place says why a computer can't be reached (lib/state/machine_reach.dart, #6188): a second
// sentence for it elsewhere would name a cause the app can't know, as "Harness is not running on X"
// did for a computer that was only asleep.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // Of this computer the app knows it (its own daemon is down, or held down on purpose); of
  // another computer it can't.
  final ofAnother = RegExp(r'not running on (?!this computer)');
  test('no file says "not running on" of another computer', () {
    final holders = [
      for (final file in Directory('lib').listSync(recursive: true))
        if (file is File &&
            file.path.endsWith('.dart') &&
            ofAnother.hasMatch(file.readAsStringSync()))
          file.path.replaceAll(r'\', '/'),
    ];
    expect(holders, isEmpty);
  });

  test('the scan catches another computer', () {
    expect(ofAnother.hasMatch(r"'Harness is not running on ${name}.'"), isTrue);
    expect(
      ofAnother.hasMatch("'Harness is not running on this computer.'"),
      isFalse,
    );
  });
}
