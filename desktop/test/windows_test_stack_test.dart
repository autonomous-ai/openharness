@TestOn('vm')
library;

import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/windows_test_stack.dart';

typedef _VirtualQueryC = IntPtr Function(Pointer<Void>, Pointer<Uint8>, IntPtr);
typedef _VirtualQueryDart = int Function(Pointer<Void>, Pointer<Uint8>, int);

void main() {
  // The profiler ends a test process whose stack it samples while that stack grows (#6304), so the
  // whole stack is there before the first test and none grows later.
  test('a test starts with its whole stack in memory', () {
    final kernel32 = DynamicLibrary.open('kernel32.dll');
    final virtualQuery = kernel32
        .lookupFunction<_VirtualQueryC, _VirtualQueryDart>('VirtualQuery');
    // MEMORY_BASIC_INFORMATION, 48 bytes on 64-bit Windows: State at 32, Protect at 36.
    final info = calloc<Uint8>(48);
    addTearDown(() => calloc.free(info));
    final lowest = currentThreadStack(kernel32).low + stackLeftUntouched;
    expect(virtualQuery(Pointer.fromAddress(lowest), info, 48), 48);
    expect((info + 32).cast<Uint32>().value, 0x1000, reason: 'MEM_COMMIT');
    expect(
      (info + 36).cast<Uint32>().value,
      0x04,
      reason: 'PAGE_READWRITE, no guard page',
    );
  }, skip: Platform.isWindows ? false : 'a Windows stack');
}
