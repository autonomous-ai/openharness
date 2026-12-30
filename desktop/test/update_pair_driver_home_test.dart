import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

import '../scripts/update-pair/drive_old_updater.dart' as driver;

/// The update pair's driver runs beside `test/`, where no guard protects a home (#6473), so it
/// refuses by itself to start in any home but its own, `driver-home` in the run's folder.
void main() {
  late Directory temp;
  late String run;
  late String person;

  String folder(String name) =>
      (Directory(p.join(temp.path, name))..createSync(recursive: true)).path;

  setUp(() {
    temp = Directory.systemTemp.createTempSync('update-pair-home-');
    addTearDown(() => temp.deleteSync(recursive: true));
    run = folder('run');
    person = folder('person');
  });

  Map<String, String> homes(String home) => {
    'UPDATE_PAIR_OUT': run,
    'HOME': home,
    if (Platform.isWindows) 'USERPROFILE': home,
  };

  // The reason, and never a path: the run's log is public.
  void refused(Map<String, String> environment, String why) => expect(
    () => driver.refuseUnlessHomeIsTheRuns(environment),
    throwsA(
      isA<TestFailure>().having(
        (failure) => failure.message,
        'message',
        allOf(contains(why), isNot(contains(temp.path))),
      ),
    ),
  );

  test("the driver's own home is taken, however its path is spelled", () {
    final home = folder('run/driver-home');
    driver.refuseUnlessHomeIsTheRuns(homes(home));
    // /var is /private/var on a Mac; a Windows runner's TEMP is a short name.
    driver.refuseUnlessHomeIsTheRuns({
      ...homes(home),
      'UPDATE_PAIR_OUT': Directory(run).resolveSymbolicLinksSync(),
    });
    if (Platform.isWindows) {
      driver.refuseUnlessHomeIsTheRuns(homes(home.toUpperCase()));
    }
  });

  const notItsOwn = "is not driver-home in the run's folder";

  test('any other home is refused', () {
    refused(homes(person), notItsOwn);
    refused(homes(run), notItsOwn);
    refused(homes(folder('run/other')), notItsOwn);
    // The run's folder named as the folder that holds a person's home.
    refused({...homes(person), 'UPDATE_PAIR_OUT': temp.path}, notItsOwn);
  });

  test("a driver-home that links to a person's home is refused", () {
    final link = Link(p.join(run, 'driver-home'))..createSync(person);
    refused(homes(link.path), notItsOwn);
  }, skip: Platform.isWindows); // Making a link there needs a privilege.

  test('each home the app could take is checked, not only the first', () {
    final home = folder('run/driver-home');
    refused({...homes(home), 'HOME': person}, 'HOME $notItsOwn');
    refused({...homes(home), 'USERPROFILE': person}, 'USERPROFILE $notItsOwn');
  }, skip: !Platform.isWindows);

  test('a variable that is missing, empty or no folder is refused', () {
    final whole = homes(folder('run/driver-home'));
    for (final name in whole.keys) {
      refused({...whole}..remove(name), '$name is not set');
      refused({...whole, name: ''}, '$name is not set');
      refused({...whole, name: p.join(run, 'none')}, '$name names no folder');
    }
  });

  test('the driver refuses before anything else', () {
    // This process is no run's: started here, the driver would register its test.
    expect(
      driver.main,
      throwsA(
        isA<TestFailure>().having(
          (failure) => failure.message,
          'message',
          'update-pair: UPDATE_PAIR_OUT is not set',
        ),
      ),
    );
  });
}
