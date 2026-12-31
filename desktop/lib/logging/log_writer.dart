import 'log_writer_native.dart'
    if (dart.library.js_interop) 'log_writer_web.dart';

export 'log_writer_native.dart'
    if (dart.library.js_interop) 'log_writer_web.dart';

/// The one writer of the app's log files, `app` and `cli` alike. It writes in
/// place until `installFileLogs` starts its thread.
final logWriter = LogWriter();
