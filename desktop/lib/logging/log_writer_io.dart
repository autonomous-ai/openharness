import 'log_write.dart';

/// Writes where it is called: the web build's, which keeps no log files and
/// has no threads to write them on.
class LogWriter {
  LogWriter({this.mostBehind = 256});

  final int mostBehind;

  Future<void> start() async {}

  void add(LogWrite write) => write.run();

  void settle() {}

  void finish() {}

  Future<void> written() async {}
}
