import 'dart:ffi';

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
