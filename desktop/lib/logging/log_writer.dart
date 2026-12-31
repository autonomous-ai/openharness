import 'log_writer_native.dart'
    if (dart.library.js_interop) 'log_writer_web.dart';

export 'log_writer_native.dart'
    if (dart.library.js_interop) 'log_writer_web.dart';

/// The one writer of the app's log files, `app` and `cli` alike. Its thread
/// starts with the app, before the first line.
final logWriter = LogWriter();
