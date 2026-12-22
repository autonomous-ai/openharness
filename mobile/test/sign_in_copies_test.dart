/// The phone's sign-in page check and redirect catcher are the Desktop's, copied (#5897): the phone is a package of its
/// own, and these two decide which page opens and which redirect is taken, so a change to one is a change to both.
/// A phone test, not a row in desktop/test/p2p/mobile_parity_test.dart: the Desktop's job checks out only the phone
/// files its workflow lists, and this job checks out all of it.
library;

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // Literal paths: the planner's scan (test_every_desktop_file_the_phone_tests_read_selects_mobile) finds reads by them.
  const copies = {
    'lib/accounts/sign_in_page.dart':
        '../desktop/lib/accounts/sign_in_page.dart',
    'lib/accounts/redirect_catcher.dart':
        '../desktop/lib/accounts/redirect_catcher.dart',
  };
  for (final MapEntry(key: phone, value: desktop) in copies.entries) {
    test("the phone's $phone is the Desktop's, to the letter", () {
      expect(
        File(phone).readAsStringSync(),
        File(desktop).readAsStringSync(),
        reason: 'carry the change to both copies',
      );
    });
  }
}
