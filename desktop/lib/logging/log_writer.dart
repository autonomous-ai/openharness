import 'log_writer_io.dart';

export 'log_writer_io.dart';

/// The one writer of the app's log files, `app` and `cli` alike. It writes in
/// place until `installFileLogs` starts its thread.
final logWriter = LogWriter();
