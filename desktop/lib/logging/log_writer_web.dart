import 'log_write.dart';

/// The web build's, which keeps no log files and has no thread to write them
/// on.
class LogWriter {
  Future<bool> start() async => false;

  void add(LogWrite write) => write.run();

  void settle() {}

  void finish() {}

  Future<void> written() async {}
}
