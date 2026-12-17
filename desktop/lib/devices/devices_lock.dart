import '../ws/windows_pipe.dart';

/// How long one post may take.
const devicesLockBound = Duration(seconds: 2);

/// Tells this computer's devices that it locked or unlocked.
class DevicesLockPoster {
  DevicesLockPoster.socket(
    String? Function() path, {
    Duration bound = devicesLockBound,
  });

  DevicesLockPoster.pipe(
    String? Function() dataDir, {
    PipeDialer? dial,
    bool? isWindows,
    Duration bound = devicesLockBound,
  });

  factory DevicesLockPoster.forThisComputer({
    Map<String, String>? environment,
  }) => DevicesLockPoster.socket(() => null);

  /// What became of it.
  Future<String> post(bool locked) async => 'failed';
}
