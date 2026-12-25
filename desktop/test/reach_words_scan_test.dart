// One place says why a computer can't be reached (lib/state/machine_reach.dart, #6188): a second
// sentence for it elsewhere would name a cause the app can't know, as "Harness is not running on X"
// did for a computer that was only asleep.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('only the words file says "not running on"', () {
    final holders = [
      for (final file in Directory('lib').listSync(recursive: true))
        if (file is File &&
            file.path.endsWith('.dart') &&
            file.readAsStringSync().contains('not running on'))
          file.path.replaceAll(r'\', '/'),
    ];
    expect(holders, ['lib/state/machine_reach.dart']);
  });
}
