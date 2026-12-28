import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';

/// Left alone at the stack's far end, where Windows keeps the pages that report an overflow.
const stackLeftUntouched = 64 * 1024;

/// The addresses the calling thread's stack may take: [high] is where it starts, [low] where it ends.
({int low, int high}) currentThreadStack(DynamicLibrary kernel32) {
  final limits = kernel32
      .lookupFunction<
        Void Function(Pointer<UintPtr>, Pointer<UintPtr>),
        void Function(Pointer<UintPtr>, Pointer<UintPtr>)
      >('GetCurrentThreadStackLimits');
  final low = calloc<UintPtr>();
  final high = calloc<UintPtr>();
  try {
    limits(low, high);
    return (low: low.value, high: high.value);
  } finally {
    calloc.free(low);
    calloc.free(high);
  }
}

/// Takes the test process's whole stack into memory before its first test, on Windows.
///
/// `flutter test` runs with Dart's profiler on, and on Windows the profiler can end the process it
/// samples while that process's stack grows: a whole file red with no text (#6304,
/// https://github.com/dart-lang/sdk/issues/64640). Windows grows a stack when its thread touches
/// the next page down, so one read a page, from the top, grows it all. The stack pointer stays
/// where it is meanwhile, so the profiler never meets the growing end here either.
///
/// Goes when the Flutter we pin has a Dart with that issue fixed.
void takeWholeStack() {
  if (!Platform.isWindows) return;
  const page = 4096;
  final stack = currentThreadStack(DynamicLibrary.open('kernel32.dll'));
  final lowest = stack.low + stackLeftUntouched;
  for (var at = stack.high - page; at >= lowest; at -= page) {
    Pointer<Uint8>.fromAddress(at).value;
  }
}
